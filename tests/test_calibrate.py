"""Speed and video-delay calibration (control/calibrate.py) against the simulator's FakeCamera."""

import asyncio
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest

from trackxen.control import calibrate
from trackxen.control.camera import CameraLink, CameraLinkConfig
from trackxen.control.controller import SpeedTable
from trackxen.core.camera_models import P400_PAN_SPEEDS, P400_TILT_SPEEDS
from trackxen.sim.fake_camera import FakeCamera


def test_fit_rate_leaves_out_the_speeding_up():
    samples = [(t / 10, 0.0 if t < 2 else 5.0 * (t / 10 - 0.2)) for t in range(12)]  # still at first, then 5/s
    assert calibrate.fit_rate(samples) == pytest.approx(5.0)
    assert calibrate.fit_rate(samples[:2]) is None


def test_line_start_finds_where_the_motion_began():
    samples = [(1.0 + t / 10, 100 + 50 * (t / 10 + 0.1)) for t in range(5)]  # started at t = 0.9
    assert calibrate.line_start(samples, 100) == pytest.approx(0.9)


def test_tables_are_made_monotonic_and_scaled_by_the_median_ratio():
    assert calibrate.monotonic([0.05, 1.3, 1.2, 4.0]) == [0.05, 1.3, 1.3, 4.0]
    assert calibrate.scaled([1.0, 2.0, 4.0], {1: 0.5, 2: 0.8, 3: 2.0}) == [0.5, 1.0, 2.0]
    with pytest.raises(calibrate.CalibrationError):
        calibrate.scaled([1.0], {})


def test_a_dead_first_step_is_never_picked():
    table = P400_PAN_SPEEDS
    assert SpeedTable.slowest(table) == 2
    assert SpeedTable.step_for(table, 0.1) == 0  # (not the dead step 1)
    assert SpeedTable.step_for(table, 0.9) == 2
    assert SpeedTable.step_for(table, -1.3) == -2


def slow_p400(k: float) -> FakeCamera:
    """A P400 turning k x as fast as the one the defaults were measured on, answering inquiries in 40 ms."""
    return FakeCamera(pan_table=[s * k for s in P400_PAN_SPEEDS], tilt_table=[s * k for s in P400_TILT_SPEEDS],
                      inquiry_delay=0.04)


@pytest.fixture
def quicker(monkeypatch):
    """Shorter drives and a nearer start, so a test doesn't take minutes (the method is the same)."""
    monkeypatch.setattr(calibrate, "run_time", lambda step: 0.8)
    monkeypatch.setattr(calibrate, "PAN_START", -20.0)
    monkeypatch.setattr(calibrate, "SETTLE_GAP", 0.1)


def test_quick_speed_calibration_finds_a_slower_camera_and_puts_it_back(quicker):
    async def run():
        cam = slow_p400(0.39)  # like the slower of the two P400s measured
        cam.state.pan, cam.state.tilt, cam.state.zoom = 12.3, 4.5, 3000.0
        port = await cam.start(port=0)
        link = CameraLink("cam1", CameraLinkConfig(host="127.0.0.1", visca_port=port))
        lines: list[str] = []
        try:
            await link.start()
            async with calibrate.Calibration(link, lines.append) as cal:
                result = await cal.speeds(list(P400_PAN_SPEEDS), list(P400_TILT_SPEEDS), quick=True)
            for got, real in zip(result["pan_speeds"], cam.pan_table):
                assert got == pytest.approx(real, rel=0.1)
            for got, real in zip(result["tilt_speeds"], cam.tilt_table):
                assert got == pytest.approx(real, rel=0.1)
            assert set(result["pan_measured"]) == {"8", "16", "24"} and set(result["tilt_measured"]) == {"8", "20"}
            # back where it was, to within 2 VISCA units, zoom too
            assert abs(cam.state.pan - 12.3) * 16 <= 2 and abs(cam.state.tilt - 4.5) * 16 <= 2
            assert await asyncio.wait_for(_zoom_back(cam, 3000), 3)
            assert not link.polls_paused
        finally:
            await link.close()
            cam.stop()

    asyncio.run(run())


