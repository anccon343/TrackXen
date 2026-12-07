"""The loop through two to four shots: easing curves, the follower against a simulated camera, and the session's rules."""

import time

import pytest

from trackxen.control import loop as loops
from trackxen.control.camera import Pose
from trackxen.control.controller import SpeedTable
from trackxen.control.lens import Lens
from trackxen.core.config import CameraConfig
from trackxen.core.tracking_settings import LoopSettings

from test_session import ZOOM, FakeLink, Log

P400_PAN = [1.74, 2.29, 3.13, 4.31, 6.04, 7.92, 9.93, 11.81, 14.72, 17.29, 20.49, 23.68, 27.08, 30.83]


# --- the curves ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("kind", loops.EASINGS)
def test_every_curve_goes_from_start_to_end_without_turning_back(kind):
    values = [loops.ease(kind, 0.5, k / 100) for k in range(101)]
    assert values[0] == 0.0 and values[-1] == 1.0
    assert all(b >= a - 1e-9 for a, b in zip(values, values[1:]))


def test_ease_in_starts_slowly_ease_out_stops_slowly_and_in_out_does_both():
    assert loops.ease("ease_in", 0.5, 0.1) < 0.05 and loops.ease_rate("ease_in", 0.5, 0.0) < 0.1
    assert loops.ease("ease_out", 0.5, 0.9) > 0.95 and loops.ease_rate("ease_out", 0.5, 1.0) < 0.1
    assert loops.ease_rate("ease_in_out", 0.5, 0.0) < 0.1 and loops.ease_rate("ease_in_out", 0.5, 1.0) < 0.1
    assert loops.ease("ease_in_out", 0.5, 0.5) == pytest.approx(0.5, abs=1e-6)  # symmetric
    assert loops.ease("linear", 0.5, 0.3) == pytest.approx(0.3)


def test_stronger_easing_is_gentler_at_the_ends_and_faster_in_the_middle():
    soft, strong = (loops.peak_rate("ease_in_out", a) for a in (0.2, 0.7))
    assert loops.peak_rate("linear", 0.5) == pytest.approx(1.0)
    assert 1.0 < soft < strong
    assert loops.ease("ease_in_out", 0.7, 0.15) < loops.ease("ease_in_out", 0.2, 0.15)


def test_the_fastest_move_respects_the_cameras_top_speed_and_the_easing():
    speeds, lens = SpeedTable(), Lens()
    a, b = loops.Shot(-30, 0, ZOOM), loops.Shot(30, 0, ZOOM)
    linear = loops.fastest(a, b, "linear", 0.5, speeds, lens)
    eased = loops.fastest(a, b, "ease_in_out", 0.5, speeds, lens)
    assert linear == pytest.approx(60 / (130 * loops.SPEED_MARGIN), abs=0.1)
    assert eased > linear
    assert loops.slowest_smooth(a, b, SpeedTable(P400_PAN, P400_PAN)) == pytest.approx(60 / 1.74, abs=0.1)


# --- the follower against a simulated camera ------------------------------------------------------------

def two(a, b, **kw):
    """A plan between two shots A and B."""
    return loops.LoopPlan((("a", a), ("b", b)), **kw)


class SimCamera:
    """Speed steps take effect `delay` s after they are sent; positions are reported `report` s late."""

    def __init__(self, speeds: SpeedTable, zoom_rates: list[float], pan=0.0, tilt=0.0, zoom=ZOOM, delay=0.06, report=0.04):
        self.speeds, self.zoom_rates = speeds, zoom_rates
        self.pan, self.tilt, self.zoom = pan, tilt, zoom
        self.delay, self.report = delay, report
        self.pending: list[tuple[float, tuple[int, int, int]]] = []
        self.active = (0, 0, 0)
        self.history: list[Pose] = []
        self.sent: list[tuple[int, int, int]] = []

    def send(self, now, steps):
        if not self.sent or steps != self.sent[-1]:
            self.pending.append((now + self.delay, steps))
        self.sent.append(steps)

    def run(self, now, dt):
        while self.pending and self.pending[0][0] <= now:
            self.active = self.pending.pop(0)[1]
        p, t, z = self.active
        self.pan += SpeedTable.speed_of(self.speeds.pan, p) * dt
        self.tilt += SpeedTable.speed_of(self.speeds.tilt, t) * dt
        if z:
            self.zoom = min(16384.0, max(0.0, self.zoom + self.zoom_rates[abs(z) - 1] * dt * (1 if z > 0 else -1)))
        self.history.append(Pose(now, self.pan, self.tilt, self.zoom))

    def pose(self, now):
        seen = [p for p in self.history if p.t <= now - self.report] or self.history[:1]
        return seen[-1]


