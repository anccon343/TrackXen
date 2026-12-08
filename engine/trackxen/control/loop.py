"""Loop through two to four shots (A, B, C, D): the camera glides from shot to shot along an eased path,
back and forth (A B C D C B A ...) or round (A B C D A ...).

A camera preset recall or a VISCA absolute move runs at the camera's own speed, with its own start and stop:
neither can be eased. So TrackXen drives the camera itself, like a keyframe animation:

- The path: pan, tilt and the field of view go from one shot to the other in `duration` seconds, eased with a
  cubic Bézier curve (as in an editing program's keyframes): linear, ease in (a slow start), ease out (a slow
  stop) or ease in-out (both). `ease` is how strong the easing is (the curve's influence, 0.1..0.8). The zoom
  follows the field of view on a log scale, so a zoom looks even from wide to tight.
- The follower: every control tick, the speed the path has at that moment, plus a correction for where the
  camera really is (its newest position moved on to now), sent as the nearest VISCA speed step. A step
  changes only once the wanted speed is well past the middle between two steps, so a speed between them
  doesn't flicker.
- The zoom has no measured speed table: its speed per step is guessed and then learned from the camera's own
  zoom positions while a step is held.
- Pan and tilt follow the same clock, so a diagonal move stays straight, and the legs keep the same path
  every time round (they start from the stored shots, not from wherever the last leg ended).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from trackxen.control.camera import Pose
from trackxen.control.controller import SpeedTable
from trackxen.control.lens import Lens

EASINGS = ("linear", "ease_in", "ease_out", "ease_in_out")
ROUTES = ("back_and_forth", "round")
MODES = ("loop", "forward", "back")  # until stopped; once through the shots A -> D; once D -> A
GAIN = 1.8  # deg/s of correction per degree the camera is off the path (and the same for the zoom, relative)
ZOOM_STEPS = 8  # VISCA zoom speeds 0..7, sent as steps 1..8
ZOOM_FULL_RANGE_S = 3.0  # first guess: the top zoom speed covers the whole range in this long
SPEED_MARGIN = 0.85  # a path may ask for at most this share of the camera's top speed
ARRIVED_DEG = 0.2  # a leg is done when the camera is this close (degrees)...
ARRIVED_ZOOM = 0.006  # ...and the zoom this close (share of the zoom range)
SETTLE_MAX = 1.5  # s after a leg's end to get there before going on anyway
OFF_PATH_DEG = 3.0  # the camera is this far off the path (degrees, plus the path's speed x OFF_PATH_LAG)...
OFF_PATH_LAG = 0.5
OFF_PATH_S = 1.2  # ...for this long: it isn't following (another controller, VISCA lost): the loop stops
LEAD_MIN = 2.0  # s: the shortest move from where the camera is to the loop's first shot
# Slower than the camera's slowest speed step, it can only go and stop in turns. Once going at the slowest step it
# goes on until this far (degrees) ahead of the path: fewer, longer stretches instead of a flutter of short ones.
CREEP_AHEAD = 0.3


@dataclass(frozen=True)
class Shot:
    pan: float
    tilt: float
    zoom: float


def _bezier(x1: float, y1: float, x2: float, y2: float, u: float) -> float:
    """y at x = u on the cubic Bézier (0,0) (x1,y1) (x2,y2) (1,1): x is monotonic, so bisection finds t."""
    lo, hi = 0.0, 1.0
    for _ in range(40):
        t = (lo + hi) / 2
        x = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3
        if x < u:
            lo = t
        else:
            hi = t
    t = (lo + hi) / 2
    return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3


def ease(kind: str, amount: float, u: float) -> float:
    """The share of the way done at the share of the time `u` (both 0..1)."""
    u = min(1.0, max(0.0, u))
    if kind == "linear" or u in (0.0, 1.0):
        return u
    i = min(0.8, max(0.1, amount))
    if kind == "ease_in":
        return _bezier(i, 0.0, 1.0, 1.0, u)
    if kind == "ease_out":
        return _bezier(0.0, 0.0, 1.0 - i, 1.0, u)
    if kind == "ease_in_out":
        return _bezier(i, 0.0, 1.0 - i, 1.0, u)
    raise ValueError(f"unknown easing {kind}")


def ease_rate(kind: str, amount: float, u: float, h: float = 1e-3) -> float:
    """d(ease)/du: the path's speed as a multiple of the average speed."""
    a, b = max(0.0, u - h), min(1.0, u + h)
    return (ease(kind, amount, b) - ease(kind, amount, a)) / (b - a)