async def _zoom_back(cam: FakeCamera, zoom: float) -> bool:
    while abs(cam.state.zoom - zoom) > 1:
        await asyncio.sleep(0.05)
    return True


def test_full_speed_calibration_measures_each_step(quicker):
    async def run():
        cam = slow_p400(1.0)
        cam.pan_table = cam.pan_table[:6]  # a camera with 6 pan steps: the moves go no faster than its step 6
        port = await cam.start(port=0)
        link = CameraLink("cam1", CameraLinkConfig(host="127.0.0.1", visca_port=port, pan_speed_max=6))
        try:
            await link.start()
            async with calibrate.Calibration(link) as cal:
                speeds = [await cal.measure_step(cal.axes()[0], step) for step in (1, 2, 5)]
            assert speeds[0] < calibrate.DEAD_STEP_SPEED  # the dead step 1
            assert speeds[1] == pytest.approx(P400_PAN_SPEEDS[1], rel=0.1)
            assert speeds[2] == pytest.approx(P400_PAN_SPEEDS[4], rel=0.1)
        finally:
            await link.close()
            cam.stop()

    asyncio.run(run())


class PictureOf:
    """A pretend video source: a textured picture shifted with the camera's pan `delay` s ago, 50 frames a second."""

    def __init__(self, cam: FakeCamera, delay: float):
        rng = np.random.default_rng(1)
        self.texture = (rng.random((135, 2000)) * 255).astype(np.uint8)
        self.cam, self.delay, self.frame = cam, delay, None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self._thread.start()

    def stop(self):
        self._stop.set()
        self._thread.join(2)

    def latest(self):
        return self.frame

    def _run(self):
        n = 0
        while not self._stop.is_set():
            pan = self.cam.pose_at(time.monotonic() - self.delay)[0]
            shift = int(round(pan * 40))
            gray = np.roll(self.texture, shift, axis=1)[:, 800:1040]
            n += 1
            self.frame = SimpleNamespace(number=n, image=np.dstack([gray] * 3), measured=time.perf_counter())
            time.sleep(0.02)


def test_video_delay_is_measured_from_the_motor_start_to_the_picture(monkeypatch):
    monkeypatch.setattr(calibrate, "DELAY_REST", 0.6)
    monkeypatch.setattr(calibrate, "DELAY_DRIVE", 0.6)
    monkeypatch.setattr(calibrate, "SETTLE_GAP", 0.1)

    async def run():
        cam = slow_p400(1.0)
        port = await cam.start(port=0)
        link = CameraLink("cam1", CameraLinkConfig(host="127.0.0.1", visca_port=port))
        source = PictureOf(cam, 0.2)
        source.start()
        watcher = calibrate.FrameWatcher(source)
        watcher.start()
        try:
            await link.start()
            start = cam.state.pan
            async with calibrate.Calibration(link) as cal:
                result = await cal.video_delay(watcher)
            assert 0.17 <= result["video_delay"] <= 0.25
            assert len(result["runs_ms"]) >= calibrate.DELAY_MIN_RUNS
            assert abs(cam.state.pan - start) * 16 <= 2
        finally:
            watcher.stop()
            source.stop()
            await link.close()
            cam.stop()

    asyncio.run(run())


def test_a_picture_that_never_changes_is_refused(monkeypatch):
    monkeypatch.setattr(calibrate, "DELAY_REST", 0.3)
    monkeypatch.setattr(calibrate, "DELAY_DRIVE", 0.3)
    monkeypatch.setattr(calibrate, "SETTLE_GAP", 0.1)

    async def run():
        cam = slow_p400(1.0)
        port = await cam.start(port=0)
        link = CameraLink("cam1", CameraLinkConfig(host="127.0.0.1", visca_port=port))
        source = PictureOf(cam, 0.2)
        source.texture[:] = 128  # a plain wall
        source.start()
        watcher = calibrate.FrameWatcher(source)
        watcher.start()
        try:
            await link.start()
            with pytest.raises(calibrate.CalibrationError, match="scene with detail"):
                async with calibrate.Calibration(link) as cal:
                    await cal.video_delay(watcher)
        finally:
            watcher.stop()
            source.stop()
            await link.close()
            cam.stop()

    asyncio.run(run())