def run_loop(plan, seconds, cam=None, speeds=None, lens=None):
    speeds, lens = speeds or SpeedTable(), lens or Lens()
    follower = loops.Follower(speeds, lens.zoom_max)
    cam = cam or SimCamera(speeds, [800.0 * (k + 1) for k in range(8)], pan=plan.points[0][1].pan, tilt=plan.points[0][1].tilt,
                             zoom=plan.points[0][1].zoom)
    now, dt = 1000.0, 0.02
    cam.run(now, 0.0)
    runner = loops.LoopRunner(plan, lens, follower, cam.pose(now), now)
    errors, log = [], []
    for _ in range(int(seconds / dt)):
        pose = cam.pose(now)
        steps = runner.step(now, pose)
        cam.send(now, steps)
        if runner.phase == "move" and not runner.lead:
            where, _ = runner.glide.at(now - runner.started)
            errors.append(abs(where.pan - cam.pan))
        log.append((now, runner.phase, runner.at_name, cam.pan, cam.tilt, cam.zoom))
        now += dt
        cam.run(now, dt)
        if runner.ended:
            break
    return runner, cam, errors, log, follower


def test_the_camera_follows_an_eased_pan_and_comes_back():
    plan = two(loops.Shot(-20, 0, ZOOM), loops.Shot(20, 5, ZOOM), duration=8.0, hold=1.0, zoom=False)
    runner, cam, errors, log, _ = run_loop(plan, 19.5)  # A -> B, a pause, B -> A, a pause, then on again
    assert not runner.ended and runner.legs == 2
    assert max(errors) < 1.0  # within a degree of the eased path all the way (40 degrees in 8 s)
    at_b = [row for row in log if row[1] == "hold" and row[2] == "b"]
    assert at_b and abs(at_b[0][3] - 20) < 0.4 and abs(at_b[0][4] - 5) < 0.4
    # eased: the first second covers far less than the linear share of the way
    first = [row for row in log if row[0] - log[0][0] <= 1.0]
    assert abs(first[-1][3] - -20) < 40 / 8 * 0.6


def test_speed_steps_change_calmly_not_back_and_forth_every_tick():
    plan = two(loops.Shot(-20, 0, ZOOM), loops.Shot(20, 0, ZOOM), duration=10.0, hold=0.0, zoom=False, mode="forward")
    _, cam, _, _, _ = run_loop(plan, 12.0)
    pans = [s[0] for s in cam.sent]
    changes = sum(1 for a, b in zip(pans, pans[1:]) if a != b)
    flips = sum(1 for a, b, c in zip(pans, pans[1:], pans[2:]) if a == c != b)
    assert changes < 60  # about 600 ticks
    assert flips < 6


def test_a_single_move_ends_by_itself_at_the_other_shot():
    plan = two(loops.Shot(0, 0, ZOOM), loops.Shot(15, -3, ZOOM), duration=4.0, hold=0.5, zoom=False, mode="forward")
    runner, cam, _, _, _ = run_loop(plan, 10.0)
    assert runner.ended == "done" and runner.legs == 1
    assert abs(cam.pan - 15) < 0.4 and abs(cam.tilt + 3) < 0.4


def test_the_zoom_glides_too_and_its_speed_is_learned():
    lens = Lens()
    plan = two(loops.Shot(0, 0, 1000.0), loops.Shot(10, 0, 9000.0), duration=6.0, hold=0.5, mode="forward")
    real = [1500.0 * (k + 1) for k in range(8)]  # twice the first guess
    cam = SimCamera(SpeedTable(), real, pan=0.0, zoom=1000.0)
    runner, cam, _, _, follower = run_loop(plan, 10.0, cam=cam, lens=lens)
    assert runner.ended == "done"
    assert abs(cam.zoom - 9000.0) < loops.ARRIVED_ZOOM * lens.zoom_max * 1.5
    guess = lens.zoom_max / loops.ZOOM_FULL_RANGE_S / 8
    assert any(rate > guess * 1.3 * (k + 1) for k, rate in enumerate(follower.zoom_rates))


def test_from_elsewhere_the_camera_first_glides_to_the_starting_shot():
    plan = two(loops.Shot(-10, 0, ZOOM), loops.Shot(10, 0, ZOOM), duration=5.0, hold=0.3, zoom=False)
    cam = SimCamera(SpeedTable(), [800.0] * 8, pan=30.0)
    runner, cam, _, log, _ = run_loop(plan, 25.0, cam=cam)
    phases = [row[1] for row in log]
    assert phases[0] == "move" and log[0][2] == "a"
    holds = [row for row in log if row[1] == "hold"]
    assert holds and abs(holds[0][3] - -10) < 0.4  # first stop: A
    assert runner.legs >= 2


