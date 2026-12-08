import bisect
from collections import deque

import pytest

from trackxen.control.camera import Pose
from trackxen.control.controller import (MIN_DEAD_ZONE, SLOWEST_STEP_COAST, Controller, Framing, Motion, Observation,
                                         SpeedTable, cut_at_bottom, head_point)
from trackxen.control.kalman import AngleKalman
from trackxen.control.lens import Lens

W, H = 1920, 1080


def test_lens_round_trips():
    lens = Lens()
    assert lens.hfov(0) == pytest.approx(60.0) and lens.hfov(lens.zoom_max) == pytest.approx(3.2)
    assert lens.zoom_for_hfov(lens.hfov(5000)) == pytest.approx(5000)
    assert lens.pixel_to_angles(W / 2, H / 2, W, H, 0) == (0.0, 0.0)
    dpan, dtilt = lens.pixel_to_angles(W, 0, W, H, 0)  # top-right corner
    assert dpan == pytest.approx(30.0) and dtilt > 0
    assert lens.angles_to_pixel(dpan, dtilt, W, H, 0) == pytest.approx((W, 0))


def test_speed_steps():
    table = SpeedTable().pan
    assert SpeedTable.step_for(table, 0.1) == 0
    assert SpeedTable.step_for(table, 2.0) == 4 and SpeedTable.step_for(table, -2.1) == -4
    assert SpeedTable.step_for(table, 500) == len(table)
    assert SpeedTable.speed_of(table, -4) == -2.0


def test_head_point():
    kp = [[0, 0, 0]] * 17
    assert head_point([100, 100, 200, 400], kp) == (150, 130)
    kp = [[150, 120, 0.9], [140, 115, 0.9], [160, 115, 0.9]] + [[0, 0, 0]] * 14
    assert head_point([100, 100, 200, 400], kp) == pytest.approx((150, 116.67), abs=0.01)


def test_kalman_estimates_speed():
    k = AngleKalman()
    for i in range(30):
        k.update(i / 30, 4.0 * i / 30, 1.0)
    pan, tilt, vp, vt = k.predict(1.0)
    assert vp == pytest.approx(4.0, abs=0.3) and pan == pytest.approx(4.0, abs=0.2) and abs(vt) < 0.2


def simulate(target, seconds=12.0, video_delay=0.08, command_delay=0.03, framing=None, motion=None,
             start_zoom_hfov=30.0, person_deg=7.0, setup=None, lens=None, speeds=None):
    """Closed loop: simulated camera (speed table, delays) + controller following `target(t)`."""
    lens, speeds = lens or Lens(), speeds or SpeedTable()
    ctrl = Controller(lens, speeds, framing or Framing(), motion or Motion())
    if setup:
        setup(ctrl)
    pan = tilt = 0.0
    zoom = lens.zoom_for_hfov(start_zoom_hfov)
    rate = [0.0, 0.0, 0.0]
    history: list[tuple[float, float, float, float]] = []
    pending: deque = deque()
    errors, commands, zooms = [], [], []
    dt, t = 0.005, 0.0
    next_frame = next_ctrl = 0.0

    def pose_at(when: float) -> Pose:
        i = bisect.bisect_left([h[0] for h in history], when)
        h = history[min(max(i, 0), len(history) - 1)]
        return Pose(*h)

    while t < seconds:
        while pending and pending[0][0] <= t:
            _, cmd = pending.popleft()
            rate = [SpeedTable.speed_of(speeds.pan, cmd.pan), SpeedTable.speed_of(speeds.tilt, cmd.tilt),
                    800.0 * cmd.zoom]
        pan += rate[0] * dt
        tilt += rate[1] * dt
        zoom = min(lens.zoom_max, max(0.0, zoom + rate[2] * dt))
        history.append((t, pan, tilt, zoom))
        if t >= next_frame and t > video_delay:
            next_frame += 1 / 30
            captured = t - video_delay
            pose = pose_at(captured)
            tp, tt = target(captured)
            x, y = lens.angles_to_pixel(tp - pose.pan, tt - pose.tilt, W, H, pose.zoom)
            height = person_deg / lens.vfov(pose.zoom) * H
            ctrl.observe(Observation(captured, x, y, height, W, H), pose)
            errors.append((captured, x - ctrl.framing.anchor_x * W, y - ctrl.framing.anchor_y * H))
        if t >= next_ctrl:
            next_ctrl += 1 / 50
            cmd = ctrl.command(t, Pose(t, pan, tilt, zoom))
            commands.append((t, cmd.pan, cmd.tilt, cmd.zoom))
            pending.append((t + command_delay, cmd))
        zooms.append(zoom)
        t += dt
    return errors, commands, zooms, (pan, tilt)