def peak_rate(kind: str, amount: float) -> float:
    """The fastest moment of the curve, as a multiple of the average speed (1 for linear)."""
    return max(ease_rate(kind, amount, k / 200) for k in range(201))


class Glide:
    """One eased move from shot `a` to shot `b` in `duration` s, as a path in time."""

    def __init__(self, a: Shot, b: Shot, duration: float, kind: str, amount: float, lens: Lens, zoom: bool = True):
        self.a, self.b, self.duration = a, b, max(0.05, duration)
        self.kind, self.amount, self.lens, self.zoom = kind, amount, lens, zoom
        self._log_a = math.log(lens.hfov(a.zoom))
        self._log_b = math.log(lens.hfov(b.zoom))

    def _zoom_at(self, s: float) -> float:
        return self.lens.zoom_for_hfov(math.exp(self._log_a + (self._log_b - self._log_a) * s))

    def at(self, t: float) -> tuple[Shot, Shot]:
        """Where the path is at `t` s from its start, and its speed there (deg/s, raw zoom units/s)."""
        u = min(1.0, max(0.0, t / self.duration))
        s = ease(self.kind, self.amount, u)
        rate = ease_rate(self.kind, self.amount, u) / self.duration if 0.0 <= t <= self.duration else 0.0
        a, b = self.a, self.b
        zoom = self._zoom_at(s) if self.zoom else b.zoom
        dz = 0.0
        if self.zoom and rate:
            h = 1e-3
            dz = (self._zoom_at(min(1.0, s + h)) - self._zoom_at(max(0.0, s - h))) / (min(1.0, s + h) - max(0.0, s - h))
        return (Shot(a.pan + (b.pan - a.pan) * s, a.tilt + (b.tilt - a.tilt) * s, zoom),
                Shot((b.pan - a.pan) * rate, (b.tilt - a.tilt) * rate, dz * rate))


def zoom_span(lens: Lens, a: Shot, b: Shot) -> float:
    """The fastest raw zoom change per share of the way (the log field of view changes evenly)."""
    glide = Glide(a, b, 1.0, "linear", 0.5, lens)
    zs = [glide._zoom_at(k / 50) for k in range(51)]
    return max(abs(q - p) * 50 for p, q in zip(zs, zs[1:]))


def fastest(a: Shot, b: Shot, kind: str, amount: float, speeds: SpeedTable, lens: Lens, zoom: bool = True,
            zoom_rate_max: float | None = None) -> float:
    """The shortest duration (s) of the move a -> b this camera can follow at SPEED_MARGIN of its top speeds."""
    peak = peak_rate(kind, amount)
    need = [abs(b.pan - a.pan) / (speeds.pan[-1] * SPEED_MARGIN), abs(b.tilt - a.tilt) / (speeds.tilt[-1] * SPEED_MARGIN)]
    if zoom:
        top = zoom_rate_max or lens.zoom_max / ZOOM_FULL_RANGE_S
        need.append(zoom_span(lens, a, b) / (top * SPEED_MARGIN))
    return round(max(need) * peak, 1)


def slowest_smooth(a: Shot, b: Shot, speeds: SpeedTable) -> float | None:
    """The longest duration (s) at which the move's average pan or tilt speed is still above the camera's slowest
    speed step (slower, and the camera can only creep in small steps). None: it doesn't pan or tilt."""
    longest = [abs(b.pan - a.pan) / speeds.pan[0], abs(b.tilt - a.tilt) / speeds.tilt[0]]
    return round(max(longest), 1) if max(longest) > 0 else None


