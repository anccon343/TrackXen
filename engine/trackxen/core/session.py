"""One camera's tracking: who the target is, and what the camera should do now.

Statuses:
- idle: Auto Tracking is off
- no_target: on, Auto Select off, nobody picked yet (the operator clicks a person)
- searching: on, Auto Select is looking for someone
- tracking, or angle_fixed while the target is inside a fixed viewing angle area
- lost: the target hasn't been seen for `lost_after` s; the camera keeps its view or, after
  a while, returns to the home position
- no_video: no detections arriving; the watchdog stopped the camera

The active profile (slot) decides the rest: areas, composition, sensitivity, the initial
position, and whether tracking restarts after someone moves the camera by hand.
"""

from __future__ import annotations

import asyncio
import dataclasses
import math
import time
from collections.abc import Callable
from dataclasses import dataclass

from trackxen.control.camera import CameraLink, Pose
from trackxen.control.controller import Controller, Observation, SpeedTable, cut_at_bottom
from trackxen.control import loop as loops
from trackxen.control.kalman import AngleKalman
from trackxen.control.lens import Lens
from trackxen.control.shaper import ManualShaper
from trackxen.core.config import CameraConfig
from trackxen.core.tracking_settings import (SLOTS, AppSettings, Area, LOOP_POINTS, LoopPoint, LoopSettings, PresetLink, View,
                                             default_slots, merge,
                                             manual_ramp, sensitivity_gain, smoothness_motion, view_area)
from trackxen.rules import areas as rules
from trackxen.rules.framing import Framer, Shot
from trackxen.rules.geometry import area_from_view, area_to_view, view_edges, view_to_room

IDLE, NO_TARGET, SEARCHING, TRACKING, ANGLE_FIXED, LOST, NO_VIDEO = (
    "idle", "no_target", "searching", "tracking", "angle_fixed", "lost", "no_video")
FIXED_EXIT_MARGIN = 0.05  # the target must leave a fixed area by this share of its size (no flapping)
QUIET_AFTER_MOVE = 1.0  # s after our own moves before camera motion counts as someone else's
AIR_BLEND_S = 1.0  # seconds to blend between the normal and the on-air motion
POSE_SPEED_WINDOW = 0.25  # s of position history for the camera's speed (moving the newest position on to now)
# s: a position is moved on at most this far. Without FreeD (VISCA polled 10 times a second, each reading dated halfway
# through a 40-90 ms inquiry) the newest one is 20-150 ms old.
POSE_AHEAD_MAX = 0.2
CUE_TIMEOUT = 8.0  # s an audio cue waits for its person to show up
STILL_BEFORE_RESUME = 1.0  # s the camera must be still before tracking restarts after a manual move
AREA_KINDS = ("priority", "fixed", "auto_select", "exclusion", "halting")
PRESETS = 128  # VISCA preset numbers 0..127, shown as 1..128
EDGES = ("left", "right", "top", "bottom")
LOOP_STOP_RAMP = 0.6  # s: Stop on a loop slows the camera down over this long (STOP ALL stops at once)
# What the operator calls the places "go to" moves to (the event log)
VIEW_NAMES = {"initial": "home position", "left": "left limit", "right": "right limit", "top": "top limit",
              "bottom": "bottom limit", "priority": "keep-in-shot area", "auto_select": "pick area",
              "fixed": "fixed shot area", "exclusion": "ignore area", "halting": "no-tracking area"}


def _finite(*values: float) -> None:
    """Points and positions from pages and Companion must be numbers (NaN would steer the camera)."""
    if not all(math.isfinite(v) for v in values):
        raise ValueError("positions must be numbers")


@dataclass
class Move:
    """An absolute move this app started: home position, a fixed shot area, Go to, preset."""

    reason: str
    target: View | None  # None: preset recall (position unknown; done when the camera stops)
    started: float
    deadline: float
    then_track: bool = False  # Camera Preset Link "On": start Auto Tracking when it is done
    on_arrival: Callable[[Pose], None] | None = None  # e.g. take a loop point from a preset once there