def test_centres_a_still_person():
    errors, _, _, (pan, tilt) = simulate(lambda t: (6.0, 2.0), seconds=6)
    _, ex, ey = errors[-1]
    framing = Framing()
    assert abs(ex) < framing.dead_zone_x * W and abs(ey) < framing.dead_zone_y * H
    assert pan > 3.0  # it really turned towards the person


def test_follows_a_walking_person():
    # Walks right at 4 deg/s (about 1 m/s at 15 m) for 8 s, then stands still
    def walker(t):
        return (min(t, 8.0) * 4.0 - 10.0, 0.0)

    errors, commands, _, (pan, _) = simulate(walker, seconds=12)
    settled = [abs(ex) for t, ex, _ in errors if 2.0 < t < 8.0]
    assert max(settled) < 0.15 * W, max(settled)  # never drifts far out of the framing point
    assert sum(settled) / len(settled) < 0.07 * W
    assert abs(errors[-1][1]) < Framing().dead_zone_x * W  # back on the mark after stopping
    assert pan == pytest.approx(22.0, abs=2.0)
    changes = sum(1 for a, b in zip(commands, commands[1:]) if a[1] != b[1])
    assert changes < 120  # smooth: no constant speed flipping


def test_does_not_move_for_small_sway():
    errors, commands, _, _ = simulate(lambda t: (0.3 * ((t * 2) % 2 - 1), -0.27), seconds=6)
    assert all(c[1] == 0 for c in commands[60:])  # sway stays inside the dead zone


def test_auto_zoom_brings_person_to_wanted_size():
    framing = Framing(display_size=True, auto_zoom=True, target_height=0.6)
    _, commands, zooms, _ = simulate(lambda t: (0.0, -0.27), seconds=10, framing=framing, start_zoom_hfov=50)
    assert any(c[3] > 0 for c in commands)  # zoomed in
    lens = Lens()
    size = 7.0 / lens.vfov(zooms[-1])
    assert size == pytest.approx(0.6, rel=0.2)


def test_display_size_without_auto_zoom_zooms_once():
    framing = Framing(display_size=True, auto_zoom=False, target_height=0.6)
    hold = {}
    _, commands, zooms, _ = simulate(lambda t: (0.0, -0.27), seconds=10, framing=framing, start_zoom_hfov=50,
                                     setup=lambda c: hold.setdefault("c", c))
    assert any(c[3] > 0 for c in commands) and not hold["c"]._sizing  # reached the size once
    hold["c"].framing.target_height = 0.3  # a new size is not chased without Auto Zoom
    assert hold["c"]._zoom(Observation(10.0, W / 2, H / 2, 0.6 * H, W, H), Pose(10.0, 0, 0, zooms[-1]), 0, 20) == 0


def test_fixed_tilt_never_tilts():
    _, commands, _, (_, tilt) = simulate(lambda t: (5.0, 6.0), seconds=5, setup=lambda c: setattr(c, "fix_tilt", True))
    assert all(c[2] == 0 for c in commands) and tilt == 0.0


def test_constrained_aim_stops_at_the_limit():
    def limit(pan, tilt, hfov, vfov):  # e.g. a shooting range edge: may not aim past 5 degrees
        return min(pan, 5.0), tilt

    errors, commands, _, (pan, _) = simulate(lambda t: (min(t, 6.0) * 4.0, 0.0), seconds=10,
                                              setup=lambda c: setattr(c, "constrain", limit))
    assert pan == pytest.approx(5.0, abs=1.0)
    assert all(c[1] == 0 for c in commands[-100:])  # parked at the limit, not pushing past it


# --- PTZOptics G2: speed step 1 is 1.7 deg/s, so slow wishes round to "no movement" --------------------

def ptz_lens_speeds() -> tuple[Lens, SpeedTable]:
    from trackxen.core.camera_models import MODELS
    from trackxen.core.config import LensConfig

    m = MODELS["ptzoptics_g2"]
    return Lens.from_config(LensConfig(**m["lens"])), SpeedTable(m["pan_speeds"], m["tilt_speeds"])


def ptz_controller(hfov: float, motion: Motion | None = None, framing: Framing | None = None):
    lens, speeds = ptz_lens_speeds()
    ctrl = Controller(lens, speeds, framing or Framing(), motion or Motion())
    zoom = lens.zoom_max if hfov <= lens.hfov_tele else lens.zoom_for_hfov(hfov)
    return ctrl, Pose(0.0, 0.0, 0.0, zoom)