def _pick_step(table: list[float], wanted: float, current: int, stop_below: float) -> int:
    """The signed speed step for `wanted` (units/s), keeping `current` until a neighbour is clearly better."""
    speed, first = abs(wanted), SpeedTable.slowest(table) - 1
    if speed < stop_below:
        return 0
    best = min(range(first, len(table)), key=lambda i: abs(math.log(table[i] / speed)))
    step = (best + 1) * (1 if wanted > 0 else -1)
    if current and step != current and current * step > 0:
        now = table[abs(current) - 1]
        gap = abs(math.log(table[best] / now))
        if gap and abs(math.log(speed / now)) < 0.75 * gap:
            return current  # not clearly past the middle between the two steps: no flicker
    return step


@dataclass
class Follower:
    """Keeps the camera on a path: speed steps from the path's speed and the camera's distance from it."""

    speeds: SpeedTable
    zoom_max: float
    zoom_rates: list[float] = field(default_factory=list)  # raw zoom units/s for zoom steps 1..8 (learned)
    steps: tuple[int, int, int] = (0, 0, 0)
    _zoom_since: float = 0.0  # when the current zoom step was sent
    _zoom_from: tuple[float, float] | None = None  # (time, zoom) when it was sent

    def __post_init__(self) -> None:
        if not self.zoom_rates:
            top = self.zoom_max / ZOOM_FULL_RANGE_S
            self.zoom_rates = [top * (k + 1) / ZOOM_STEPS for k in range(ZOOM_STEPS)]

    def reset(self) -> None:
        self.steps, self._zoom_from = (0, 0, 0), None

    def command(self, now: float, pose: Pose, where: Shot, speed: Shot, zoom: bool = True) -> tuple[int, int, int]:
        """The speed steps that bring the camera (at `pose`) along the path (at `where`, moving at `speed`)."""
        pan_v = speed.pan + GAIN * (where.pan - pose.pan)
        tilt_v = speed.tilt + GAIN * (where.tilt - pose.tilt)
        # a still path and the camera next to it: hold still instead of creeping with the slowest step
        if speed.pan == 0 and abs(where.pan - pose.pan) < ARRIVED_DEG / 2:
            pan_v = 0.0
        if speed.tilt == 0 and abs(where.tilt - pose.tilt) < ARRIVED_DEG / 2:
            tilt_v = 0.0
        pan = self._axis(self.speeds.pan, pan_v, self.steps[0], where.pan - pose.pan, speed.pan, ARRIVED_DEG)
        tilt = self._axis(self.speeds.tilt, tilt_v, self.steps[1], where.tilt - pose.tilt, speed.tilt, ARRIVED_DEG)
        z = 0
        if zoom:
            self._learn(now, pose.zoom)
            zoom_v = speed.zoom + GAIN * (where.zoom - pose.zoom)
            if speed.zoom == 0 and abs(where.zoom - pose.zoom) < ARRIVED_ZOOM * self.zoom_max / 2:
                zoom_v = 0.0
            z = self._axis(self.zoom_rates, zoom_v, self.steps[2], where.zoom - pose.zoom, speed.zoom,
                           ARRIVED_ZOOM * self.zoom_max)
            if z != self.steps[2]:
                self._zoom_since, self._zoom_from = now, (now, pose.zoom)
        self.steps = (pan, tilt, z)
        return self.steps

    @staticmethod
    def _axis(table: list[float], wanted: float, current: int, behind: float, path_speed: float, near: float) -> int:
        """One axis's step. Below the slowest step, keep creeping at it until CREEP_AHEAD past a moving path (in
        the axis's units: degrees, or `near` x CREEP_AHEAD / ARRIVED_DEG for the zoom); at the end of the path,
        creep at it while further than `near` x 0.6 away (a correction too small for the slowest step)."""
        slowest = SpeedTable.slowest(table)  # (a dead step 1 would creep nowhere)
        step = _pick_step(table, wanted, current, table[slowest - 1] * 0.5)
        if step:
            return step
        ahead_limit = CREEP_AHEAD * near / ARRIVED_DEG
        if abs(current) == slowest and path_speed * current > 0 and behind * (1 if current > 0 else -1) > -ahead_limit:
            return current
        if path_speed == 0 and abs(behind) > near * 0.6:
            return slowest if behind > 0 else -slowest
        return 0

    def _learn(self, now: float, zoom: float) -> None:
        """While one zoom step has run for a while, its real speed replaces the guess (a little at a time)."""
        step = self.steps[2]
        if not step or self._zoom_from is None or now - self._zoom_since < 0.5:
            return
        t0, z0 = self._zoom_from
        if now - t0 < 0.4:
            return
        rate = (zoom - z0) / (now - t0) * (1 if step > 0 else -1)
        if rate > 0 and zoom not in (0.0, self.zoom_max):  # (at an end the lens stands still)
            k = abs(step) - 1
            self.zoom_rates[k] += 0.3 * (rate - self.zoom_rates[k])
            for j in range(k + 1, ZOOM_STEPS):  # faster steps stay faster
                self.zoom_rates[j] = max(self.zoom_rates[j], self.zoom_rates[j - 1] * 1.05)
            for j in range(k - 1, -1, -1):
                self.zoom_rates[j] = min(self.zoom_rates[j], self.zoom_rates[j + 1] / 1.05)
        self._zoom_from = (now, zoom)