def test_a_camera_that_does_not_follow_stops_the_loop():
    class Stuck(SimCamera):
        def run(self, now, dt):
            self.history.append(Pose(now, self.pan, self.tilt, self.zoom))  # never moves

    plan = two(loops.Shot(0, 0, ZOOM), loops.Shot(40, 0, ZOOM), duration=4.0, zoom=False)
    runner, _, _, _, _ = run_loop(plan, 6.0, cam=Stuck(SpeedTable(), [800.0] * 8))
    assert runner.ended == "the camera isn't following the path"


def test_the_route_through_four_shots_back_and_forth_or_round():
    shots = tuple((n, loops.Shot(k * 10.0, 0, ZOOM)) for k, n in enumerate("abcd"))
    plan = loops.LoopPlan(shots, 5.0)
    assert plan.order() == [0, 1, 2, 3, 2, 1]  # then A again
    assert len(plan.legs()) == 6
    plan.route = "round"
    assert plan.order() == [0, 1, 2, 3] and len(plan.legs()) == 4  # D -> A closes the round
    plan.mode = "back"
    assert plan.order() == [3, 2, 1, 0] and len(plan.legs()) == 3


def test_the_camera_visits_c_and_d_and_comes_back_through_them():
    shots = (("a", loops.Shot(0, 0, ZOOM)), ("b", loops.Shot(10, 0, ZOOM)), ("c", loops.Shot(10, 6, ZOOM)),
             ("d", loops.Shot(-5, 6, ZOOM)))
    plan = loops.LoopPlan(shots, duration=2.5, hold=0.3, zoom=False)
    runner, cam, errors, log, _ = run_loop(plan, 6 * 3.5 + 1.0)
    stops = []
    for row in log:
        if row[1] == "hold" and (not stops or stops[-1][0] != row[2]):
            stops.append((row[2], row[3], row[4]))
    assert [name for name, _, _ in stops][:6] == ["b", "c", "d", "c", "b", "a"]
    d = next(s for s in stops if s[0] == "d")
    assert abs(d[1] - -5) < 0.4 and abs(d[2] - 6) < 0.4
    assert max(errors) < 1.0 and not runner.ended


def test_once_forward_through_three_shots_pauses_at_the_middle_one_and_ends():
    shots = (("a", loops.Shot(0, 0, ZOOM)), ("b", loops.Shot(8, 0, ZOOM)), ("d", loops.Shot(8, -4, ZOOM)))
    plan = loops.LoopPlan(shots, duration=2.0, hold=0.4, zoom=False, mode="forward")
    runner, cam, _, log, _ = run_loop(plan, 10.0)
    assert runner.ended == "done" and runner.legs == 2
    assert any(row[1] == "hold" and row[2] == "b" for row in log)
    assert abs(cam.pan - 8) < 0.4 and abs(cam.tilt + 4) < 0.4


# --- the session ---------------------------------------------------------------------------------------

def looping_session():
    log = Log()
    from trackxen.core.session import CameraSession
    s = CameraSession(CameraConfig(id="cam1", video_delay=0.0), FakeLink(), log=log)
    saved = []
    s.save = lambda: saved.append(True)
    s.link.set_pose(-10.0, 0.0)
    s.loop_capture("a")
    s.link.set_pose(10.0, 2.0)
    s.loop_capture("b")
    return s, log, saved


def test_points_are_taken_from_the_view_and_saved():
    s, log, saved = looping_session()
    lp = s.cfg.loop
    assert lp.a.set and lp.a.pan == -10.0 and lp.b.pan == 10.0 and lp.b.tilt == 2.0
    assert len(saved) == 2 and log.said("loop point B: the view now")


def test_a_point_from_a_preset_is_taken_once_the_camera_stands_still_there():
    s, log, saved = looping_session()
    s.loop_capture("a", preset=3)
    assert s.link.presets == [2] and s.move is not None
    s.link.set_pose(-25.0, 4.0, t=time.monotonic() - 1.0)  # arrived a while ago, still since
    s.move.started -= 1.0
    s.tick(time.monotonic())
    assert s.cfg.loop.a.pan == -25.0 and s.cfg.loop.a.preset == 3 and log.said("loop point A: preset 3")