def run_still(ctrl: Controller, pose: Pose, tilt_error: float, ticks: int = 100, height: float = 0.55 * H) -> list:
    """A still person whose head is `tilt_error` degrees above the framing point; the commands for it."""
    f = ctrl.framing
    off_pan, off_tilt = ctrl.lens.pixel_to_angles(f.anchor_x * W, f.anchor_y * H, W, H, pose.zoom)
    x, y = ctrl.lens.angles_to_pixel(off_pan, off_tilt + tilt_error, W, H, pose.zoom)
    cmds = []
    for i in range(ticks):
        t = i * 0.02
        ctrl.observe(Observation(t, x, y, height, W, H), Pose(t, pose.pan, pose.tilt, pose.zoom))
        cmds.append(ctrl.command(t, Pose(t, pose.pan, pose.tilt, pose.zoom)))
    return cmds


def test_a_correction_slower_than_step_1_still_moves_the_camera():
    """N14: tilt error outside the dead zone (0.46 deg at 8 deg wide: what the G2's slowest step coasts) but so small
    that gain x error is below half of step 1: the camera must still be moved (slowest step), not left "moving" at
    step 0 forever."""
    ctrl, pose = ptz_controller(8.0)
    cmds = run_still(ctrl, pose, 0.5)
    assert cmds[0].debug["dead_zone"][1] < 0.5 and ctrl.motion.gain * 0.5 < ctrl.speeds.tilt[0] / 2
    assert cmds[-1].tilt == 1 and all(c.pan == 0 for c in cmds)
    ctrl, pose = ptz_controller(8.0)
    assert run_still(ctrl, pose, -0.5)[-1].tilt == -1


def test_a_small_error_inside_the_dead_zone_ends_the_movement_and_lets_it_zoom():
    """N14: moving, the error is inside the dead zone but above the settle threshold, and the speed rounds to
    step 0: the axis settles (it would never get closer), so Display Size / Auto Zoom can zoom."""
    ctrl, pose = ptz_controller(20.0, framing=Framing(display_size=True, auto_zoom=True, target_height=0.55))
    ctrl._moving = [False, True]  # (after a correction)
    cmds = run_still(ctrl, pose, 0.3, ticks=20, height=0.25 * H)  # dead zone 0.9 deg, settled below 0.27
    assert not ctrl._moving[1] and all(c.tilt == 0 for c in cmds) and cmds[-1].zoom > 0


def test_on_air_speed_limit_below_step_1_still_corrects_tilt():
    """K53: at full tele with the on-air speed (0.5), the tilt limit is below half of step 1 (0.85 deg/s)."""
    ctrl, pose = ptz_controller(3.36, motion=Motion(max_pan=15.0, max_tilt=7.5))
    cmds = run_still(ctrl, pose, -0.756)  # the head at 0.7 of the picture height
    assert cmds[-1].tilt == -1  # down, at the slowest step


def test_closed_loop_ptzoptics_tight_shot_settles_and_zooms():
    """N14 in a closed loop with camera latency: the tilt settles inside the dead zone and auto zoom works."""
    lens, speeds = ptz_lens_speeds()
    framing = Framing(display_size=True, auto_zoom=True, target_height=0.6)
    errors, commands, zooms, _ = simulate(lambda t: (0.5, 0.3), seconds=10, framing=framing, start_zoom_hfov=8.0,
                                          person_deg=1.5, command_delay=0.1, video_delay=0.1, lens=lens, speeds=speeds)
    assert any(c[3] > 0 for c in commands)  # zoomed in towards the display size
    _, ex, ey = errors[-1]
    # the dead zone the controller uses: the framing's share of the picture, but never less than what the slowest
    # step coasts (SLOWEST_STEP_COAST; a G2's step 1 is 1.74 deg/s, wider than 6 % of the picture in a tight shot)
    hfov, vfov = lens.hfov(zooms[-1]), lens.vfov(zooms[-1])
    dead = (max(framing.dead_zone_x * hfov, MIN_DEAD_ZONE, speeds.pan[0] * SLOWEST_STEP_COAST),
            max(framing.dead_zone_y * vfov, MIN_DEAD_ZONE, speeds.tilt[0] * SLOWEST_STEP_COAST))
    edge_x, edge_y = lens.angles_to_pixel(dead[0], -dead[1], W, H, zooms[-1])
    assert abs(ex) < edge_x - W / 2 and abs(ey) < edge_y - H / 2


