"""Measure one camera's own speed steps and video delay (Settings -> Cameras: Calibrate speeds, Measure video delay).

Two cameras of the same type can differ a lot: one BirdDog P400 turned 0.39x as fast as another at every speed
step (measured), so the speed tables in core/camera_models.py are only a start. Both measurements move the camera
through part of its range and put it back where it was (position and zoom) at the end. STOP ALL cancels them: the
camera is then only stopped, not moved back.

The position comes from VISCA inquiries, one at a time, each dated halfway between asking and the answer (a P400
answers in 40-90 ms), with time.perf_counter() (on Windows time.monotonic() ticks only every 15.6 ms). Completion
messages are not waited for: a P400 doesn't send them reliably, so a move is over when the position stops changing.

Speeds (per step): go to the start position, drive at the step, read the position until a time limit or a travel
limit, stop, and fit a line to the readings (the first quarter left out: the camera is still speeding up). The
table is made monotonic; a step slower than DEAD_STEP_SPEED is dead (a P400's step 1). The quick mode measures a
few steps and scales the camera's current table by them.

Video delay: watch the picture (luma differences between frames on a small grid) while the camera rests, then
start a pan: the motor's start is where a line through the first moving readings meets the resting position,
the picture's start is the first frame after the command that changes more than the resting frames did. The
delay is the median of six such starts, in alternating directions; it is refused if they disagree by more than
50 ms or fewer than four worked.
"""

from __future__ import annotations

import asyncio
import statistics
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass

from trackxen.control.controller import DEAD_STEP_SPEED
from trackxen.devices import visca

# Start positions (degrees in the camera's own VISCA frame) and how far a measuring drive may go from them
PAN_START, PAN_TRAVEL = -75.0, 145.0  # driving right
TILT_START, TILT_TRAVEL = -10.0, 60.0  # driving up
MOVE_SPEED = (18, 16)  # pan, tilt speed steps of the moves to the start position
SETTLE_TIMEOUT = 20.0  # s for a move to come to rest
SETTLE_UNITS = 1  # VISCA units: the position counts as resting when two readings SETTLE_GAP apart differ by no more
SETTLE_GAP = 0.25  # s
QUICK_PAN, QUICK_TILT = (8, 16, 24), (8, 20)  # steps the quick mode measures

DELAY_RUNS = 6
DELAY_REST = 1.2  # s the camera rests before each start (the threshold comes from the frames meanwhile)
DELAY_DRIVE = 1.2  # s it pans for
DELAY_SPEED = 10  # pan speed step
DELAY_MOVED_UNITS = 3  # readings this far from the resting position count as moving (the line is fitted to them)
DELAY_MAX_SPREAD = 0.05  # s between the shortest and longest delay
DELAY_MIN_RUNS = 4
GRID = (240, 135)  # the picture is compared at this size (luma)


class CalibrationError(Exception):
    pass


def run_time(step: int) -> float:
    """How long one speed step drives for its measurement (slow steps longer: they move less)."""
    return 3.0 if step <= 8 else 2.0 if step <= 16 else 1.6