class CameraSession:
    def __init__(self, cfg: CameraConfig, link: CameraLink, counters=None, log=None):
        self.cfg, self.link, self.counters, self.log = cfg, link, counters, log
        self.lens = Lens.from_config(cfg.lens)
        self.controller = Controller(self.lens, SpeedTable(cfg.pan_speeds, cfg.tilt_speeds))
        self.controller.constrain = self._constrain
        self.selector = rules.AutoSelector()
        self.framer = Framer()  # Auto Framing: what the controller frames (a group, face direction, ...)
        self.head = AngleKalman()  # the target's own head, for re-finding (the controller may frame a group)
        self.shot: Shot | None = None
        self.face_names: dict[str, str] = {}  # registered face id -> name (kept up to date by the app)
        self.target_face: str | None = None  # the target's registered face, once recognised
        self.tracking = False
        self.no_video = False
        self.target_id: int | None = None
        self.stale_id = False  # target_id is from an earlier vision worker (ids start at 1 again): find the person afresh
        self.latest: dict | None = None  # newest "tracks" message
        self.people: list[rules.Placed] = []  # its people, placed in room angles
        self.zones: dict[int, str] = {}  # person -> "halting" / "excluded" (can't be picked)
        self.last_tracks_at = 0.0
        self.last_seen = 0.0  # when the target was last seen
        self.last_seen_captured = 0.0  # capture time of that frame
        self.lost_since: float | None = None  # target lost or released: runs the return-home timer
        self.went_home = False
        self.fixed: int | None = None  # the fixed viewing angle area holding the shot
        self.move: Move | None = None
        self.paused = False  # someone moved the camera by hand: hands off until it is still again
        self.still_since: float | None = None
        self.quiet_until = 0.0
        self.source_stats: dict = {}
        self.engine = ""
        self.manual_until = 0.0
        self._manual_active = False
        self._manual_want = (0, 0, 0)  # the joystick's speed steps while held
        self.shaper = ManualShaper(SpeedTable(cfg.pan_speeds, cfg.tilt_speeds))  # ramps them (Pan/Tilt Smoothness)
        self.last_command = (0, 0, 0)
        self.debug: dict = {}
        self.settings_rev = 0  # bumped on every settings change, so pages know to reload them
        self._background: set[asyncio.Task] = set()
        self.counts = {"targets_lost": 0, "refinds": 0, "watchdog_stops": 0, "manual_operations": 0}
        self.on_air_tally = False  # vMix says this camera's input is on Program
        # "speeds" / "video_delay" while a calibration drives the camera (control/calibrate.py): nothing else moves it
        self.calibrating: str | None = None
        self.calibration: dict | None = None  # the last calibration: what, state, progress lines, result
        self.on_air_manual: bool | None = None  # the operator's switch (None: follow vMix)
        self.air = 0.0  # 0 = normal motion, 1 = on-air motion (blended)
        self.audio_follow = True  # this camera may answer microphones
        self.manual_at = -1e9  # when the operator last moved this camera or picked its target
        self.cue: tuple[str, str, float, int] | None = None  # audio cue: (face id or "", label, deadline, channel)
        self.framing_mic: int | None = None  # the mic whose person an answered cue found (until the target changes)
        self.loop: loops.LoopRunner | None = None  # the loop between two shots, while it runs
        self.loop_follower = loops.Follower(SpeedTable(cfg.pan_speeds, cfg.tilt_speeds), self.lens.zoom_max)
        self.loop_note = ""  # why the loop's time was lengthened (the camera can't go that fast)
        self._stop_ramp: float | None = None  # a slow-down's ramp instead of the joystick's (a loop's Stop)
        self.save: Callable[[], None] | None = None  # saves the settings (set by the app)
        self.refresh()

    @property
    def slot(self) -> AppSettings:
        return self.cfg.slot

    @property
    def on_air(self) -> bool:
        return self.on_air_tally if self.on_air_manual is None else self.on_air_manual

    @property
    def state(self) -> str:
        if not self.tracking:
            return IDLE
        if self.no_video:
            return NO_VIDEO
        if self.target_id is None:  # looking by itself (auto select or registered faces), or waiting for a click
            return SEARCHING if self.slot.auto_select.enabled or self.slot.registered_faces else NO_TARGET
        if self.lost_since is not None:
            return LOST
        return ANGLE_FIXED if self.fixed is not None else TRACKING

    _revs = 0  # every session's settings_rev comes from this one count (see below)

    @property
    def settings_rev(self) -> int:
        """Bumped (+= 1) on every settings change, so pages know to reload them. Applying settings or
        loading a show file makes new sessions: their count goes on from above the old ones'."""
        return self._settings_rev

    @settings_rev.setter
    def settings_rev(self, value: int) -> None:
        CameraSession._revs = max(CameraSession._revs + 1, value)
        self._settings_rev = CameraSession._revs

    # --- settings ----------------------------------------------------------------------

    def refresh(self) -> None:
        """Apply the active profile (after any settings change)."""
        slot = self.slot
        framing = slot.composition
        if not slot.halting_area:  # Pan/Tilt Halting Area off: movement follows the sensitivity alone
            framing = dataclasses.replace(framing, dead_zone_x=0.01, dead_zone_y=0.01)
        self._framing = framing
        self._motion = smoothness_motion(dataclasses.replace(self.cfg.motion, gain=sensitivity_gain(slot.sensitivity)),
                                         slot.smoothness)
        self._apply_air()
        self.controller.fix_tilt = slot.fix_tilt
        self.controller.max_zoom = rules.max_zoom_for_priority(slot, self.lens)
        if self.fixed is not None and (slot.priority_area.enabled or not slot.fixed_areas[self.fixed].enabled):
            self.fixed = None
        self.settings_rev += 1

    def _apply_air(self) -> None:
        """The controller's motion and dead zone: normal, on-air, or a blend while switching."""
        a, oa = self.air, self.slot.on_air
        if not oa.enabled:
            a = 0.0
        m, f = self._motion, self._framing
        scale = 1.0 + (oa.speed - 1.0) * a
        self.controller.motion = dataclasses.replace(
            m, max_pan=m.max_pan * scale, max_tilt=m.max_tilt * scale,
            max_accel=m.max_accel * (1.0 + (oa.accel - 1.0) * a),
            max_zoom_step=m.max_zoom_step if a < 0.5 else (1 if oa.zoom == "slow" else 0))
        grow = 1.0 + (oa.dead_zone - 1.0) * a
        self.controller.framing = dataclasses.replace(f, dead_zone_x=f.dead_zone_x * grow, dead_zone_y=f.dead_zone_y * grow)

    def set_on_air(self, on: bool | None) -> None:
        """The manual on-air switch: True/False, or None to follow vMix again."""
        self.on_air_manual = on
        self._event("on air", "on-air switch: " + ("follow vMix" if on is None else "on" if on else "off"))

    def _holding_back(self) -> bool:
        """Live on Program with "wait": no new targets or big moves until off Program."""
        oa = self.slot.on_air
        return self.on_air and oa.enabled and oa.retarget == "wait"

    def set_slot(self, index: int) -> None:
        if not 0 <= index < SLOTS:
            raise ValueError(f"profile must be 1..{SLOTS}")
        if index != self.cfg.active_slot:
            self.cfg.active_slot = index
            self.fixed = None
            self.selector.reset()
            self._event("settings", f"profile {index + 1} in use: {self.slot.name}")
        self.refresh()

    def update_slot(self, patch: dict, index: int | None = None) -> AppSettings:
        """Change profile values (validated). Live at once; Save writes them to disk (so does any
        other change that saves the settings: they are part of the running settings)."""
        i = self.cfg.active_slot if index is None else index
        data = self.cfg.slots[i].model_dump()
        merge(data, patch)
        self.cfg.slots[i] = AppSettings.model_validate(data)
        self.refresh()
        return self.cfg.slots[i]

    def initialize(self, scope: str) -> None:
        """Reset: the selected profile, or all of them and the preset actions."""
        if scope == "all":
            self.cfg.slots = default_slots()
            self.cfg.preset_links = {}
        else:
            self.cfg.slots[self.cfg.active_slot] = default_slots()[self.cfg.active_slot]
        self.fixed = None
        self._event("settings", f"reset {'all profiles and preset actions' if scope == 'all' else 'profile ' + str(self.cfg.active_slot + 1)} to defaults")
        self.refresh()

    def set_preset_link(self, number: int, auto_tracking: str, slot: int) -> None:
        if not 1 <= number <= PRESETS:
            raise ValueError(f"preset number must be 1..{PRESETS}")
        if auto_tracking == "" and slot == 0:
            self.cfg.preset_links.pop(number, None)
        else:
            self.cfg.preset_links[number] = PresetLink(auto_tracking=auto_tracking, slot=slot)
        self.settings_rev += 1

    def _area(self, kind: str, index: int = 0) -> Area:
        slot = self.slot
        if kind == "priority":
            return slot.priority_area
        if kind == "auto_select":
            return slot.auto_select.area
        lists = {"fixed": slot.fixed_areas, "exclusion": slot.exclusion_areas, "halting": slot.halting_areas}
        if kind not in lists:
            raise ValueError(f"unknown area {kind}")
        return lists[kind][index]

    def set_area(self, kind: str, index: int = 0, rect: list[float] | None = None,
                 enabled: bool | None = None) -> Area:
        """Place an area by a rectangle on the current picture (0..1) and/or switch it on or off.

        An area switched on before it was ever placed starts in the middle of the picture. The
        camera angle it was placed at is kept: View returns there, and a fixed viewing angle
        area holds exactly that shot.
        """
        area = self._area(kind, index)
        on = area.enabled if enabled is None else bool(enabled)
        if rect is None and on and not area.view.set:
            rect = [0.3, 0.3, 0.7, 0.7]
        placed = None
        if rect is not None:  # worked out before anything changes: a refused command leaves the area as it was
            _finite(*rect)
            pose = self.require_pose()
            placed = area_from_view(*rect, pose, self.lens)
        area.enabled = on
        if placed is not None:
            area.left, area.right, area.top, area.bottom = placed.left, placed.right, placed.top, placed.bottom
            area.view = View(set=True, pan=pose.pan, tilt=pose.tilt, zoom=pose.zoom)
        self.refresh()
        return area

    def capture(self, what: str, index: int = 0) -> None:
        """Capture: the current view becomes the home position, a pan/tilt limit,
        or the angle an area shows (for a fixed viewing angle area: the shot it holds)."""
        pose = self.require_pose()
        slot = self.slot
        here = View(set=True, pan=pose.pan, tilt=pose.tilt, zoom=pose.zoom)
        if what == "initial":
            slot.initial = here
        elif what in EDGES:
            setattr(slot.shooting_range, what, view_edges(pose, self.lens)[what])
        elif what in AREA_KINDS:
            self._area(what, index).view = here
        else:
            raise ValueError(f"unknown capture {what}")
        self.refresh()

    def require_pose(self) -> Pose:
        pose = self.link.pose_now()
        if pose is None:
            raise ValueError("the camera's position is not known yet")
        return pose

    def _constrain(self, pan: float, tilt: float, hfov: float, vfov: float) -> tuple[float, float]:
        slot = self.slot
        pan, tilt = rules.keep_priority_in_view(slot, pan, tilt, hfov, vfov)
        return rules.clamp_to_range(slot, pan, tilt, hfov, vfov)  # the shooting range always wins

    # --- operator actions ---------------------------------------------------------

    def set_tracking(self, on: bool, reason: str = "", start_at_initial: bool = True) -> None:
        if on and self.calibrating:  # (an audio cue, Companion: the calibration drives the camera until it is done)
            return
        if not on:  # off also cancels what would switch it on again or pick a target by itself
            if self.move:
                self.move.then_track = False
            self.cue = None
        if on and self.loop:
            self._end_loop("auto tracking switched on")
        if on == self.tracking:
            if not on:
                self.halt()  # (already off: a joystick move still slowing down stops at once, too)
            return
        self.tracking = on
        self.controller.reset()
        self.framer.reset()
        self.selector.reset()
        self.paused, self.fixed = False, None
        self.lost_since, self.went_home = None, False
        self._event("tracking", ("auto tracking on" if on else "auto tracking off") + (f": {reason}" if reason else ""))
        if not on:
            self.halt()
        elif start_at_initial and self.target_id is None and self.slot.initial.set:
            self.go_to(self.slot.initial, "home position")  # the view tracking starts from

    def select_at(self, x: float, y: float) -> tuple[int | None, str]:
        """Lock onto the person at a point of the picture (0..1 coordinates)."""
        _finite(x, y)
        msg = self.latest
        if not msg or not msg["tracks"]:
            return None, "nobody in the picture"
        px, py = x * msg["width"], y * msg["height"]
        inside = [t for t in msg["tracks"] if t["box"][0] <= px <= t["box"][2] and t["box"][1] <= py <= t["box"][3]]
        if inside:
            pick = min(inside, key=lambda t: (t["box"][2] - t["box"][0]) * (t["box"][3] - t["box"][1]))
        else:
            def dist(t):
                cx, cy = (t["box"][0] + t["box"][2]) / 2, (t["box"][1] + t["box"][3]) / 2
                return ((cx - px) / msg["width"]) ** 2 + ((cy - py) / msg["height"]) ** 2
            pick = min(msg["tracks"], key=dist)
            if dist(pick) > 0.15 ** 2:
                return None, "nobody there"
        if self.zones.get(pick["id"]) == "halting":
            return None, "that person is inside a no-tracking area"
        self.manual_at = time.monotonic()
        self.drop_cue()  # the operator's pick wins over a microphone still waiting for its person
        self.select_id(pick["id"])
        return pick["id"], ""

    def select_id(self, track_id: int | None, how: str = "selected") -> None:
        self.target_id, self.stale_id = track_id, False
        self._forget_person()
        self.selector.reset()
        self.lost_since, self.went_home, self.fixed = None, False, None
        if track_id is None:
            self._event("target", "target cleared")
            return
        self._event("target", f"target locked: person {track_id} ({how})")
        self.last_seen = time.monotonic()

    def manual(self, pan: int, tilt: int, zoom: int, hold: float = 0.3) -> None:
        """Joystick/buttons in this app, Companion and the API: they override tracking while held. With
        "Restart Tracking After Manual Operation" off, a press turns Auto Tracking off.

        The page repeats the command while a button is held; if it stops repeating (released,
        or the connection dropped), tick() stops the camera when the hold runs out. Pan and tilt speed
        changes, the stop included, are ramped with the slot's Pan/Tilt Smoothness (control/shaper.py):
        at most manual_ramp() s (0.5 s at 10; at 1 they are sent as they are).
        """
        now = time.monotonic()
        if (pan or tilt or zoom) and self.loop:
            self._end_loop("moved by hand")  # (the press takes over from the loop's speeds, ramped)
        self._stop_ramp = None
        drive = (0, 0) if self._manual_active else self.last_command[:2]  # tracking's drive this press takes over
        if pan or tilt or zoom:
            self.manual_at, self.cue = now, None
        if (pan or tilt or zoom) and self.tracking and not self.slot.restart_after_manual:
            self._manual_operation("moved with the joystick")
        keep = tuple(d if d * w > 0 else 0 for d, w in zip(drive, (pan, tilt)))  # (the same direction on an axis)
        if keep != (0, 0):  # ramp on from the speed under way, not from a stop
            self.shaper.take_over(*keep)
        self.move = None
        self.manual_until = now + hold
        self._manual_active = True
        self._manual_want = (pan, tilt, zoom)
        self._send_manual(now, pan, tilt, zoom)

    def _send_manual(self, now: float, pan: int, tilt: int, zoom: int) -> None:
        """Joystick speeds, pan and tilt ramped."""
        pose = self.link.pose_now()
        fov = None if pose is None else (self.lens.hfov(pose.zoom), self.lens.vfov(pose.zoom))
        ramp = manual_ramp(self.slot.smoothness) if self._stop_ramp is None else self._stop_ramp
        self.shaper.want(now, pan, tilt, ramp, fov)
        self._send(*self.shaper.steps(now), zoom)

    def halt(self) -> None:
        """Stop at once, never ramped (STOP ALL, the watchdog, tracking off, closing the camera): a joystick move
        under way is over (a button still held starts again from rest with its next repeat). A loop ends too."""
        if self.loop:
            self._end_loop("camera stopped")
        self.shaper.reset()
        self._manual_want, self.manual_until = (0, 0, 0), 0.0
        self._send(0, 0, 0)

    def click_center(self, x: float, y: float) -> None:
        """Click Centering: turn so this point of the picture (0..1) comes to the middle."""
        _finite(x, y)
        pose = self.require_pose()
        pan, tilt = view_to_room(x, y, pose, self.lens)
        self.go_to_manually(View(set=True, pan=pan, tilt=tilt, zoom=pose.zoom), "click centering")

    def show(self, what: str, index: int = 0) -> None:
        """The Go to buttons: show the home position, a pan/tilt limit or an area."""
        slot = self.slot
        if what == "initial":
            if not slot.initial.set:
                raise ValueError("no home position captured yet")
            view = slot.initial
        elif what in EDGES:  # put that edge of the picture on the limit
            pose = self.require_pose()
            r, hfov, vfov = slot.shooting_range, self.lens.hfov(pose.zoom), self.lens.vfov(pose.zoom)
            pan = {"left": r.left + hfov / 2, "right": r.right - hfov / 2}.get(what, pose.pan)
            tilt = {"top": r.top - vfov / 2, "bottom": r.bottom + vfov / 2}.get(what, pose.tilt)
            view = View(set=True, pan=pan, tilt=tilt, zoom=pose.zoom)
        else:
            view = rules.view_for_area(self._area(what, index), self.lens)
        self.go_to_manually(view, f"go to {VIEW_NAMES.get(what, what.replace('_', ' '))}" + (f" {index + 1}" if what in ("fixed", "exclusion", "halting") else ""))

    def go_to_manually(self, view: View, reason: str) -> None:
        """An operator-requested absolute move; during tracking it counts as a manual operation."""
        _finite(view.pan, view.tilt, view.zoom)
        self.manual_at, self.cue = time.monotonic(), None
        if self.loop:
            self._end_loop(reason)
        if self.tracking:
            self._manual_operation(reason)
        self.go_to(view, reason)

    def recall_preset(self, number: int) -> None:
        """Recall camera preset `number` (1.., like BirdUI). The preset action decides what
        tracking does: On = start tracking with its profile once there, Off = stop
        tracking, blank = like any manual operation."""
        if self.calibrating:
            return
        if not 1 <= number <= PRESETS:
            raise ValueError(f"preset number must be 1..{PRESETS}")
        self.manual_at, self.cue = time.monotonic(), None  # the operator framed this camera
        if self.loop:
            self._end_loop(f"preset {number} recalled")
        link = self.cfg.preset_links.get(number, PresetLink())
        then_track = link.auto_tracking == "on"
        if link.auto_tracking == "off":
            self.set_tracking(False, f"preset {number} recalled (preset action: stop tracking)")
        elif then_track:
            self.set_tracking(False, f"preset {number} recalled (preset action: start tracking)")
            self.select_id(None)
            self.set_slot(link.slot)
        elif self.tracking:
            self._manual_operation(f"preset {number} recalled")
        now = time.monotonic()
        self.halt()  # (a joystick move slowing down would cancel the recall)
        move = self.move = Move(f"preset {number}", None, now, now + 20.0, then_track)

        def failed() -> None:
            if self.move is move:
                self.move = None

        # the UI counts presets from 1 like BirdUI; VISCA counts from 0 (check in the lab)
        self._spawn(self.link.recall_preset(number - 1), f"preset {number} recall", failed)

    def go_to(self, view: View, reason: str) -> None:
        """Absolute move to a viewing angle at the motion profile's top speed."""
        if self.calibrating:
            return
        now = time.monotonic()
        self.halt()  # (a joystick move slowing down would cancel it)
        pose = self.link.pose_now()
        m = self.controller.motion  # slower while on air
        pan_step = max(SpeedTable.slowest(self.cfg.pan_speeds), SpeedTable.step_for(self.cfg.pan_speeds, m.max_pan))
        tilt_step = max(SpeedTable.slowest(self.cfg.tilt_speeds), SpeedTable.step_for(self.cfg.tilt_speeds, m.max_tilt))
        duration = 4.0  # allowance for zoom and the camera's reaction
        if pose is not None:
            duration += max(abs(view.pan - pose.pan) / SpeedTable.speed_of(self.cfg.pan_speeds, pan_step),
                             abs(view.tilt - pose.tilt) / SpeedTable.speed_of(self.cfg.tilt_speeds, tilt_step))
        move = self.move = Move(reason, view, now, now + duration)
        self._event("camera", f"moving to {reason}")

        def failed() -> None:
            if self.move is move:
                self.move = None

        self._spawn(self.link.goto(view.pan, view.tilt, view.zoom, pan_step, tilt_step), f"move to {reason}", failed)

    def _forget_person(self) -> None:
        """A new (or no) target: forget the old one's motion, framing and head position."""
        self.controller.reset()
        self.framer.reset()
        self.head.reset()
        self.shot = None
        self.target_face = None
        self.framing_mic = None

    def _manual_operation(self, what: str) -> None:
        self.counts["manual_operations"] += 1
        self.manual_at = time.monotonic()
        if self.slot.restart_after_manual:
            self.paused, self.still_since = True, None
            self._event("tracking", f"{what}: tracking paused until the camera is still")
        else:
            self.set_tracking(False, f"{what} (Resume after a manual move is off)")

    def _spawn(self, coro, what: str, on_error=None) -> None:
        """Run a camera command in the background; failures go to the log."""
        async def run():
            try:
                await coro
            except Exception as e:  # noqa: BLE001 - camera unreachable: report it, keep running
                self._event("camera", f"{what} failed: {e}", level="error")
                if on_error:
                    on_error()

        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # no event loop (unit tests): nothing to run it on
            coro.close()
            return
        task = loop.create_task(run())
        self._background.add(task)  # keep a reference until it is done
        task.add_done_callback(self._background.discard)

    # --- loop between two shots (control/loop.py) ------------------------------------------------

    def _shot(self, point: View) -> loops.Shot:
        return loops.Shot(point.pan, point.tilt, point.zoom)

    def loop_limits(self, settings: LoopSettings | None = None) -> dict:
        """The fastest move between the loop's shots this camera can follow (the slowest of the moves), and the
        slowest that is still smooth (slower, it can only creep in small steps), in s; None where not known."""
        lp = settings or self.cfg.loop
        points = lp.points()
        if len(points) < 2:
            return {"fastest": None, "slowest_smooth": None}
        speeds = self.loop_follower.speeds
        legs = self._plan_for(lp, "loop", 1.0).legs()
        return {"fastest": max(loops.fastest(a, b, lp.easing, lp.ease, speeds, self.lens, lp.zoom,
                                             max(self.loop_follower.zoom_rates)) for a, b in legs),
                "slowest_smooth": min(loops.slowest_smooth(a, b, speeds) for a, b in legs)}

    def _plan_for(self, lp: LoopSettings, mode: str, duration: float) -> loops.LoopPlan:
        return loops.LoopPlan(tuple((n, self._shot(p)) for n, p in lp.points()), duration, lp.easing, lp.ease,
                              lp.hold, lp.zoom, mode, lp.route)

    def loop_update(self, patch: dict) -> LoopSettings:
        """Change the loop's settings (validated). A running loop takes them from its next move; one whose shots
        or route changed stops."""
        data = self.cfg.loop.model_dump()
        merge(data, patch)
        self.cfg.loop = LoopSettings.model_validate(data)
        self.settings_rev += 1
        if self.loop and not self.loop.replan(self._loop_plan(self.loop.plan.mode)):
            self.loop_stop("the loop's shots or route changed")
        return self.cfg.loop

    def _loop_plan(self, mode: str) -> loops.LoopPlan:
        lp = self.cfg.loop
        fastest = self.loop_limits()["fastest"] or 0.0
        self.loop_note = f"{lp.duration:g} s is too fast for this camera: {fastest:g} s" if fastest > lp.duration else ""
        return self._plan_for(lp, mode, max(lp.duration, fastest))

    def loop_capture(self, point: str, preset: int = 0) -> None:
        """Set loop point "a".."d": the camera's view now, or (preset 1..) the camera preset's view: the preset
        is recalled and the point taken once the camera stands still there."""
        if point not in LOOP_POINTS:
            raise ValueError("the loop point is a, b, c or d")
        name = point.upper()
        if not preset:
            pose = self.require_pose()
            self._set_loop_point(point, LoopPoint(set=True, pan=pose.pan, tilt=pose.tilt, zoom=pose.zoom))
            self._event("loop", f"loop point {name}: the view now")
            return
        if not 1 <= preset <= PRESETS:
            raise ValueError(f"preset number must be 1..{PRESETS}")
        if self.tracking:
            self.set_tracking(False, f"preset {preset} recalled for loop point {name}")
        self.halt()  # (also a loop under way)
        now = time.monotonic()

        def arrived(pose: Pose) -> None:
            self._set_loop_point(point, LoopPoint(set=True, pan=pose.pan, tilt=pose.tilt, zoom=pose.zoom, preset=preset))
            self._event("loop", f"loop point {name}: preset {preset}")

        move = self.move = Move(f"preset {preset} for loop point {name}", None, now, now + 20.0, on_arrival=arrived)

        def failed() -> None:
            if self.move is move:
                self.move = None

        self.manual_at, self.cue = now, None
        self._spawn(self.link.recall_preset(preset - 1), f"preset {preset} recall", failed)

    def loop_clear(self, point: str) -> None:
        """Clear loop point C or D (A and B stay: a loop needs them)."""
        if point not in ("c", "d"):
            raise ValueError("only loop points C and D can be cleared")
        self._set_loop_point(point, LoopPoint())
        self._event("loop", f"loop point {point.upper()} cleared")

    def _set_loop_point(self, point: str, value: LoopPoint) -> None:
        setattr(self.cfg.loop, point, value)
        if self.loop and not self.loop.replan(self._loop_plan(self.loop.plan.mode)):
            self.loop_stop(f"loop point {point.upper()} changed")
        self.settings_rev += 1
        if self.save:
            self.save()

    def loop_start(self, mode: str = "loop") -> None:
        """Start the loop ("loop": through the shots until stopped) or one run through them ("forward": A -> D,
        "back": D -> A; "ab" / "ba" are the same). Auto tracking goes off; the camera first glides to the starting
        shot if it isn't there."""
        mode = {"ab": "forward", "ba": "back"}.get(mode, mode)
        if mode not in loops.MODES:
            raise ValueError("mode is loop, forward or back")
        lp = self.cfg.loop
        points = lp.points()
        if len(points) < 2:
            raise ValueError("set at least two loop points (A and B) first")
        names = " → ".join(n.upper() for n, _ in points)
        for a, b in self._plan_for(lp, mode, 1.0).legs():
            if a == b:
                raise ValueError("two loop points in a row are the same shot")
        pose = self.require_pose()
        if self.tracking:
            self.set_tracking(False, "loop started")
        self.halt()  # (also an earlier loop, a joystick move or an absolute move under way)
        self.move, self.cue = None, None
        now = time.monotonic()
        self.manual_at = now  # audio-follow leaves it alone
        plan = self._loop_plan(mode)
        self.loop = loops.LoopRunner(plan, self.lens, self.loop_follower, pose, now)
        if mode == "loop":
            how = "loop " + (" ↔ ".join(n.upper() for n, _ in points) if lp.route == "back_and_forth" or len(points) == 2
                             else names + " → A")
        else:
            how = "move " + (names if mode == "forward" else " → ".join(n.upper() for n, _ in reversed(points)))
        self._event("loop", f"{how} started: {plan.duration:g} s per move, {lp.easing.replace('_', ' ')}"
                            + (f", {lp.hold:g} s at each shot" if mode == "loop" or len(points) > 2 else "")
                            + (f" ({self.loop_note})" if self.loop_note else ""))

    def loop_stop(self, why: str = "Stop pressed") -> None:
        """Stop the loop, slowing down over LOOP_STOP_RAMP (STOP ALL and other safety stops are at once)."""
        if not self.loop:
            return
        pan, tilt, _ = self.last_command
        self._end_loop(why)
        self.shaper.take_over(pan, tilt)
        self._stop_ramp = LOOP_STOP_RAMP
        self._manual_active, self.manual_until, self._manual_want = True, 0.0, (0, 0, 0)
        self._send_manual(time.monotonic(), 0, 0, 0)

    def _end_loop(self, why: str, level: str = "info") -> None:
        """The loop is over (the caller sends what the camera does next)."""
        if self.loop:
            legs = self.loop.legs
            self.loop = None
            self.quiet_until = time.monotonic() + QUIET_AFTER_MOVE
            self._event("loop", f"loop stopped: {why}" + (f" (after {legs} moves)" if legs else ""), level=level)

    def _loop_tick(self, now: float) -> None:
        runner = self.loop
        pose = self.link.pose_now()
        if pose is None:
            self._end_loop("the camera's position isn't arriving", level="error")
            self._send(0, 0, 0)
            return
        if (runner.phase == "hold" and now - self.link.last_motion > QUIET_AFTER_MOVE
                and (moved := self._camera_moving(now))):
            self._end_loop(f"camera moved by another controller ({moved})", level="warning")
            self.manual_at = now
            self._send(0, 0, 0)
            return
        steps = runner.step(now, self._pose_for_control(now, pose))
        if runner.ended:
            if runner.ended == "done":
                self.loop = None
                self.quiet_until = now + QUIET_AFTER_MOVE
                self._event("loop", "move done")
            else:
                self._end_loop(runner.ended, level="warning")
            self._send(0, 0, 0)
            return
        self._send(*steps)

    def loop_status(self, now: float) -> dict:
        lp = self.cfg.loop
        return {"running": self.loop is not None, **(self.loop.status(now) if self.loop else {}),
                "settings": lp.model_dump(), "limits": self.loop_limits(), "note": self.loop_note if self.loop else ""}

    # --- vision input ------------------------------------------------------------------

    def on_tracks(self, msg: dict) -> None:
        now = time.monotonic()
        self.latest, self.last_tracks_at = msg, now
        self.engine = msg.get("engine", self.engine)
        if self.counters:
            name = self.cfg.id
            self.counters.add(f"{name}.detections")
            self.counters.add(f"{name}.skipped_frames", msg.get("skipped", 0))
            self.counters.observe(f"{name}.detect_ms", sum(msg["timing"].values()) / max(1, msg.get("batch", 1)))
            exact = msg.get("pipeline_ms")  # measured with perf_counter: t_done - t_frame ticks every 15.6 ms on Windows
            self.counters.observe(f"{name}.pipeline_ms", exact if exact is not None else (msg["t_done"] - msg["t_frame"]) * 1000)
            self.counters.set(f"{name}.people", len(msg["tracks"]))
        captured = msg["t_frame"] - self.cfg.video_delay
        pose = self.link.pose_at(captured)
        if pose is None:
            self.people, self.zones = [], {}
            return
        slot = self.slot
        self.people = rules.place(msg, pose, self.lens)
        self.zones = {p.id: zone for p in self.people if (zone := rules.zone_of(slot, p))}
        if self.target_id is not None:
            self._follow(msg, pose, captured, now)
        looking = (self.tracking and not self.paused and (self.target_id is None or self.lost_since is not None)
                   and not self._holding_back())
        if self.cue and self._answer_cue(slot, now):
            looking = False
        if looking and slot.registered_faces:
            # only registered faces (switched on) are picked, the highest priority first, at once
            self.selector.reset()
            pick = self._registered_pick(slot)
            if pick is not None and (not self._is_target(pick[0]) or pick[1] != self.target_face):
                self.select_id(pick[0], f"registered face: {self.face_names.get(pick[1], pick[1])}")
        elif looking and slot.auto_select.enabled:
            pick = self.selector.update(slot, self.people, now)
            if pick is not None and not self._is_target(pick):
                self.select_id(pick, "auto select")
        else:
            self.selector.reset()

    def audio_cue(self, channel: int, label: str, preset: int | None, face: str, slow: bool) -> None:
        """A microphone started speaking (audio-follow): go to its person's place and track them.

        With a preset the camera goes there first (unless it is live: then only a visible person
        is taken over, with the calm on-air motion); then the person with the mic's registered
        face, or else the person nearest the display position, becomes the target.
        """
        now = time.monotonic()
        if self.loop or self.calibrating:
            self._event("audio", f"{label or f'mic {channel}'} is speaking: this camera is "
                                 f"{'looping' if self.loop else 'being calibrated'}, left as it is")
            return
        self.cue = (face, label, now + CUE_TIMEOUT, channel)
        self._event("audio", f"{label or f'mic {channel}'} is speaking: framing them")
        if preset and not slow:
            self.select_id(None, "audio cue")
            self.set_tracking(False, "audio cue: moving to the preset")  # (first: off drops a pending start)
            self.halt()
            self.move = Move(f"preset {preset} for {label or f'mic {channel}'}", None, now, now + 20.0, then_track=True)
            self._spawn(self.link.recall_preset(preset - 1), f"preset {preset} recall")
            self.cue = (face, label, now + CUE_TIMEOUT + 20.0, channel)  # plus the move
        elif not self.tracking:
            self.set_tracking(True, "audio cue", start_at_initial=False)

    def drop_cue(self) -> None:
        """Forget a microphone cue (Audio follow switched off, a person clicked), with its start of tracking at
        the preset."""
        if self.cue and self.move:  # (with a cue waiting, the move under way is the cue's own)
            self.move.then_track = False
        self.cue = None

    def _answer_cue(self, slot: AppSettings, now: float) -> bool:
        """Find the cued person; True when the cue decided the target (or still waits for a move)."""
        face, label, deadline, channel = self.cue
        if now > deadline:
            self.cue = None
            self._event("audio", f"{label or f'mic {channel}'}: nobody to frame", level="warning")
            return False
        if self.move is not None or not self.tracking:
            return True  # still going to the preset
        candidates = [p for p in self.people if not self.zones.get(p.id)]
        if face:
            candidates = [p for p in candidates if (p.track.get("face") or {}).get("id") == face]
        if not candidates:
            return True
        pose = self.link.pose_now()
        aim = (pose.pan if pose else 0.0, pose.tilt if pose else 0.0)
        pick = min(candidates, key=lambda p: (p.pan - aim[0]) ** 2 + (p.tilt - aim[1]) ** 2)
        self.cue = None
        if not self._is_target(pick.id):
            self.select_id(pick.id, f"audio: {label or f'mic {channel}'}")
        self.framing_mic = channel
        return True

    def _registered_pick(self, slot: AppSettings) -> tuple[int, str] | None:
        """The present person with the highest-priority registered face (track id, face id)."""
        order = [ref.id for ref in self.cfg.faces if ref.enabled]
        found = [(order.index(face), p.id, face) for p in self.people
                 if (face := (p.track.get("face") or {}).get("id")) in order and rules.selectable(slot, p)]
        return (min(found)[1], min(found)[2]) if found else None

    def _is_target(self, track_id: int) -> bool:
        """Is this track the target? (Not by the number alone after a vision worker restart.)"""
        return track_id == self.target_id and not self.stale_id

    def _follow(self, msg: dict, pose: Pose, captured: float, now: float) -> None:
        track = next((t for t in msg["tracks"] if self._is_target(t["id"])), None)
        face = (track.get("face") or {}).get("id") if track else None
        if self.target_face and face and face != self.target_face:
            track = None  # identity lock: the target's track shows someone else now (the tracker swapped IDs)
        if track is None:
            track = self._reacquire(msg, pose, captured)
        if track is None or track["missed"]:
            return
        person = next((p for p in self.people if p.id == track["id"]), None)
        if person is None:
            return
        slot = self.slot
        halting = rules.halting_area_of(slot, person)
        if halting is not None:
            self._release(now, f"person {person.id} entered no-tracking area {halting + 1}: tracking stopped")
            return
        self._check_fixed(person, slot)
        self.head.update(captured, person.pan, person.tilt)
        face = (track.get("face") or {}).get("id")
        if face and self.target_face is None:
            self.target_face = face
            self._event("target", f"target recognised: {self.face_names.get(face, face)}")
        shot = self.shot = self.framer.shot(slot, person, self.people, self.zones, msg, pose, self.lens, captured)
        self.controller.observe(Observation(captured, shot.x, shot.y, track["box"][3] - track["box"][1],
                                            msg["width"], msg["height"], anchor=shot.anchor, offset=shot.offset,
                                            want_hfov=shot.want_hfov, target_height=shot.target_height,
                                            zoom_step=shot.zoom_step,
                                            cut_bottom=cut_at_bottom(track["box"], msg["height"])), pose)
        self.last_seen, self.last_seen_captured = now, captured
        if self.lost_since is not None:
            self._event("target", f"target found again: person {self.target_id}")
            self.lost_since, self.went_home = None, False

    def _check_fixed(self, person: rules.Placed, slot: AppSettings) -> None:
        """Fixed viewing angle areas: hold the area's shot while the target is inside."""
        if self.fixed is not None:
            if slot.fixed_areas[self.fixed].contains(person.pan, person.tilt, FIXED_EXIT_MARGIN):
                return
            self._event("target", f"target left fixed shot area {self.fixed + 1}: tracking")
            self.fixed = None
            self.controller.hold()
            return
        if self.paused or self._manual_active:
            return  # the operator has the camera: the area takes the shot once tracking is back
        i = rules.fixed_area_of(slot, person)
        if i is not None:
            self.fixed = i
            self._event("target", f"target in fixed shot area {i + 1}: fixed shot")
            if self.tracking:
                self.go_to(rules.view_for_area(slot.fixed_areas[i], self.lens), f"fixed shot area {i + 1}")

    def _reacquire(self, msg: dict, pose: Pose, captured: float) -> dict | None:
        """The target's ID vanished (missed detections, hidden, walked out of the picture):
        adopt a track that appeared since then, near where the person was last seen.

        The search circle starts at 3 degrees and grows with the time missing (people keep
        walking). With two similar candidates nobody is picked: following the wrong person
        is worse than holding the shot. People in halting or exclusion areas are never
        adopted. A target with a recognised registered face is found again by that face
        anywhere in the picture, and nobody recognised as someone else is adopted.
        """
        if self.target_face:  # identity lock: the same registered face, anywhere in the picture
            same = next((p for p in self.people if (p.track.get("face") or {}).get("id") == self.target_face
                         and not self.zones.get(p.id)), None)
            if same:
                self.counts["refinds"] += 1
                self._event("target", f"target re-found by face as person {same.id} (was {self.target_id})")
                self.target_id, self.stale_id = same.id, False
                return same.track
        kalman = self.head
        since = time.monotonic() - self.last_seen
        if not kalman.ready or since > self.cfg.refind_window:
            return None
        # last known direction, extrapolated at most half a second (people stop and turn)
        pred_pan, pred_tilt, _, _ = kalman.predict(min(captured, self.last_seen_captured + 0.5))
        radius = min(3.0 + 6.0 * since, 0.5 * self.lens.hfov(pose.zoom) + 3.0)
        candidates = []
        for p in self.people:  # only tracks new since the loss, and nobody known to be someone else
            other_face = (p.track.get("face") or {}).get("id")
            if p.track["age"] > since + 1.0 or self.zones.get(p.id) or (self.target_face and other_face
                                                                        and other_face != self.target_face):
                continue
            d = ((p.pan - pred_pan) ** 2 + (p.tilt - pred_tilt) ** 2) ** 0.5
            if d < radius:
                candidates.append((d, p.track))
        if not candidates:
            return None
        candidates.sort(key=lambda c: c[0])
        if len(candidates) > 1 and candidates[1][0] < candidates[0][0] * 1.5 + 1.0:
            return None  # ambiguous
        best = candidates[0][1]
        self.counts["refinds"] += 1
        self._event("target", f"target re-found as person {best['id']} (was {self.target_id})")
        self.target_id, self.stale_id = best["id"], False
        return best

    # --- control -------------------------------------------------------------------------

    def tick(self, now: float) -> None:
        """Called ~50 times a second by the app."""
        goal = 1.0 if self.on_air else 0.0
        if self.air != goal:
            step = 0.02 / AIR_BLEND_S
            self.air = min(goal, self.air + step) if goal > self.air else max(goal, self.air - step)
            self._apply_air()
        if self.calibrating:  # the calibration drives the camera itself
            return
        if self._manual_active:  # the joystick's speeds while held, a stop once the hold runs out
            self._send_manual(now, *(self._manual_want if now < self.manual_until else (0, 0, 0)))
            if now < self.manual_until or not self.shaper.idle:
                return  # held, or still slowing down
            # manual control just ended: never leave the camera moving
            self._manual_active, self._stop_ramp = False, None
            self._send(0, 0, 0)
            self.controller.hold()
            self.quiet_until = now + QUIET_AFTER_MOVE
        if self.loop:
            self._loop_tick(now)
            return
        pose = self.link.pose_now()
        self._check_move(now, pose)
        self._check_manual(now)
        if not self.tracking or self.paused:
            return
        if self.no_video or pose is None:
            self._send(0, 0, 0)
            self.controller.hold()  # stopped: start again from standstill, not at the old speed
            return
        if self.target_id is not None and self.lost_since is None and now - self.last_seen > self.cfg.lost_after:
            self.lost_since, self.fixed = now, None
            self.counts["targets_lost"] += 1
            self._event("target", f"target lost: person {self.target_id}", level="warning")
        if self.lost_since is not None:
            self._while_lost(now)
        if self.target_id is None or self.lost_since is not None or self.fixed is not None:
            self._send(0, 0, 0)  # no-op during our own absolute moves (nothing new to send)
            return
        cmd = self.controller.command(now, self._pose_for_control(now, pose))
        self.debug = cmd.debug
        if self.move and (cmd.pan or cmd.tilt or cmd.zoom):
            self.move = None  # following the target takes over from the absolute move
            self.quiet_until = now + QUIET_AFTER_MOVE
        if not self.move:
            self._send(cmd.pan, cmd.tilt, cmd.zoom)

    def _pose_for_control(self, now: float, pose: Pose) -> Pose:
        """Where the camera points at `now`: its newest position moved on with its speed over the last
        POSE_SPEED_WINDOW s. A polled position (no FreeD) is 20-150 ms old when the command is worked out,
        which at a tight shot of a walking person is several percent of the picture."""
        ahead = min(now - pose.t, POSE_AHEAD_MAX)
        old = self.link.pose_at(pose.t - POSE_SPEED_WINDOW) if ahead > 0 else None
        if old is None or pose.t - old.t <= 0:
            return Pose(now, pose.pan, pose.tilt, pose.zoom)
        k = ahead / (pose.t - old.t)
        return Pose(now, pose.pan + (pose.pan - old.pan) * k, pose.tilt + (pose.tilt - old.tilt) * k, pose.zoom)

    def _while_lost(self, now: float) -> None:
        slot = self.slot
        if (slot.lost_action == "return" and slot.initial.set and not self.went_home
                and now - self.lost_since >= slot.return_after and not self._holding_back()):
            self.went_home = True
            self.go_to(slot.initial, "home position")
        if self.target_id is not None and slot.auto_select.enabled and now - self.last_seen > self.cfg.refind_window:
            self._event("target", f"stopped looking for person {self.target_id}: auto select picks the next")
            self.target_id = None
            self._forget_person()

    def _release(self, now: float, message: str) -> None:
        """Let go of the target (it entered a tracking halting area); the lost behaviour applies."""
        self._event("target", message)
        self.target_id, self.fixed = None, None
        self._forget_person()
        self.lost_since, self.went_home = now, False

    def _check_move(self, now: float, pose: Pose | None) -> None:
        m = self.move
        if m is None or pose is None:
            return
        if m.target is not None:
            arrived = (abs(pose.pan - m.target.pan) < 0.3 and abs(pose.tilt - m.target.tilt) < 0.3
                       and abs(pose.zoom - m.target.zoom) < 0.01 * self.lens.zoom_max)
        else:
            arrived = now - m.started > 0.5 and not self._camera_moving(now)
        if not arrived and now < m.deadline:
            return
        if not arrived:
            self._event("camera", f"{m.reason}: the camera didn't get there in time", level="warning")
        self.move = None
        self.quiet_until = now + QUIET_AFTER_MOVE
        if arrived and m.on_arrival:
            m.on_arrival(pose)
        if m.then_track:
            self.set_tracking(True, f"{m.reason} reached (preset action: start tracking)", start_at_initial=False)

    def _check_manual(self, now: float) -> None:
        """Notice someone else moving the camera (vMix, a joystick, BirdUI): a manual operation."""
        if (self.move or self._manual_active or self.link.commanding or now < self.quiet_until
                or now - self.link.last_motion < QUIET_AFTER_MOVE):
            return
        moved = self._camera_moving(now)
        if moved:
            self.still_since = None
            self.manual_at = now  # moved by hand (with tracking on or off): audio-follow leaves it alone a while
            if self.tracking and not self.paused:
                self._manual_operation(f"camera moved by another controller ({moved})")
        elif self.paused:
            if self.still_since is None:
                self.still_since = now
            elif now - self.still_since >= STILL_BEFORE_RESUME:
                self.paused = False
                self.controller.hold()
                self._event("tracking", "manual operation over: tracking again")

    def _camera_moving(self, now: float, window: float = 0.25) -> str:
        """How the camera moved in the last `window` seconds ("" = it didn't)."""
        a, b = self.link.pose_at(now - window), self.link.pose_now()
        if a is None or b is None:
            return ""
        moves = []
        if abs(b.pan - a.pan) > 0.15:
            moves.append(f"pan {b.pan - a.pan:+.1f}°")
        if abs(b.tilt - a.tilt) > 0.15:
            moves.append(f"tilt {b.tilt - a.tilt:+.1f}°")
        if abs(b.zoom - a.zoom) > 0.004 * self.lens.zoom_max:
            moves.append(f"zoom {b.zoom - a.zoom:+.0f}")
        return ", ".join(moves)

    def _send(self, pan: int, tilt: int, zoom: int) -> None:
        self.last_command = (pan, tilt, zoom)
        self.link.request(pan, tilt, zoom)

    def video_stopped(self) -> None:
        """Watchdog: no detections are arriving."""
        if not self.no_video:
            self.counts["watchdog_stops"] += 1
            self.no_video = True
            if not self.loop:  # (a loop follows the camera's own position, not the picture)
                self.halt()  # (the watchdog stops the camera too, at once)
            self.controller.hold()  # the camera is stopped: motion starts again from standstill
            self._event("video", "no detections arriving: camera stopped", level="error")

    def video_resumed(self) -> None:
        if self.no_video:
            self.no_video = False
            self._event("video", "detections arriving again")

    def worker_restarted(self) -> None:
        """A new vision worker started: its track ids start at 1 again, so the old ids (the target's,
        and everything kept per person) mean nobody in particular now. The target is found again like
        a lost one: by its registered face anywhere, or as a new track where it was last seen. The
        camera itself is left as it is."""
        if self.target_id is not None:
            self.stale_id = True
        self.latest, self.people, self.zones = None, [], {}
        self.selector.reset()
        self.framer.reset()
        self.shot = None

    def reset_counts(self) -> None:
        self.counts = dict.fromkeys(self.counts, 0)

    def _event(self, kind: str, message: str, level: str = "info") -> None:
        if self.log:
            self.log.event(kind, message, level=level, source=self.cfg.id)

    # --- status ----------------------------------------------------------------------------

    def areas_in_view(self, pose: Pose | None) -> list[dict]:
        """The active slot's areas, projected into the current picture (for drawing)."""
        if pose is None:
            return []
        slot, out = self.slot, []

        def add(kind: str, index: int, area: Area) -> None:
            rect = area_to_view(area, pose, self.lens)
            if rect:
                out.append({"kind": kind, "index": index, "rect": [round(v, 4) for v in rect]})

        r = slot.shooting_range
        if r.enabled:
            add("range", 0, Area(enabled=True, left=r.left, right=r.right, top=r.top, bottom=r.bottom))
        if slot.initial.set:
            add("initial", 0, view_area(slot.initial, self.lens))
        if slot.priority_area.enabled:
            add("priority", 0, slot.priority_area)
        if slot.auto_select.enabled and slot.auto_select.area.enabled:
            add("auto_select", 0, slot.auto_select.area)
        for kind, areas in (("fixed", slot.fixed_areas), ("exclusion", slot.exclusion_areas),
                            ("halting", slot.halting_areas)):
            for i, a in enumerate(areas):
                if a.enabled:
                    add(kind, i, a)
        return out

    def companion_status(self) -> dict:
        """What the Companion module needs about this camera: its address (a Companion connection finds its
        camera by it) and what its buttons show. Small, as the module asks every second."""
        pose = self.link.pose_now()
        return {
            "id": self.cfg.id, "name": self.cfg.name, "host": self.cfg.host, "visca_port": self.cfg.visca_port,
            "camera_ok": self.link.visca_ok, "tracking": self.tracking, "state": self.state, "target": self.target_id,
            "slot": self.cfg.active_slot, "slot_names": [s.name for s in self.cfg.slots],
            "on_air": self.on_air, "on_air_manual": self.on_air_manual, "audio_follow": self.audio_follow,
            "loop": self.loop is not None, "loop_ready": len(self.cfg.loop.points()) >= 2,
            "pose": None if pose is None else {"pan": round(pose.pan, 2), "tilt": round(pose.tilt, 2),
                                               "zoom": round(pose.zoom)},
        }

    def status(self) -> dict:
        pose = self.link.pose_now()
        msg = self.latest or {}
        slot = self.slot
        return {
            "id": self.cfg.id, "name": self.cfg.name, "state": self.state, "tracking": self.tracking,
            "target": self.target_id, "engine": self.engine,
            "frame": {"width": msg.get("width", 0), "height": msg.get("height", 0)},
            "tracks": msg.get("tracks", []),
            "pose": None if pose is None else {"pan": round(pose.pan, 2), "tilt": round(pose.tilt, 2),
                                               "zoom": round(pose.zoom), "hfov": round(self.lens.hfov(pose.zoom), 2)},
            "command": self.last_command, "debug": self.debug,
            "camera_ok": self.link.visca_ok, "freed_age": round(min(self.link.freed_age, 999), 2),
            "source": self.source_stats, "framing": dataclasses.asdict(slot.composition),
            "halting_area": slot.halting_area, "counts": self.counts,
            "slot": self.cfg.active_slot, "slot_names": [s.name for s in self.cfg.slots],
            "settings_rev": self.settings_rev, "paused": self.paused,
            "moving": self.move.reason if self.move else "", "fixed": self.fixed, "zones": self.zones,
            "auto_select_wait": {pid: round(wait, 1) for pid, wait in self.selector.progress(slot, time.monotonic()).items()},
            "areas": self.areas_in_view(pose), "problems": slot.problems(self.lens),
            "group": self.shot.group if self.shot and self.target_id is not None else [],
            "facing": self.shot.facing if self.shot and self.target_id is not None else "",
            "posture": self.shot.posture if self.shot and self.target_id is not None else "",
            "target_face": self.target_face,
            "faces": [ref.model_dump() for ref in self.cfg.faces],
            "on_air": self.on_air, "on_air_tally": self.on_air_tally, "on_air_manual": self.on_air_manual,
            "air": round(self.air, 2), "audio_follow": self.audio_follow,
            "cue": {"label": self.cue[1], "channel": self.cue[3]} if self.cue else None,
            "loop": self.loop_status(time.monotonic()),
            "calibration": self.calibration,
        }