def test_halting_area_off_tight_shot_comes_to_rest_on_a_still_person():
    """Halting Area off (dead zone 0.01 = 0.06 deg at 6 deg wide) with camera latency: the slowest step coasts
    past such a tiny zone, so the step-1 floor must not keep starting the camera to and fro (hunting)."""
    lens, speeds = ptz_lens_speeds()
    framing = Framing(dead_zone_x=0.01, dead_zone_y=0.01)
    _, commands, _, _ = simulate(lambda t: (0.6, 0.3), seconds=20, framing=framing, start_zoom_hfov=6.0,
                                 command_delay=0.1, video_delay=0.2, lens=lens, speeds=speeds)
    tail = [c for c in commands if c[0] > 14]
    assert all(c[1] == 0 and c[2] == 0 for c in tail), sorted({(c[1], c[2]) for c in tail})


def test_two_commands_at_the_same_moment_keep_the_acceleration_limit():
    """K56: dt == 0 means no time passed, so the speed may not change (not: any change allowed)."""
    ctrl = Controller()
    pose = Pose(0.0, 0.0, 0.0, ctrl.lens.zoom_for_hfov(40.0))
    x, y = ctrl.lens.angles_to_pixel(10.0, 0.0, W, H, pose.zoom)
    ctrl.observe(Observation(0.0, x, y, 400, W, H), pose)
    ctrl.command(0.0, pose)
    first = ctrl._velocity[0]
    assert 0 < first <= Motion().max_accel * 0.02 + 1e-9
    ctrl.command(0.0, pose)
    assert ctrl._velocity[0] == pytest.approx(first)


def test_display_size_at_the_zoom_limit_counts_as_done():
    """N12: the one-time Display Size zoom stopped by the zoom limit is over; it does not keep adjusting
    later like Auto Zoom."""
    ctrl = Controller(framing=Framing(display_size=True, auto_zoom=False, target_height=0.6))
    tele, mid, wide = (Pose(0.0, 0.0, 0.0, z) for z in (ctrl.lens.zoom_max, ctrl.lens.zoom_max / 2, 0.0))
    assert ctrl._zoom(Observation(0.0, W / 2, H / 2, 0.2 * H, W, H), tele, 0.0, 2.0) == 0  # too small, can't zoom in
    assert not ctrl._sizing
    assert ctrl._zoom(Observation(1.0, W / 2, H / 2, 0.95 * H, W, H), mid, 0.0, 10.0) == 0  # (walked up close)
    ctrl.reset()
    assert ctrl._zoom(Observation(0.0, W / 2, H / 2, 0.95 * H, W, H), wide, 0.0, 30.0) == 0 and not ctrl._sizing
    ctrl.framing.auto_zoom = True  # Auto Zoom keeps adjusting
    assert ctrl._zoom(Observation(1.0, W / 2, H / 2, 0.95 * H, W, H), mid, 0.0, 10.0) < 0


def test_a_person_cut_off_by_the_bottom_of_the_picture_is_not_zoomed_into():
    """N15: the box ends at the picture's bottom edge, so the person is bigger than it shows; zooming in would
    only cut more off (and never reach the size). Zooming out still works."""
    ctrl = Controller(framing=Framing(display_size=True, auto_zoom=True, target_height=0.9))
    pose = Pose(0.0, 0.0, 0.0, ctrl.lens.zoom_max / 2)
    cut = Observation(0.0, W / 2, 0.3 * H, 0.72 * H, W, H, cut_bottom=True)
    assert ctrl._zoom(cut, pose, 0.0, 10.0) == 0
    assert ctrl._zoom(Observation(0.0, W / 2, 0.3 * H, 0.72 * H, W, H), pose, 0.0, 10.0) > 0  # whole person: zoom in
    sit = Observation(0.0, W / 2, 0.3 * H, 0.72 * H, W, H, target_height=0.95, cut_bottom=True)
    assert ctrl._zoom(sit, pose, 0.0, 10.0) == 0
    small = Controller(framing=Framing(display_size=True, auto_zoom=True, target_height=0.3))
    assert small._zoom(cut, pose, 0.0, 10.0) < 0  # too big: zooms out


def test_cut_at_bottom():
    assert cut_at_bottom([100, 300, 200, 1079], 1080) and cut_at_bottom([100, 300, 200, 1085], 1080)
    assert not cut_at_bottom([100, 300, 200, 1000], 1080)