@dataclass
class LoopPlan:
    points: tuple[tuple[str, Shot], ...]  # (name, shot) in order: ("a", ...), ("b", ...), ... at least two
    duration: float  # s per move (already at least the fastest the camera can do)
    kind: str = "ease_in_out"
    amount: float = 0.5
    hold: float = 2.0  # s at each shot
    zoom: bool = True
    mode: str = "loop"  # "loop": through the shots until stopped; "forward" / "back": once through, then done
    route: str = "back_and_forth"  # "loop" with 3-4 shots: A B C D C B A ... or round: A B C D A ...

    @property
    def names(self) -> tuple[str, ...]:
        return tuple(n for n, _ in self.points)

    def order(self) -> list[int]:
        """The shots in the order they are visited (indexes into points). Mode "loop" repeats it from the start
        (with two shots: A B A B ...)."""
        idx = list(range(len(self.points)))
        if self.mode == "back":
            return idx[::-1]
        if self.mode == "forward" or self.route == "round" or len(idx) == 2:
            return idx
        return idx + idx[-2:0:-1]  # back and forth: 0 1 2 3 2 1 (then 0 again)

    def legs(self) -> list[tuple[Shot, Shot]]:
        """Every move the plan makes (once round for a loop, which then starts again from the first shot)."""
        order = self.order()
        pairs = list(zip(order, order[1:]))
        if self.mode == "loop":
            pairs.append((order[-1], order[0]))
        return [(self.points[i][1], self.points[j][1]) for i, j in dict.fromkeys(pairs)]