def fit_rate(samples: list[tuple[float, float]]) -> float | None:
    """Units per second of a line fitted to (time, position) samples, without the first quarter (the camera is
    still speeding up then). None with fewer than three samples left."""
    used = samples[len(samples) // 4:]
    if len(used) < 3:
        return None
    t0 = used[0][0]
    ts, xs = [t - t0 for t, _ in used], [x for _, x in used]
    mt, mx = sum(ts) / len(ts), sum(xs) / len(xs)
    var = sum((t - mt) ** 2 for t in ts)
    if var <= 0:
        return None
    return sum((t - mt) * (x - mx) for t, x in zip(ts, xs)) / var


def line_start(samples: list[tuple[float, float]], rest: float) -> float | None:
    """When a line through (time, position) samples was at `rest`: where the motion began."""
    if len(samples) < 2:
        return None
    t0 = samples[0][0]
    ts, xs = [t - t0 for t, _ in samples], [x for _, x in samples]
    mt, mx = sum(ts) / len(ts), sum(xs) / len(xs)
    var = sum((t - mt) ** 2 for t in ts)
    if var <= 0:
        return None
    slope = sum((t - mt) * (x - mx) for t, x in zip(ts, xs)) / var
    if slope == 0:
        return None
    return t0 + mt + (rest - mx) / slope


def monotonic(table: list[float]) -> list[float]:
    """Each step at least as fast as the one before (a reading a little low on a fast step)."""
    out: list[float] = []
    for speed in table:
        out.append(round(max(speed, out[-1] if out else 0.0), 2))
    return out


def scaled(table: list[float], measured: dict[int, float]) -> list[float]:
    """`table` scaled by how fast the measured steps (1-based) really were: the median of their ratios."""
    ratios = [speed / table[step - 1] for step, speed in measured.items() if table[step - 1] > 0 and speed > 0]
    if not ratios:
        raise CalibrationError("no step could be measured")
    k = statistics.median(ratios)
    return [round(s * k, 2) for s in table]


@dataclass
class Axis:
    name: str  # "pan" or "tilt"
    index: int  # 0 = pan, 1 = tilt in a reading
    start: float  # degrees
    travel: float
    units: float  # VISCA units per degree


class Calibration:
    """One calibration run on a camera's running link (control/camera.py CameraLink). The link's own position
    polls pause meanwhile, so only one inquiry is out at a time."""

    def __init__(self, link, progress: Callable[[str], None] | None = None):
        self.link = link
        self.progress = progress or (lambda line: None)
        self.home: tuple[int, int, int] | None = None  # raw pan, tilt, zoom at the start (put back at the end)

    # --- the camera ---------------------------------------------------------------------------------

    async def read(self):
        return await self.link.read_pan_tilt()

    async def stop(self) -> None:
        await self.link.send_now(visca.pan_tilt_stop())

    async def go(self, pan: int, tilt: int) -> None:
        """Absolute move (raw units) and wait until the camera rests (its completion message isn't waited for)."""
        cfg = self.link.cfg  # (no faster than the camera's own fastest steps: it refuses others)
        await self.link.send_now(visca.pan_tilt_absolute(pan, tilt, min(MOVE_SPEED[0], cfg.pan_speed_max),
                                                         min(MOVE_SPEED[1], cfg.tilt_speed_max)))
        await self.settle(target=(pan, tilt))

    async def settle(self, target: tuple[int, int] | None = None, timeout: float = SETTLE_TIMEOUT):
        """Read the position until it stops changing (and, with a `target`, is there); returns the last reading."""
        deadline = time.perf_counter() + timeout
        last = await self.read()
        while True:
            await asyncio.sleep(SETTLE_GAP)
            now = await self.read()
            still = abs(now.pan - last.pan) <= SETTLE_UNITS and abs(now.tilt - last.tilt) <= SETTLE_UNITS
            there = target is None or (abs(now.pan - target[0]) <= 2 and abs(now.tilt - target[1]) <= 2)
            if still and there:
                return now
            if time.perf_counter() > deadline:
                if still:  # at rest elsewhere: an end stop, or a camera that rounds its positions
                    return now
                raise CalibrationError("the camera didn't come to rest")
            last = now

    async def __aenter__(self) -> Calibration:
        self.link.polls_paused = True
        try:
            first = await self.settle(timeout=5.0)
            zoom = await self.link.read_zoom()
        except BaseException:
            self.link.polls_paused = False
            raise
        self.home = (first.pan, first.tilt, round(zoom))
        return self

    async def __aexit__(self, kind, error, tb) -> None:
        """Stop; put the camera back where it was unless cancelled (STOP ALL: only stopped)."""
        try:
            try:
                await self.stop()
            except Exception:  # noqa: BLE001 - tried again below with the move back, and the link's own stop
                pass
            cancelled = kind is not None and issubclass(kind, asyncio.CancelledError)
            if not cancelled and self.home:
                pan, tilt, zoom = self.home
                self.progress("Putting the camera back where it was")
                try:
                    await self.link.send_now(visca.zoom_direct(zoom))
                    await self.go(pan, tilt)
                except Exception as e:  # noqa: BLE001 - the measurement's own error matters more
                    self.progress(f"couldn't put the camera back: {e}")
                    if error is None:
                        raise
        finally:
            self.link.polls_paused = False

    # --- speeds ---------------------------------------------------------------------------------------

    def axes(self) -> tuple[Axis, Axis]:
        cfg = self.link.cfg
        return (Axis("pan", 0, PAN_START, PAN_TRAVEL, cfg.units_per_degree),
                Axis("tilt", 1, TILT_START, TILT_TRAVEL, cfg.tilt_units))

    async def measure_step(self, axis: Axis, step: int) -> float | None:
        """Degrees per second of one speed step (None if too few readings)."""
        assert self.home is not None
        start = round(axis.start * axis.units)
        if axis.index == 0:
            await self.go(start, self.home[1] if abs(self.home[1]) < 30 * axis.units else 0)
            drive = visca.pan_tilt_drive(step, 1, visca.PanDir.RIGHT, visca.TiltDir.STOP)
        else:
            await self.go(self.home[0], start)
            drive = visca.pan_tilt_drive(1, step, visca.PanDir.STOP, visca.TiltDir.UP)
        begin = await self.read()
        origin = (begin.pan, begin.tilt)[axis.index]
        sent = await self.link.send_now(drive)
        samples: list[tuple[float, float]] = []
        try:
            limit = axis.travel * axis.units
            while time.perf_counter() - sent < run_time(step):
                r = await self.read()
                where = (r.pan, r.tilt)[axis.index]
                samples.append((r.exact, where))
                if abs(where - origin) >= limit:
                    break
        finally:
            await self.stop()
        rate = fit_rate(samples)
        return None if rate is None else abs(rate) / axis.units

    async def speeds(self, pan_table: list[float], tilt_table: list[float], quick: bool = False) -> dict:
        """The camera's pan and tilt speed tables, as long as the ones it has now (one entry per step)."""
        result: dict = {}
        for axis, table in zip(self.axes(), (pan_table, tilt_table)):
            steps = [s for s in (QUICK_PAN if axis.index == 0 else QUICK_TILT) if s <= len(table)] if quick \
                else list(range(1, len(table) + 1))
            measured: dict[int, float] = {}
            for step in steps:
                speed = await self.measure_step(axis, step)
                if speed is not None:
                    measured[step] = speed
                    self.progress(f"{axis.name} step {step}: {speed:.2f}°/s")
                else:
                    self.progress(f"{axis.name} step {step}: too few readings")
            if quick:
                new = scaled(table, measured)
            else:
                if len(measured) < len(steps) // 2:
                    raise CalibrationError(f"{axis.name}: too few steps could be measured")
                new = [measured.get(s, 0.0) for s in steps]
                for i, speed in enumerate(new):  # a step that failed: between its neighbours
                    if not speed:
                        lower = next((new[j] for j in range(i - 1, -1, -1) if new[j]), 0.0)
                        upper = next((new[j] for j in range(i + 1, len(new)) if new[j]), lower)
                        new[i] = (lower + upper) / 2
            new = monotonic(new)
            result[f"{axis.name}_speeds"] = new
            result[f"{axis.name}_dead"] = bool(new and new[0] < DEAD_STEP_SPEED)
            result[f"{axis.name}_measured"] = {str(k): round(v, 2) for k, v in measured.items()}
        return result

    # --- video delay ----------------------------------------------------------------------------------

    async def video_delay(self, frames: FrameWatcher, runs: int = DELAY_RUNS) -> dict:
        """The video delay (s): from the camera starting to move to the picture showing it."""
        delays: list[float] = []
        for run in range(runs):
            direction = visca.PanDir.RIGHT if run % 2 == 0 else visca.PanDir.LEFT
            rest_from = time.perf_counter()
            rest = await self.read()
            while time.perf_counter() - rest_from < DELAY_REST:
                rest = await self.read()
            calm = [d for t, d in frames.since(rest_from)][-15:]
            if len(calm) < 5:
                raise CalibrationError("no picture: the video doesn't arrive")
            threshold = max(calm) * 1.5 + 0.5
            sent = await self.link.send_now(visca.pan_tilt_drive(DELAY_SPEED, 1, direction, visca.TiltDir.STOP))
            readings = []
            try:
                while time.perf_counter() - sent < DELAY_DRIVE:
                    readings.append(await self.read())
            finally:
                await self.stop()
            moving = [(r.exact, r.pan) for r in readings if abs(r.pan - rest.pan) >= DELAY_MOVED_UNITS]
            motor = line_start(moving, rest.pan)
            picture = next((t for t, d in frames.since(sent) if d > threshold), None)
            if motor is None or picture is None:
                self.progress(f"run {run + 1}: " + ("the camera didn't move" if motor is None else
                                                     "nothing in the picture moved"))
            elif not 0.0 < picture - motor < 1.0:
                self.progress(f"run {run + 1}: {(picture - motor) * 1000:.0f} ms, left out")
            else:
                delays.append(picture - motor)
                self.progress(f"run {run + 1}: {(picture - motor) * 1000:.0f} ms")
            await self.settle(timeout=5.0)
        if len(delays) < DELAY_MIN_RUNS:
            raise CalibrationError(f"only {len(delays)} of {runs} runs worked (point the camera at a scene with "
                                   "detail, not a plain wall)")
        spread = max(delays) - min(delays)
        if spread > DELAY_MAX_SPREAD:
            raise CalibrationError(f"the runs disagree by {spread * 1000:.0f} ms ({', '.join(f'{d * 1000:.0f}' for d in delays)} ms):"
                                   " the network or the picture is unsteady; try again")
        return {"video_delay": round(statistics.median(delays), 3), "runs_ms": [round(d * 1000) for d in delays],
                "spread_ms": round(spread * 1000)}


class FrameWatcher:
    """Watches a video source (anything with latest() -> a frame with .number, .image (BGR) and .measured, a
    time.perf_counter() arrival time) on its own thread: how much each new frame differs from the one before
    (mean absolute luma difference on a GRID-sized copy), with its arrival time."""

    def __init__(self, source, poll: float = 0.002):
        self.source, self.poll = source, poll
        self.diffs: list[tuple[float, float]] = []
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="calibration-frames", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2.0)

    def since(self, t: float) -> list[tuple[float, float]]:
        with self._lock:
            return [(at, d) for at, d in self.diffs if at > t]

    def _run(self) -> None:
        import cv2
        import numpy as np

        last_number, previous = None, None
        while not self._stop.is_set():
            frame = self.source.latest()
            if frame is not None and frame.number != last_number:
                last_number = frame.number
                small = cv2.resize(cv2.cvtColor(frame.image, cv2.COLOR_BGR2GRAY), GRID, interpolation=cv2.INTER_AREA)
                small = small.astype(np.int16)
                if previous is not None:
                    diff = float(np.mean(np.abs(small - previous)))
                    with self._lock:
                        self.diffs.append((frame.measured or time.perf_counter(), diff))
                        del self.diffs[:-2000]
                previous = small
            time.sleep(self.poll)