def test_session_tells_the_controller_when_the_box_is_cut_at_the_bottom():
    """N15: the session passes it on with each sighting."""
    import time

    from trackxen.core.config import CameraConfig
    from trackxen.core.session import CameraSession

    class Link:
        visca_ok, freed_age, commanding, last_motion = True, 0.01, False, 0.0

        def pose_at(self, t):
            return Pose(t, 0.0, 0.0, 2266.0)

        def pose_now(self):
            return Pose(time.monotonic(), 0.0, 0.0, 2266.0)

        def request(self, pan, tilt, zoom=0):
            pass

    s = CameraSession(CameraConfig(id="cam1", video_delay=0.0), Link())
    s.set_tracking(True)
    s.select_id(1)
    for bottom, cut in ((900, False), (1080, True)):
        now = time.monotonic()
        kp = [[960, 330, 0.9]] + [[0, 0, 0]] * 16
        s.on_tracks({"t_frame": now, "t_done": now, "width": W, "height": H, "timing": {}, "tracks": [
            {"id": 1, "box": [900, 300, 1020, bottom], "score": 0.9, "keypoints": kp, "velocity": [0, 0],
             "missed": 0, "age": 5.0}]})
        assert s.controller.last_obs.cut_bottom is cut


def test_a_camera_ahead_of_a_walking_person_waits_for_them_instead_of_ending_the_move():
    """A soft start (on air, high Pan/Tilt Smoothness) catches up late and overshoots a walking person. The camera
    must wait for them at step 0 and go on with the walk, not turn back, and not end the move inside the dead zone:
    then it would only start again once the person was a whole dead zone away (seconds of standing still)."""
    lens = Lens()
    hfov = 50.0
    off_tilt = lens.pixel_to_angles(0.5 * W, 0.3 * H, W, H, lens.zoom_for_hfov(hfov))[1]
    m = Motion(max_pan=15.0, max_tilt=7.5, max_accel=45.0 * 0.75 * 0.35, ff_tau=0.4, step_hysteresis=0.35, jerk_time=0.3)
    _, commands, _, _ = simulate(lambda t: (min(max(t - 1.0, 0.0), 14.0) * 1.9, off_tilt), seconds=16,
                                 start_zoom_hfov=hfov, motion=m, framing=Framing(dead_zone_x=0.09, dead_zone_y=0.12),
                                 video_delay=0.15, command_delay=0.08)
    walk = [c for c in commands if 5.0 < c[0] < 15.0]  # after catching up
    assert all(c[1] >= 0 for c in walk)  # never back against the walk
    assert sum(1 for c in walk if c[1] == 0) / len(walk) < 0.1


def test_speed_step_hysteresis_keeps_the_step_until_the_wish_is_clearly_past_the_middle():
    """C2: no flapping between neighbouring steps (4.0 and 5.4 deg/s: the middle is 4.65 on a log scale)."""
    from trackxen.control.controller import _hysteresis

    table = SpeedTable().pan
    assert SpeedTable.step_for(table, 4.8) == 7
    assert _hysteresis(table, 6, 7, 4.8, 0.25) == 6  # past the middle, not by a quarter of the gap: kept
    assert _hysteresis(table, 6, 7, 5.1, 0.25) == 7
    assert _hysteresis(table, 7, 6, 4.5, 0.25) == 7 and _hysteresis(table, 7, 6, 4.2, 0.25) == 6
    assert _hysteresis(table, 6, 7, 4.8, 0.0) == 7  # off: the nearest step
    assert _hysteresis(table, 6, 0, 0.1, 0.25) == 0 and _hysteresis(table, 1, -1, -0.4, 0.25) == -1  # stops, reversals


def feedforward_speeds(motion: Motion, ticks: int = 25) -> list[float]:
    """A person walking 4 deg/s at 40 degrees (already seen for a second); the controller's feed-forward speed."""
    ctrl = Controller(motion=motion)
    zoom = ctrl.lens.zoom_for_hfov(40.0)
    for i in range(30):
        t = i / 30
        x, y = ctrl.lens.angles_to_pixel(4.0 * t - 2.0, 0.0, W, H, zoom)
        ctrl.observe(Observation(t, x, y, 400, W, H), Pose(t, 0.0, 0.0, zoom))
    return [ctrl.command(1.0 + 0.02 * i, Pose(1.0 + 0.02 * i, 0.0, 0.0, zoom)).debug["target_speed"][0]
            for i in range(ticks)]


def test_feed_forward_follows_a_low_passed_person_speed():
    """C3: the Kalman speed is noisy; feed-forward uses it low-passed over Motion.ff_tau (0: as it is)."""
    raw = feedforward_speeds(Motion(ff_tau=0.0))
    smooth = feedforward_speeds(Motion(ff_tau=0.15))
    assert raw[0] == pytest.approx(4.0, abs=0.5)
    assert smooth[0] == pytest.approx(raw[0] * 0.02 / 0.15, rel=0.01)  # one 20 ms step of a 0.15 s low-pass
    assert all(a < b for a, b in zip(smooth[:10], smooth[1:11])) and smooth[-1] == pytest.approx(raw[-1], rel=0.05)