class LoopRunner:
    """Runs a LoopPlan: first to the starting shot (if the camera isn't there), then the moves and the
    pauses at the shots. step() gives the speed steps each tick; `ended` says why it stopped by itself."""

    def __init__(self, plan: LoopPlan, lens: Lens, follower: Follower, pose: Pose, now: float):
        self.plan, self.lens, self.follower = plan, lens, follower
        self.ended = ""  # why it stopped ("" while running; "done" after a single run through the shots)
        self.legs = 0  # moves finished
        self.pos = 0  # where in plan.order() the camera is (or is headed, during the lead-in)
        first = self._shot(0)
        here = Shot(pose.pan, pose.tilt, pose.zoom if plan.zoom else first.zoom)
        self.off_since: float | None = None
        follower.reset()
        if self._close(here, first, pose.zoom):
            self._start_leg(first, self._shot(1), plan.duration, now, lead=False)
        else:
            self._start_leg(here, first, self._lead_time(here, first), now, lead=True)

    # --- the plan --------------------------------------------------------------------------------------

    def _index(self, pos: int) -> int:
        order = self.plan.order()
        return order[pos % len(order)]

    def _shot(self, pos: int) -> Shot:
        return self.plan.points[self._index(pos)][1]

    def _name(self, pos: int) -> str:
        return self.plan.points[self._index(pos)][0]

    @property
    def at_name(self) -> str:
        return self._name(self.pos)

    @property
    def to_name(self) -> str:
        return self._name(self.pos + 1)

    def replan(self, plan: LoopPlan) -> bool:
        """New settings for the next move; False when the shots themselves changed (a shot added or cleared):
        the runner can't carry on then."""
        if plan.names != self.plan.names or plan.mode != self.plan.mode or plan.route != self.plan.route:
            return False
        self.plan = plan
        return True

    def _lead_time(self, here: Shot, first: Shot) -> float:
        """To the first shot in about the same time a move of that size takes in the loop (at least LEAD_MIN s)."""
        p = self.plan
        a, b = self._shot(0), self._shot(1)
        spans = [(abs(first.pan - here.pan), abs(b.pan - a.pan), 1.0),
                 (abs(first.tilt - here.tilt), abs(b.tilt - a.tilt), 1.0)]
        share = max(d / max(span, floor) for d, span, floor in spans)
        lead = min(p.duration, p.duration * share)
        quick = fastest(here, first, "ease_in_out", 0.5, self.follower.speeds, self.lens, p.zoom, max(self.follower.zoom_rates))
        return max(LEAD_MIN, lead, quick * 1.2)

    def _start_leg(self, a: Shot, b: Shot, duration: float, now: float, lead: bool) -> None:
        kind, amount = ("ease_in_out", 0.5) if lead else (self.plan.kind, self.plan.amount)
        self.glide = Glide(a, b, duration, kind, amount, self.lens, self.plan.zoom)
        self.phase, self.lead = "move", lead
        self.started = now
        self.hold_until = 0.0

    def _close(self, here: Shot, there: Shot, zoom: float) -> bool:
        return (abs(here.pan - there.pan) < ARRIVED_DEG and abs(here.tilt - there.tilt) < ARRIVED_DEG
                and (not self.plan.zoom or abs(zoom - there.zoom) < ARRIVED_ZOOM * self.lens.zoom_max))

    def _next(self, now: float) -> None:
        """A move has arrived: pause there, then the next move (or done)."""
        if self.lead:
            self.lead = False  # (at the starting shot now: the loop proper begins after the pause)
        else:
            self.legs += 1
            self.pos += 1
            if self.plan.mode != "loop" and self.pos >= len(self.plan.order()) - 1:
                self.phase, self.ended = "done", "done"
                return
            self.pos %= len(self.plan.order())
        self.phase, self.hold_until = "hold", now + self.plan.hold

    # --- every tick ---------------------------------------------------------------------------------

    def step(self, now: float, pose: Pose) -> tuple[int, int, int]:
        p = self.plan
        if self.phase == "done":
            return 0, 0, 0
        if self.phase == "hold":
            if now < self.hold_until:
                self.follower.reset()
                return 0, 0, 0
            self._start_leg(self._shot(self.pos), self._shot(self.pos + 1), p.duration, now, lead=False)
        t = now - self.started
        where, speed = self.glide.at(t)
        if self.phase == "move" and t >= self.glide.duration:
            self.phase = "settle"
        if self.phase == "settle":
            if self._close(Shot(pose.pan, pose.tilt, pose.zoom), self.glide.b, pose.zoom) or t >= self.glide.duration + SETTLE_MAX:
                self.follower.reset()
                self._next(now)
                return 0, 0, 0
        steps = self.follower.command(now, pose, where, speed, p.zoom)
        # following? (a camera that doesn't is stopped rather than left to drive on its own)
        off = max(abs(where.pan - pose.pan) - OFF_PATH_LAG * abs(speed.pan),
                  abs(where.tilt - pose.tilt) - OFF_PATH_LAG * abs(speed.tilt))
        if off > OFF_PATH_DEG:
            if self.off_since is None:
                self.off_since = now
            elif now - self.off_since > OFF_PATH_S:
                self.phase, self.ended = "done", "the camera isn't following the path"
                return 0, 0, 0
        else:
            self.off_since = None
        return steps

    def status(self, now: float) -> dict:
        moving = self.phase in ("move", "settle")
        return {
            "phase": "lead" if moving and self.lead else self.phase,
            "from": "here" if self.lead else self.at_name, "to": self.at_name if self.lead else self.to_name,
            "points": list(self.plan.names), "route": self.plan.route, "step": self.pos,  # (in the plan's order)
            "progress": round(min(1.0, max(0.0, (now - self.started) / self.glide.duration)), 3) if moving else 0.0,
            "length": round(self.glide.duration, 2),
            "hold_left": round(max(0.0, self.hold_until - now), 1) if self.phase == "hold" else 0.0,
            "legs": self.legs, "mode": self.plan.mode,
        }