def test_starting_the_loop_switches_tracking_off_and_drives_the_camera():
    s, log, _ = looping_session()
    s.tracking = True
    s.loop_start()
    assert not s.tracking and s.loop is not None and log.said("loop A ↔ B started")
    for _ in range(20):
        s.tick(time.monotonic())
    assert s.status()["loop"]["running"] and s.companion_status()["loop"]


@pytest.mark.parametrize("interrupt, why", [
    (lambda s: s.manual(5, 0, 0), "moved by hand"),
    (lambda s: s.recall_preset(4), "preset 4 recalled"),
    (lambda s: s.set_tracking(True), "auto tracking switched on"),
    (lambda s: s.halt(), "camera stopped"),  # STOP ALL
])
def test_the_operator_taking_the_camera_ends_the_loop(interrupt, why):
    s, log, _ = looping_session()
    s.loop_start()
    interrupt(s)
    assert s.loop is None and log.said(f"loop stopped: {why}")


def test_stop_slows_the_camera_down_instead_of_a_jolt():
    s, log, _ = looping_session()
    s.link.set_pose(-10.0, 0.0)
    s.loop_start()
    s._send(12, 0, 0)  # the loop at speed
    s.loop_stop()
    assert s.loop is None and log.said("loop stopped: Stop pressed")
    first = s.link.requests[-1]
    assert first[0] > 0  # not a stop straight away
    end = time.monotonic() + 1.0
    while time.monotonic() < end and s.link.requests[-1] != (0, 0, 0):
        s.tick(time.monotonic())
    assert s.link.requests[-1] == (0, 0, 0)


def test_the_loop_needs_two_different_points():
    s, _, _ = looping_session()
    s.cfg.loop.b = s.cfg.loop.a.model_copy()
    with pytest.raises(ValueError, match="same shot"):
        s.loop_start()
    s.cfg.loop = LoopSettings()
    with pytest.raises(ValueError, match="at least two loop points"):
        s.loop_start()


def test_points_c_and_d_join_the_loop_and_can_be_cleared():
    s, log, saved = looping_session()
    s.link.set_pose(20.0, 6.0)
    s.loop_capture("d")  # C unset: A, B, D
    assert [n for n, _ in s.cfg.loop.points()] == ["a", "b", "d"]
    s.loop_start()
    assert log.said("loop A ↔ B ↔ D started") and s.loop.plan.names == ("a", "b", "d")
    s.loop_update({"route": "round"})  # a different route: the running loop stops
    assert s.loop is None and log.said("loop stopped: the loop's shots or route changed")
    s.loop_start("forward")
    assert log.said("move A → B → D started")
    s.loop_clear("d")
    assert not s.cfg.loop.d.set and s.loop is None and log.said("loop point D cleared")
    with pytest.raises(ValueError):
        s.loop_clear("a")
    assert s.companion_status()["loop_ready"]


def test_a_round_needs_its_closing_move_to_be_a_move_too():
    s, _, _ = looping_session()
    s.cfg.loop.c = s.cfg.loop.a.model_copy()  # C = A: back and forth is fine, round would stand still C -> A
    s.loop_start()
    s.loop_stop()
    s.cfg.loop.route = "round"
    with pytest.raises(ValueError, match="same shot"):
        s.loop_start()


def test_once_ab_and_ba_are_still_understood():
    s, log, _ = looping_session()
    s.loop_start("ba")
    assert s.loop.plan.mode == "back" and log.said("move B → A started")


def test_a_time_too_short_for_the_camera_is_lengthened_and_said():
    s, log, _ = looping_session()
    s.loop_update({"duration": 0.5, "easing": "ease_in_out", "b": {"pan": 150.0}})  # 160 degrees in half a second
    s.loop_start()
    assert s.loop.plan.duration > 0.5 and log.said("too fast for this camera")


def test_audio_follow_leaves_a_looping_camera_alone():
    s, log, _ = looping_session()
    s.loop_start()
    s.audio_cue(1, "Pastor", 5, "", False)
    assert s.loop is not None and s.cue is None and log.said("this camera is looping")


def test_the_loop_settings_survive_a_save_and_load():
    cfg = CameraConfig(id="cam1")
    cfg.loop = LoopSettings.model_validate({"duration": 12, "easing": "ease_out", "ease": 0.3,
                                            "a": {"set": True, "pan": 1, "tilt": 2, "zoom": 300, "preset": 4}})
    again = CameraConfig.model_validate_json(cfg.model_dump_json())
    assert again.loop == cfg.loop
    with pytest.raises(ValueError):
        LoopSettings.model_validate({"easing": "bounce"})