def test_the_dead_zone_is_never_smaller_than_the_camera_can_hold():
    """C5: Halting Area off (dead zone 0.01 of the picture) at a tight shot: at least 0.15 degrees (a walking head
    bobs), and at least what the slowest step coasts in 0.27 s (PTZOptics G2 20X: 1.74 deg/s pan, 1.82 tilt, so
    0.47 and 0.49 degrees)."""
    tiny = Framing(dead_zone_x=0.01, dead_zone_y=0.01)
    ctrl = Controller(framing=tiny)
    pose = Pose(0.0, 0.0, 0.0, ctrl.lens.zoom_for_hfov(8.0))
    ctrl.observe(Observation(0.0, W / 2, 0.3 * H, 400, W, H), pose)
    assert ctrl.command(0.0, pose).debug["dead_zone"] == [0.15, 0.15]
    ctrl, pose = ptz_controller(8.0, framing=tiny)
    ctrl.observe(Observation(0.0, W / 2, 0.3 * H, 400, W, H), pose)
    coast = [ctrl.speeds.pan[0] * SLOWEST_STEP_COAST, ctrl.speeds.tilt[0] * SLOWEST_STEP_COAST]
    assert ctrl.command(0.0, pose).debug["dead_zone"] == pytest.approx(coast, abs=0.001)
    assert coast == pytest.approx([0.47, 0.491], abs=0.001)
    wide = Controller()  # an ordinary dead zone is left as it is
    pose = Pose(0.0, 0.0, 0.0, wide.lens.zoom_for_hfov(40.0))
    wide.observe(Observation(0.0, W / 2, 0.3 * H, 400, W, H), pose)
    assert wide.command(0.0, pose).debug["dead_zone"][0] == pytest.approx(0.06 * 40.0, abs=0.01)


def test_a_tight_shot_keeps_up_with_a_brisk_walker_on_air():
    """The zoomed-in top speed (on air: 15 deg/s x 8/40 = 3 deg/s) was below a 1.2 m/s walker 15 m away (4.6 deg/s):
    the person walked out of the picture. The top speed is at least the person's speed x KEEP_UP now."""
    lens = Lens()
    off_tilt = lens.pixel_to_angles(0.5 * W, 0.3 * H, W, H, lens.zoom_for_hfov(8.0))[1]
    errors, _, _, _ = simulate(lambda t: (min(max(t - 1.0, 0.0), 7.0) * 4.6, off_tilt), seconds=10, start_zoom_hfov=8.0,
                               motion=Motion(max_pan=15.0, max_tilt=7.5, max_accel=45.0 * 0.35))
    assert max(abs(ex) for t, ex, _ in errors) < 0.25 * W
    assert abs(errors[-1][1]) < 0.06 * W  # and back on the mark once they stop


def test_s_curve_builds_the_acceleration_up():
    """Motion.jerk_time: the speed changes by at most max_accel x dt per tick, and the acceleration itself grows by at
    most max_accel / jerk_time per second; no time passed: no change (K56); hold() starts from rest again."""
    def first_speeds(jerk_time: float) -> list[float]:
        ctrl = Controller(motion=Motion(jerk_time=jerk_time))
        pose = Pose(0.0, 0.0, 0.0, ctrl.lens.zoom_for_hfov(40.0))
        x, y = ctrl.lens.angles_to_pixel(10.0, 0.0, W, H, pose.zoom)
        ctrl.observe(Observation(0.0, x, y, 400, W, H), pose)
        speeds = []
        for i in range(15):
            ctrl.command(0.02 * i, pose)
            speeds.append(ctrl._velocity[0])
            if i == 7:
                ctrl.command(0.02 * i, pose)  # the same moment again
                assert ctrl._velocity[0] == pytest.approx(speeds[-1])
        ctrl.hold()
        assert ctrl._accel == [0.0, 0.0] and ctrl._velocity == [0.0, 0.0]
        return speeds

    steps = [b - a for a, b in zip([0.0] + first_speeds(0.0), first_speeds(0.0))]
    assert steps[1] == pytest.approx(45.0 * 0.02)  # constant acceleration from the start
    s_steps = [b - a for a, b in zip([0.0] + first_speeds(0.2), first_speeds(0.2))]
    assert s_steps[0] < 0.2 * steps[0] and all(a < b + 1e-9 for a, b in zip(s_steps[:8], s_steps[1:9]))
    assert max(s_steps) <= 45.0 * 0.02 + 1e-9
    assert all(b - a <= 45.0 / 0.2 * 0.02 ** 2 + 1e-9 for a, b in zip(s_steps[1:8], s_steps[2:9]))


def test_display_size_and_auto_zoom_keep_zooming_while_the_person_walks():
    """Following a walker inside the dead zone does not block the zoom (only a camera catching up does): Display Size
    and Auto Zoom on, the person 0.8 of the picture tall (wanted 0.55), walking 2 deg/s. The zoom used to wait until
    the walk was over, so a person walking towards the camera grew out of the picture."""
    lens = Lens()
    person_deg = 0.8 * lens.vfov(lens.zoom_for_hfov(30.0))
    _, commands, zooms, _ = simulate(lambda t: (min(t, 9.0) * 2.0, -1.0), seconds=9.0, start_zoom_hfov=30.0,
                                     framing=Framing(display_size=True, auto_zoom=True), person_deg=person_deg)
    out = [c[0] for c in commands if c[3] < 0]
    assert out and out[0] < 3.0, out[:1]  # zooms out while the person walks...
    assert sum(1 for c in commands if 3.0 < c[0] < 9.0 and c[1] > 0) / sum(1 for c in commands if 3.0 < c[0] < 9.0) > 0.9
    assert person_deg / lens.vfov(zooms[-1]) == pytest.approx(0.55, rel=0.15)  # ...to the display size


def test_after_a_pause_the_first_commands_do_not_drive_away_from_the_person():
    """hold() (tracking paused, a joystick move, a fixed viewing angle area: no commands meanwhile) also forgets the
    low-passed person speed: the person walked right at 4 deg/s, then stood for 2 s while the camera was moved 1
    degree to their right. The first commands go back towards them, not on with the old walk."""
    ctrl = Controller()
    zoom = ctrl.lens.zoom_for_hfov(8.0)
    off_tilt = ctrl.lens.pixel_to_angles(0.5 * W, 0.3 * H, W, H, zoom)[1]
    cam, after = 0.0, []
    for i in range(450):
        t = i * 0.02
        person = 4.0 * min(t, 5.0)
        if i % 2 == 0:
            x, y = ctrl.lens.angles_to_pixel(person - cam, off_tilt, W, H, zoom)
            ctrl.observe(Observation(t, x, y, 0.5 * H, W, H), Pose(t, cam, 0.0, zoom))
        if 5.0 <= t < 7.0:  # paused: no commands; the camera ends up 1 degree right of the person
            cam = person + 1.0
            continue
        if t >= 7.0 and not after:
            ctrl.hold()  # tracking again
        cmd = ctrl.command(t, Pose(t, cam, 0.0, zoom))
        if t >= 7.0:
            after.append(cmd.pan)
        cam += SpeedTable.speed_of(ctrl.speeds.pan, cmd.pan) * 0.02
    assert all(p <= 0 for p in after), after[:10]
    assert min(after) < 0


@pytest.mark.parametrize("ptz", [False, True])
def test_a_camera_that_coasted_past_a_limit_comes_back_inside_it(ptz):
    """Shooting range: a person walking past the limit, camera and video delays. The camera follows them up to the
    limit and coasts a little past it; the overrun is inside the dead zone, but the picture must not rest out there
    for as long as the person is beyond the limit (the shooting range always wins)."""
    def limit(pan, tilt, hfov, vfov):
        return min(pan, 5.0), tilt

    lens, speeds = ptz_lens_speeds() if ptz else (None, None)
    _, commands, _, (pan, _) = simulate(lambda t: (min(t, 8.0) * 1.0, -0.27), seconds=14, start_zoom_hfov=24.0,
                                        command_delay=0.08, video_delay=0.15, lens=lens, speeds=speeds,
                                        setup=lambda c: setattr(c, "constrain", limit))
    assert 4.5 < pan <= 5.0 + 0.02, pan
    assert all(c[1] == 0 for c in commands[-100:])  # at rest inside, no hunting


@pytest.mark.parametrize("ptz", [False, True])
@pytest.mark.parametrize("stop", [4.3, 4.6])
def test_a_camera_that_coasted_past_a_limit_comes_back_inside_it_when_the_person_stops_just_inside(ptz, stop):
    """The person walks up to the limit and stops 0.7 or 0.4 deg inside it: the camera, following at walking speed,
    coasts past the limit. The aim is not pinned (the person is inside), and the overrun is inside the dead zone, but
    the picture must not rest past the shooting range for as long as the person stands there (it did, at 5.17-5.19).
    It comes back once: the walk's feed-forward must not drive it out again (that flapped, 3 reversals)."""
    def limit(pan, tilt, hfov, vfov):
        return min(pan, 5.0), tilt

    lens, speeds = ptz_lens_speeds() if ptz else (None, None)
    _, commands, _, (pan, _) = simulate(lambda t: (min(2.0 * t, stop), -0.27), seconds=14, start_zoom_hfov=24.0,
                                        command_delay=0.08, video_delay=0.15, lens=lens, speeds=speeds,
                                        setup=lambda c: setattr(c, "constrain", limit))
    assert 3.5 < pan <= 5.0 + 0.02, pan
    assert all(c[1] == 0 for c in commands[-100:])  # at rest inside, no hunting
    moving = [c[1] for c in commands if c[1]]
    assert sum(1 for a, b in zip(moving, moving[1:]) if a * b < 0) <= 1  # one come-back, no flapping


@pytest.mark.parametrize("ptz", [False, True])
def test_a_display_size_zoom_out_at_a_limit_runs_in_one_go(ptz):
    """The person stands beyond the shooting range's right picture edge; Display Size zooms out from 24 to about 33
    deg. Every zoom tick widens the picture and moves the allowed pan inward, so the pan follows the limit back
    inside. That come-back must not block the zoom: it did, and the zoom and the pan took turns (10 one-tick zoom
    pulses, each followed by a step-1 pan start, over 7 s)."""
    def limit(pan, tilt, hfov, vfov):
        return min(pan, 12.0 - hfov / 2), tilt  # the picture's right edge at 12

    lens, speeds = ptz_lens_speeds() if ptz else (Lens(), None)
    person_deg = 0.3 * lens.vfov(lens.zoom_for_hfov(33.0))
    _, commands, zooms, (pan, _) = simulate(lambda t: (3.0, -0.27), seconds=12, start_zoom_hfov=24.0,
                                            command_delay=0.08, video_delay=0.15, lens=lens, speeds=speeds,
                                            framing=Framing(display_size=True, target_height=0.3),
                                            person_deg=person_deg, setup=lambda c: setattr(c, "constrain", limit))
    zoom_starts = sum(1 for a, b in zip([(0, 0, 0, 0)] + commands, commands) if a[3] == 0 and b[3] != 0)
    assert zoom_starts <= 3, zoom_starts
    assert lens.hfov(zooms[-1]) > 28.0  # zoomed out to the display size...
    assert pan + lens.hfov(zooms[-1]) / 2 <= 12.0 + 0.02  # ...and the picture ends inside the range
    assert all(c[1] == 0 and c[3] == 0 for c in commands[-100:])  # at rest


def test_a_camera_that_eased_to_a_stop_just_past_a_walker_who_stopped_does_not_turn_back():
    """Following a walker with feed-forward, the camera eases to a stop a little past them when they stop (the video
    and command delays). Inside the dead zone it stays there: turning back at every stop (10-11 reversals a minute in
    a wide stop-and-go, measured) is the jerk the Halting Area is there to avoid. Past the dead zone it does come
    back (tight shots)."""
    lens = Lens()
    off_tilt = lens.pixel_to_angles(0.5 * W, 0.3 * H, W, H, lens.zoom_for_hfov(50.0))[1]
    errors, commands, _, _ = simulate(lambda t: (min(max(t - 1.0, 0.0), 4.0) * 4.6, off_tilt), seconds=9.0,
                                      start_zoom_hfov=50.0)
    assert any(c[1] > 0 for c in commands) and all(c[1] >= 0 for c in commands)  # never back against the walk
    assert abs(errors[-1][1]) < Framing().dead_zone_x * W and all(c[1] == 0 for c in commands[-100:])


def test_dithering_between_two_steps_far_apart_averages_the_wanted_speed():
    from trackxen.control.controller import DITHER_HOLD, Controller
    from trackxen.core.camera_models import P400_PAN_SPEEDS

    c = Controller()
    table = P400_PAN_SPEEDS  # steps 2 and 3: 1.27 and 2.26 deg/s, the P400 at tele
    now, dt, moved, changes = 0.0, 0.02, 0.0, 0
    c._step[0] = 2
    for _ in range(int(4.0 / dt)):
        step = c._dither(0, table, 1.7, 2, now, dt)
        changes += step != c._step[0]
        c._step[0] = step
        moved += table[step - 1] * dt
        now += dt
    assert moved / 4.0 == pytest.approx(1.7, rel=0.05)
    assert 4 <= changes <= 4.0 / DITHER_HOLD  # alternates, at most every DITHER_HOLD s
    # the other way, too
    c._step[0] = -3
    assert c._dither(0, table, -1.7, -3, now, dt) in (-2, -3)
    # neighbours close together (10.76 and 11.7): the hysteresis' step as it is
    c._step[0] = 9
    assert c._dither(0, table, 11.2, 9, now, dt) == 9
