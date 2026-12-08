"""The core service: runs the vision worker, the camera sessions, safety watchdogs and statistics."""

from __future__ import annotations

import asyncio
import os
import queue
import secrets
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

from trackxen.control.camera import CameraLink, CameraLinkConfig
from trackxen.core.camera_models import MODELS
from trackxen.core.config import AppConfig, CameraConfig, DetectionSettings, data_dir, engine_cache_dir, models_dir
from trackxen.core.faces import FaceManager
from trackxen.core.gpu_libs import GpuLibraries
from trackxen.core.live_inputs import LiveInputs
from trackxen.core.performance import PRESETS, Preset
from trackxen.core.session import CameraSession
from trackxen.core.stats import Counters, Limits, Problem, StatsCollector, StatsLog, SystemSampler
from trackxen.core.tracking_settings import View
from trackxen.core.updates import Updater, UpdateError
from trackxen.rules.audio import AudioFollowConfig
from trackxen.vision.sources import SourceConfig
from trackxen.vision.worker import WorkerConfig, start_worker

VIDEO_TIMEOUT = 0.5  # seconds without detections before the watchdog stops a tracking camera
CONTROL_HZ = 50
RESTART_FIRST, RESTART_MAX = 2.0, 60.0  # s before a crashed vision worker restarts (doubles while it keeps crashing)
RESTART_RESET_AFTER = 60.0  # s a worker must have run for the next crash to start from RESTART_FIRST again
LINK_RETRY_FIRST, LINK_RETRY_MAX = 5.0, 60.0  # s between tries of a camera connection that couldn't be opened
NDI_TEST_SECONDS = 6.0  # Test camera receives an NDI camera this long at each bandwidth
FREED_QUIET = 1.0  # s without FreeD (on a camera set up for it) before its problem light comes on
# (TrackXen never logs in to a camera to change this: the operator sets it up in the camera's own web page)
FREED_MISSING = ("FreeD position data not arriving on UDP port {port}: the position is asked for over VISCA instead, "
                 "so it is 40-90 ms old when it arrives (dated and moved on to now, but less exact). A BirdDog P400 "
                 "needs newer firmware for FreeD (21.05.191 has no FreeD setting in its web page); with FreeD, set "
                 "its output to this PC's IP and this port.")
ERROR_LOG_EVERY = 10.0  # s: an error that repeats in a loop is logged at most this often


# camera commands that don't move the camera: they still work while it is being calibrated
WHILE_CALIBRATING = {"on_air", "audio_follow", "vmix_input", "slot_settings", "framing", "preset_link",
                     "preset_links_reset", "save"}
LIVE_CAMERA_FIELDS = {"slots", "active_slot", "preset_links", "faces", "vmix_input", "loop"}  # edited through commands


def as_bool(value) -> bool:
    """An on/off value in a command: true or false ("true"/"false" and 1/0 from tools too). Anything else
    is refused, so a mistyped "off" can never switch something on."""
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in ("true", "false"):
        return value.strip().lower() == "true"
    raise ValueError(f"expected true or false, not {value!r}")


def _camera_setup(config: AppConfig) -> list[dict]:
    """The camera settings that need the camera connections restarted when they change."""
    return [c.model_dump(exclude=LIVE_CAMERA_FIELDS) for c in config.cameras]


def source_config(cam: CameraConfig, low_bandwidth: bool = False) -> SourceConfig:
    """Where the vision worker takes this camera's picture from."""
    if cam.video == "capture":
        return SourceConfig(cam.id, "capture", str(cam.capture_device))
    if cam.video == "stream":
        return SourceConfig(cam.id, "stream", cam.video_url, transport=cam.stream_transport)
    return SourceConfig(cam.id, "ndi", cam.ndi, cam.low_bandwidth or low_bandwidth)


def _resolve_host(host_name: str) -> str:
    import socket

    for name in (f"{host_name}.local", host_name):
        try:
            return socket.getaddrinfo(name, None, socket.AF_INET)[0][4][0]
        except OSError:
            continue
    raise OSError(f"can't resolve {host_name}")


class App:
    def __init__(self, config: AppConfig, data: Path | None = None, models: Path | None = None,
                 config_path: Path | None = None):
        self.config = config
        self.config_path = config_path  # where settings are saved (None: not saved, e.g. --sim)
        self.data = data or data_dir()
        self.models = models or models_dir()
        self.hwtest: dict = {"running": False, "lines": [], "report": None}
        self.ndi_baseline: dict[str, tuple[int, int]] = {}  # Statistics "Reset": (dropped, total) at reset
        self.log = StatsLog(self.data / "logs", keep_days=config.log_keep_days)
        self.counters = Counters()
        self.sampler = SystemSampler(app_pids={os.getpid()})
        self.limits = Limits()
        self.collector = StatsCollector(self.log, self.counters, self.limits, self.sampler)
        self.sessions: dict[str, CameraSession] = {}
        self.faces = FaceManager(self)  # registered faces, only on this PC
        self.inputs = LiveInputs(self)  # vMix tally and the mixer's microphones
        self.previews: dict[str, tuple[int, bytes]] = {}  # camera -> (sequence, jpeg)
        self.preview_seq = 0
        self.worker = None
        self.worker_pid: int | None = None
        self.worker_started = 0.0
        self.engine = ""
        self.engine_building = False  # TensorRT being built for this GPU (first start: minutes)
        self.engine_building_since = 0.0
        # NVIDIA's libraries: the installed app downloads them on its first start (TRACKXEN_GPU_LIBS:
        # in development too, for testing); in development they come with the Python packages
        self.gpu_libs: GpuLibraries | None = None
        if getattr(sys, "frozen", False) or os.environ.get("TRACKXEN_GPU_LIBS"):
            self.gpu_libs = GpuLibraries(log=lambda level, message: self.log.event("gpu", message, level=level))
        # updates from GitHub (Settings → System); on_exit closes the whole program (set by desktop.py)
        self.updater = Updater(self.data, log=lambda level, message: self.log.event("update", message, level=level))
        self.on_exit: Callable[[], None] | None = None
        self.listeners: set = set()  # callables notified on new previews (web sockets)
        # counts applied settings, so a page holding older ones can be told; from a random start, so a page
        # loaded before a restart doesn't match again
        self.config_rev = secrets.randbits(48)
        self.collector.extra_problems = self._connection_problems
        self._tasks: list[asyncio.Task] = []
        self._jobs: set[asyncio.Task] = set()  # background jobs (vision worker restarts)
        self._calibrations: dict[str, asyncio.Task] = {}  # camera -> its calibration under way
        self._config_lock = asyncio.Lock()  # one settings apply or vision worker restart at a time
        self._link_retry: dict[str, tuple[float, float, str]] = {}  # camera -> (next try, delay, error)
        # camera -> (audio_follow, on_air_manual, on_air_tally) over an apply
        self._carry: dict[str, tuple[bool, bool | None, bool]] = {}
        self._stopped_in_apply = False  # STOP ALL was pressed while settings were being applied
        self._restart_delay = 0.0  # delay of the last crash restart (doubles while the worker keeps crashing)
        self._workers_started = 0
        self._errors_logged: dict[tuple[str, str], float] = {}  # (where, camera) -> when last logged
        self._reader: threading.Thread | None = None
        self._stopping = False
        self._loop: asyncio.AbstractEventLoop | None = None

    # --- lifecycle -----------------------------------------------------------------------

    async def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._loop.set_exception_handler(self._on_loop_error)
        self.log.event("app", f"started with {len(self.config.cameras)} camera(s)")
        for note in self.config.load_notes:  # settings.json had to be repaired or replaced
            self.log.event("settings", note, level="warning")
        await self._start_cameras()
        if self.gpu_libs and self.gpu_libs.state != "not_needed":
            if await asyncio.to_thread(self.gpu_libs.check):  # (hashes each file once, the first time)
                self._use_gpu_libs()
            else:  # first start: download them; detection runs on the processor meanwhile
                self.gpu_libs.start(on_ready=lambda: self._loop.call_soon_threadsafe(self._gpu_libs_ready))
        self._start_worker()
        self.inputs.start()
        self._tasks = [asyncio.create_task(self._control_loop()), asyncio.create_task(self._watchdog()),
                       asyncio.create_task(self.collector.run()), asyncio.create_task(self._retry_links())]

    async def _start_cameras(self) -> None:
        for cam in self.config.cameras:
            old = self.sessions.pop(cam.id, None)
            if old:  # the same camera id twice: the earlier one's connection is closed, not left running
                self.log.event("camera", f"camera id {cam.id} is used by more than one camera: only the last one "
                                         "is used", level="error", source=cam.id)
                self._link_retry.pop(cam.id, None)
                await self._close_links([old])
            link = CameraLink(cam.id, CameraLinkConfig(
                host=cam.host, visca_port=cam.visca_port, freed_port=cam.freed_port, transport=cam.visca_transport,
                units_per_degree=cam.units_per_degree, tilt_units_per_degree=cam.tilt_units_per_degree,
                pan_sign=cam.pan_sign, tilt_sign=cam.tilt_sign,
                # the speed tables have one entry per VISCA speed step the camera has
                pan_speed_max=len(cam.pan_speeds), tilt_speed_max=len(cam.tilt_speeds),
                poll_hz=MODELS.get(cam.model, {}).get("poll_hz", 10.0)),
                counters=self.counters, log=self.log)
            if cam.host:
                await self._open_link(cam.id, link)
            session = CameraSession(cam, link, self.counters, self.log)
            session.face_names = self.faces.names
            session.save = self._save_settings
            carried = self._carry.pop(cam.id, None)
            if carried:  # Audio follow and On Air stay as the operator set them, and on air as vMix last said
                session.audio_follow, session.on_air_manual, session.on_air_tally = carried  # (apply_config)
            if self._stopped_in_apply:  # STOP ALL pressed while settings were applied: it holds here too
                session.audio_follow = False
            self.sessions[cam.id] = session

    async def _open_link(self, camera: str, link: CameraLink) -> None:
        """Open a camera's connection; one that can't be opened now is tried again later (_retry_links)."""
        try:
            await link.start()
        except Exception as e:  # noqa: BLE001 - e.g. a typo in the address (a ValueError): the rest still starts
            error = str(e) or type(e).__name__
            self.log.event("camera", f"can't open camera connection: {error}", level="error", source=camera)
            self._link_retry[camera] = (time.monotonic() + LINK_RETRY_FIRST, LINK_RETRY_FIRST, error)

    async def apply_config(self, config: AppConfig, whole: bool = False) -> None:
        """Save new settings and restart the cameras and vision with them (cameras are stopped first).

        profiles, faces, preset actions, detection thresholds, vMix and audio settings are edited
        live through commands, so the running ones are kept (a settings page may hold an older copy
        of them) unless `whole` (loading a show file) replaces everything. One apply at a time; the
        new settings are in place before anything is awaited, so commands meanwhile change those.
        """
        async with self._config_lock:
            self._carry, self._stopped_in_apply = {}, False  # (a STOP ALL during a vision restart doesn't count)
            try:
                await self._apply(config, whole)
            finally:
                self._carry, self._stopped_in_apply = {}, False

    async def _apply(self, config: AppConfig, whole: bool) -> None:
        if not whole:
            running = {c.id: c for c in self.config.cameras}
            for cam in config.cameras:
                if cam.id in running:
                    old = running[cam.id]
                    cam.slots, cam.active_slot, cam.preset_links = old.slots, old.active_slot, old.preset_links
                    cam.faces, cam.vmix_input, cam.loop = old.faces, old.vmix_input, old.loop
            config.vmix, config.mixer, config.audio = self.config.vmix, self.config.mixer, self.config.audio
            config.detection = self.config.detection
        else:  # a show file from elsewhere: faces it names that this PC doesn't have are left out
            for cam in config.cameras:
                cam.faces = [f for f in cam.faces if f.id in self.faces.store.faces]
        same_cameras = not whole and _camera_setup(config) == _camera_setup(self.config)
        if same_cameras:  # e.g. only the performance mode changed: the cameras keep running and tracking
            config.cameras = self.config.cameras
        if self.config_path:
            config.save(self.config_path)
        closing = [] if same_cameras else list(self.sessions.values())
        if not same_cameras:
            self.stop_calibrations()
        if not same_cameras:
            self._link_retry.clear()  # (a try still under way closes its connection when it ends)
        for cam in self.config.cameras:  # measured again by the new worker (a camera without video now: not at all)
            self.counters.forget(f"{cam.id}.")
        self.config = config
        self.config_rev += 1  # (with the settings: a page that reads them meanwhile gets both)
        await self._stop_worker()
        if not same_cameras:
            await self._close_links(closing)
            if not whole:  # camera commands meanwhile (profiles, vMix input, faces) went to the old settings
                new = {c.id: c for c in config.cameras}
                for s in closing:
                    if s.cfg.id in new:
                        for field in LIVE_CAMERA_FIELDS:
                            setattr(new[s.cfg.id], field, getattr(s.cfg, field))
                if self.config_path:
                    try:  # (the new settings are saved already: the apply goes on, the old cameras are closed)
                        self.config.save(self.config_path)
                    except OSError as e:  # e.g. a full disk, or the file held open on Windows
                        self._log_error("settings", f"can't save the camera changes made during the apply: {e}")
            # the operator's Audio follow and On Air switches, as they are now (also a STOP ALL meanwhile), and
            # vMix's last on-air state (it stays while vMix is not connected) go to the new sessions (_start_cameras)
            self._carry = {s.cfg.id: (s.audio_follow, s.on_air_manual, s.on_air_tally) for s in closing}
            self.sessions.clear()
        self.limits.expected_fps.clear()
        if not same_cameras:
            await self._start_cameras()
        self._start_worker()
        if whole:
            self.inputs.start()
        self.inputs.on_tally()
        self.log.event("settings", "show file loaded" if whole else
                       "settings saved and applied" + ("" if not same_cameras else " (vision restarted)"))

    def _on_loop_error(self, loop, context: dict) -> None:
        """Unexpected errors anywhere in the app go to the text log (and the console)."""
        error = context.get("exception")
        self.log.event("app", f"unexpected error: {context.get('message', '')} {error!r}", level="error")
        loop.default_exception_handler(context)

    def _use_gpu_libs(self) -> None:
        from trackxen.vision.runtime import use_gpu_libraries

        use_gpu_libraries(self.gpu_libs.dir)  # here too: the hardware test runs in this process

    def _gpu_libs_ready(self) -> None:
        """The download finished: the vision worker starts again, now on the GPU."""
        self._use_gpu_libs()
        if self._stopping:
            return
        self.log.event("vision", "NVIDIA libraries downloaded: restarting the vision worker on the GPU")
        self._background(self._restart_worker())

    async def _restart_worker(self) -> None:
        """A new vision worker in place of the running one."""
        async with self._config_lock:
            if self._stopping:
                return
            await self._stop_worker()
            self._start_worker()

    def _background(self, coro) -> None:
        """Run a job in the background (kept until it is done; cancelled when the app stops)."""
        task = asyncio.ensure_future(coro)
        self._jobs.add(task)
        task.add_done_callback(self._jobs.discard)

    async def install_update(self) -> dict:
        """Run the downloaded update's setup program and close TrackXen for it (stopping every camera on the
        way out); the setup program starts TrackXen again. Not while a camera is live."""
        live = [s.cfg.name for s in self.sessions.values() if s.on_air]
        if live:
            return {"ok": False, "error": f"{', '.join(live)} on air: install the update after the service."}
        try:
            command = self.updater.setup_command()
        except UpdateError as e:
            return {"ok": False, "error": str(e)}
        if self.on_exit is None:
            return {"ok": False, "error": "This copy of TrackXen can't close itself for the update: quit it and run "
                                          f"{command[0]} yourself."}
        try:
            self.updater.launch(command)
        except OSError as e:
            return {"ok": False, "error": f"Couldn't start the setup program: {e}"}
        self.log.event("app", "closing for the update")
        asyncio.get_running_loop().call_later(0.5, self.on_exit)  # (after the answer has gone back to the page)
        return {"ok": True}

    async def stop(self) -> None:
        self._stopping = True
        self.updater.stop()
        if self.gpu_libs:
            self.gpu_libs.stop()
        for task in [*self._tasks, *self._jobs]:
            task.cancel()
        self.stop_calibrations()
        self.inputs.stop()  # first: no microphone starts a camera that is still to be closed
        await self._close_links(list(self.sessions.values()))  # (nothing else controls the cameras now)
        await self._stop_worker()
        self.log.event("app", "stopped")

    def active_preset(self) -> Preset:
        mode = self.config.performance_mode
        name = mode if mode in ("light", "hyper") else self.config.auto_preset
        return PRESETS.get(name, PRESETS["normal"])

    def _start_worker(self) -> None:
        if self._stopping:
            return
        preset = self.active_preset()
        model = self.config.model_override or f"{preset.model}-{preset.imgsz}"
        cfg = WorkerConfig(
            sources=[source_config(c, preset.low_bandwidth) for c in self.config.cameras
                     if c.video == "capture" or (c.video == "stream" and c.video_url) or (c.video == "ndi" and c.ndi)],
            model_dir=str(self.models), cache_dir=str(engine_cache_dir()), model_name=model,
            engines=tuple(self.config.engines),
            gpu_libs=str(self.gpu_libs.dir) if self.gpu_libs and self.gpu_libs.ready else "",
            preview_fps=preset.preview_fps, max_detect_fps=preset.detect_fps,
            tracker=self.config.detection.tracker_args())
        self.worker = start_worker(cfg)
        self.worker_started = time.monotonic()
        self._reader = threading.Thread(target=self._read_results, args=(self.worker[2],), daemon=True)
        self._reader.start()
        self.ndi_baseline.clear()  # the new worker counts NDI frames from 0: all of them are since the last Reset
        for s in list(self.sessions.values()):
            s.source_stats = {}
            restarted = getattr(s, "worker_restarted", None)  # track ids start again at 1 in a new worker
            if restarted and self._workers_started:
                try:
                    restarted()
                except Exception as e:  # noqa: BLE001 - the worker runs anyway
                    self._loop_error("vision worker restart", e, s.cfg.id)
        self._workers_started += 1
        self.faces.worker_started()
        self.log.event("vision", f"vision worker starting: {self.config.performance_mode} mode, "
                                 f"preset {preset.name} ({model})")

    async def _stop_worker(self) -> None:
        """Stop the vision worker. Waiting for it to exit happens off the event loop, so the cameras
        keep being controlled meanwhile (a worker still loading its model reads the stop late)."""
        if not self.worker:
            return
        proc, commands, _ = self.worker
        self.worker = None  # from here on its messages are dropped, and the watchdog doesn't take it for a crash
        self.sampler.app_pids.discard(self.worker_pid)
        try:
            commands.put({"type": "stop"})
            await asyncio.to_thread(proc.join, 3)
        finally:
            if proc.is_alive():
                proc.terminate()

    def _current_worker(self, results) -> bool:
        return self.worker is not None and results is self.worker[2]

    def _read_results(self, results) -> None:
        """Thread: hand this worker's messages to the event loop. Once it is stopped (or replaced) they
        are only read away, so it can exit, until none come."""
        while not self._stopping:
            try:
                msg = results.get(timeout=0.5)
            except queue.Empty:
                if not self._current_worker(results):
                    return
                continue
            except (EOFError, OSError):
                return
            if self._loop and (self._current_worker(results) or msg.get("type") == "error"):
                self._loop.call_soon_threadsafe(self._from_worker, results, msg)

    def _from_worker(self, results, msg: dict) -> None:
        """Messages of the running worker; an earlier worker's are dropped (its track ids mean nothing
        any more), except its errors, which say why it stopped."""
        if self._current_worker(results) or msg.get("type") == "error":
            self._on_message(msg)

    # --- worker messages -----------------------------------------------------------------

    def _on_message(self, msg: dict) -> None:
        kind = msg.get("type")
        session = self.sessions.get(msg.get("camera", ""))
        if kind == "tracks" and session:
            session.video_resumed()
            session.on_tracks(msg)
        elif kind == "preview":
            self.preview_seq += 1
            self.previews[msg["camera"]] = (self.preview_seq, msg["jpeg"])
            for notify in list(self.listeners):
                notify()
        elif kind == "stats" and session:
            session.source_stats = msg
            source_fps = msg.get("fps", 0.0)
            self.counters.set(f"{msg['camera']}.source_fps", source_fps)
            if source_fps > 0:  # the mode's detection limit (Light: 15/s) is not a problem
                limit = self.active_preset().detect_fps
                self.limits.expected_fps[msg["camera"]] = min(source_fps, limit) if limit > 0 else source_fps
            self.counters.set(f"{msg['camera']}.ndi_dropped_total", msg.get("ndi_dropped", 0))
            self.counters.set(f"{msg['camera']}.ndi_frames_total", msg.get("ndi_total", 0))
            if msg.get("decode_ms") is not None:  # a network stream (RTSP): decoding time per frame
                self.counters.set(f"{msg['camera']}.stream_decode_ms", msg["decode_ms"])
        elif kind == "ready":
            self.worker_pid = msg["pid"]
            self.sampler.app_pids.add(msg["pid"])
            self.engine = msg["engine"]
            self.engine_building = bool(msg.get("building"))
            self.engine_building_since = time.monotonic()
            self.log.event("vision", f"vision worker ready (engine {msg['engine']})"
                                     + ("; building the TensorRT engine for this GPU" if self.engine_building else ""))
        elif kind == "engine":
            self.engine, self.engine_building = msg["engine"], False
            self.log.event("vision", msg["message"])
        elif kind == "error":
            self.log.event("vision", msg["message"], level="error", source=msg.get("camera", ""))
        else:
            self.faces.on_message(msg)

    # --- loops -----------------------------------------------------------------------------

    async def _control_loop(self) -> None:
        period = 1.0 / CONTROL_HZ
        while True:
            start, t0 = time.monotonic(), time.perf_counter()  # (monotonic ticks every 15.6 ms on Windows)
            for s in list(self.sessions.values()):
                try:
                    s.tick(start)
                except Exception as e:  # noqa: BLE001 - one camera's failure must not stop the others
                    self._tick_failed(s, e)
            took = time.perf_counter() - t0
            self.counters.observe("app.control_loop_ms", took * 1000)
            await asyncio.sleep(max(0.0, period - took))

    def _tick_failed(self, s: CameraSession, error: Exception) -> None:
        """A camera's control step failed: stop that camera rather than leave it moving, and log why."""
        try:
            s.link.request(0, 0, 0)
            s.halt()  # (a joystick move under way is over too)
        except Exception:  # noqa: BLE001 - nothing more to do for it here
            pass
        self._loop_error("camera control", error, s.cfg.id)

    async def _watchdog(self) -> None:
        """Safety: stop cameras when detections stop; restart a dead vision worker. Errors are logged
        and it keeps running."""
        while True:
            await asyncio.sleep(0.1)
            try:
                await self._watch()
            except Exception as e:  # noqa: BLE001 - the safety watchdog must never stop
                self._loop_error("watchdog", e)

    async def _watch(self) -> None:
        now = time.monotonic()
        warming_up = now - self.worker_started < 20  # model loading
        stop = [s for s in list(self.sessions.values())
                if s.tracking and not s.no_video and now - s.last_tracks_at > VIDEO_TIMEOUT and not warming_up]
        if self.worker and not self.worker[0].is_alive() and not self._stopping:
            # restarted after a pause that doubles while it keeps crashing (e.g. its model file is missing)
            if now - self.worker_started >= RESTART_RESET_AFTER:
                self._restart_delay = RESTART_FIRST
            else:
                self._restart_delay = min(RESTART_MAX, max(RESTART_FIRST, 2 * self._restart_delay))
            delay = self._restart_delay
            self.sampler.app_pids.discard(self.worker_pid)
            self.worker = None
            self._background(self._restart_after_crash(delay))  # before the stops: a camera that fails can't prevent it
            self.log.event("vision", f"vision worker stopped unexpectedly; restarting in {delay:g} s", level="error")
            stop += [s for s in list(self.sessions.values()) if s.tracking and s not in stop]
        for s in stop:
            try:
                s.video_stopped()
            except Exception as e:  # noqa: BLE001 - it is stopped below all the same
                self._loop_error("watchdog", e, s.cfg.id)
        if stop:
            await self._stop_cameras(stop)

    async def _restart_after_crash(self, delay: float) -> None:
        await asyncio.sleep(delay)
        async with self._config_lock:
            if self.worker is not None or self._stopping:
                return  # settings applied meanwhile (or the NVIDIA download) already started one
            try:
                self._start_worker()
            except Exception as e:  # noqa: BLE001 - e.g. no memory for a new process: try again later
                self._loop_error("vision worker restart", e)
                self._restart_delay = min(RESTART_MAX, max(RESTART_FIRST, 2 * self._restart_delay))
                self._background(self._restart_after_crash(self._restart_delay))

    async def _stop_cameras(self, sessions: list[CameraSession]) -> None:
        """Stop these cameras now, all at once: one that doesn't answer doesn't hold up the others."""
        results = await asyncio.gather(*(s.link.stop_now() for s in sessions), return_exceptions=True)
        for s, result in zip(sessions, results):
            if isinstance(result, BaseException):
                self._log_error("camera", f"stop failed: {result}", s.cfg.id)

    async def _close_links(self, sessions: list[CameraSession]) -> None:
        """Close these cameras' connections, each stopping its camera first, all at once: one that doesn't
        answer doesn't keep the others moving meanwhile."""
        for s in sessions:  # (they are still ticked meanwhile: a joystick move under way must not go on)
            try:
                s.halt()
            except Exception as e:  # noqa: BLE001 - closing stops it all the same
                self._log_error("camera", f"stopping before closing failed: {e!r}", s.cfg.id)
        results = await asyncio.gather(*(s.link.close() for s in sessions), return_exceptions=True)
        for s, result in zip(sessions, results):
            if isinstance(result, BaseException):
                self._log_error("camera", f"closing the connection failed: {result!r}", s.cfg.id)

    async def _retry_links(self) -> None:
        """Camera connections that couldn't be opened (camera off, name not resolvable yet, FreeD port
        taken) are tried again: after LINK_RETRY_FIRST s, then less and less often (LINK_RETRY_MAX)."""
        while True:
            await asyncio.sleep(min(1.0, LINK_RETRY_FIRST))
            for camera, entry in list(self._link_retry.items()):
                try:
                    await self._retry_link(camera, entry)
                except Exception as e:  # noqa: BLE001 - keep trying the others
                    self._loop_error("camera connection", e, camera)

    async def _retry_link(self, camera: str, entry: tuple[float, float, str]) -> None:
        due, delay, error = entry
        s = self.sessions.get(camera)
        if s is None:
            self._link_retry.pop(camera, None)
            return
        if time.monotonic() < due:
            return
        link = s.link
        try:
            await link.start()  # (only opens what is still missing: its loops reconnect VISCA by themselves)
        except Exception as e:  # noqa: BLE001 - still not there: later
            if self._link_retry.get(camera) is not entry:  # settings applied meanwhile
                return
            message, delay = str(e) or type(e).__name__, min(LINK_RETRY_MAX, 2 * delay)
            self._link_retry[camera] = (time.monotonic() + delay, delay, message)
            if message != error:
                self.log.event("camera", f"can't open camera connection: {message}", level="error", source=camera)
            return
        if self._link_retry.get(camera) is not entry or self.sessions.get(camera) is not s:
            await link.close()  # settings applied meanwhile: this connection isn't used any more
            return
        del self._link_retry[camera]
        self.log.event("camera", "camera connection opened", source=camera)

    def _connection_problems(self) -> list[Problem]:
        """Problem lights for the connections (the statistics add them once a second, with hysteresis): a
        camera not answering VISCA, FreeD stopped on a camera set up for it, vMix or the mixer not connected."""
        out = []
        try:
            for s in list(self.sessions.values()):
                cam, link = s.cfg, s.link
                if not cam.host:
                    continue  # not set up for control (yet)
                if not link.visca_ok:
                    why = link.last_error or self._link_retry.get(cam.id, (0.0, 0.0, ""))[2]
                    out.append(Problem("error", cam.id, "camera not answering VISCA" + (f": {why}" if why else "")))
                elif cam.freed_port and link.freed_age > FREED_QUIET:
                    out.append(Problem("warning", cam.id, FREED_MISSING.format(port=cam.freed_port)))
            vmix, mixer = self.inputs.vmix, self.inputs.mixer
            if vmix and not vmix.connected:
                out.append(Problem("warning", "vmix", f"vMix at {vmix.host} not connected, on-air tally unknown"
                                   + (f" ({vmix.error})" if vmix.error else "")))
            if mixer and not mixer.connected:
                out.append(Problem("warning", "mixer", f"mixer at {mixer.host} not connected: no levels arriving"
                                   + (f" ({mixer.error})" if mixer.error else "")))
        except Exception as e:  # noqa: BLE001 - the statistics must keep running
            self._loop_error("problem lights", e)
        return out

    def _loop_error(self, where: str, error: Exception, source: str = "") -> None:
        """An error in a loop that keeps running: logged, the same one at most every ERROR_LOG_EVERY s."""
        now, key = time.monotonic(), (where, source)
        if now - self._errors_logged.get(key, float("-inf")) < ERROR_LOG_EVERY:
            return
        self._errors_logged[key] = now
        self._log_error("app", f"unexpected error in the {where}: {error!r}", source)

    def _log_error(self, kind: str, message: str, source: str = "") -> None:
        try:
            self.log.event(kind, message, level="error", source=source)
        except Exception:  # noqa: BLE001 - the log itself may be what fails (disk full): carry on
            pass

    # --- operator commands -------------------------------------------------------------------

    async def command(self, cmd: dict) -> dict:
        if not isinstance(cmd, dict):
            return {"ok": False, "error": "a command must be a JSON object"}
        kind = cmd.get("type")
        if not isinstance(kind, str):
            return {"ok": False, "error": "the command has no type"}
        camera = cmd.get("camera", "")
        session = self.sessions.get(camera) if isinstance(camera, str) else None
        if kind == "stop_all":
            await self._stop_all()
            return {"ok": True}
        try:
            if kind == "gpu_libs_retry":  # "Download again" after a failed download of NVIDIA's libraries
                if self.gpu_libs:
                    self.gpu_libs.retry()
                return {"ok": True}
            if kind == "connections":  # vMix and mixer addresses: only those links restart
                changed = {}
                for key in ("vmix", "mixer"):  # both checked before either is changed
                    if key in cmd:
                        current = getattr(self.config, key)
                        changed[key] = type(current).model_validate({**current.model_dump(), **cmd[key]})
                for key, value in changed.items():
                    setattr(self.config, key, value)
                if self.config_path:
                    self.config.save(self.config_path)
                self.inputs.start()
                self.inputs.on_tally()
                self.log.event("settings", f"connections: vMix {self.config.vmix.host or 'off'}, "
                                           f"mixer {self.config.mixer.host or 'off'}")
                return {"ok": True}
            if kind == "audio_settings":  # audio-follow settings and mic mappings (validated, saved)
                data = {**self.config.audio.model_dump(), **cmd["settings"]}
                audio = AudioFollowConfig.model_validate(data)
                self.faces.unmap_mics(audio)  # (a page loaded before a face was deleted may still name it)
                self.config.audio = audio
                if not audio.enabled:  # audio-follow off: no microphone cue goes on
                    for s in self.sessions.values():
                        s.drop_cue()
                    self.inputs.follow.waiting.clear()  # nor waits for a free camera
                if self.config_path:
                    self.config.save(self.config_path)
                return {"ok": True, "audio": self.config.audio.model_dump()}
            if kind == "detection":  # Advanced mode: certainty thresholds
                values = {**self.config.detection.model_dump(), **cmd.get("settings", {})}
                self.config.detection = DetectionSettings.model_validate(values)  # validates the ranges
                if self.worker:
                    self.worker[1].put({"type": "tracker", "settings": self.config.detection.tracker_args()})
                if self.config_path:
                    self.config.save(self.config_path)
                self.log.event("settings", f"detection thresholds changed: {self.config.detection.model_dump()}")
                return {"ok": True, "detection": self.config.detection.model_dump()}
        except (ValueError, KeyError, TypeError) as e:  # bad values (pydantic errors are ValueErrors)
            return {"ok": False, "error": str(e) or type(e).__name__}
        if session is None:
            return {"ok": False, "error": "unknown camera"}
        try:
            reply = self._camera_command(session, kind, cmd)
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as e:  # bad values (also in a patch)
            reply = {"ok": False, "error": str(e)}
        reply["rev"] = session.settings_rev  # lets a page tell its own settings changes from others'
        return reply

    async def _stop_all(self) -> None:
        """STOP ALL, the operator's safety stop. On every camera: Auto Tracking off, pending moves and audio
        cues dropped, and audio-follow off, so the next microphone can't start it all again (the operator
        switches it back on); then every camera is stopped at once (one that doesn't answer doesn't hold
        up the others)."""
        sessions = list(self.sessions.values())
        if self._config_lock.locked():  # settings being applied: cameras still to be made keep it off too
            self._stopped_in_apply = True
            self._carry = {i: (False, *on_air) for i, (_, *on_air) in self._carry.items()}
        self.stop_calibrations()  # (each stops its camera; the stop below goes out as well)
        for s in sessions:
            s.move, s.cue, s.audio_follow = None, None, False
            try:
                s.set_tracking(False, "STOP ALL")
                s.halt()  # a joystick move too, at once (not ramped down)
            except Exception as e:  # noqa: BLE001 - it is stopped below all the same
                self._log_error("operator", f"STOP ALL: {e!r}", s.cfg.id)
        self.inputs.follow.waiting.clear()  # mics waiting for a free camera
        await self._stop_cameras(sessions)
        self.log.event("operator", "STOP ALL pressed: tracking and audio-follow off on every camera", level="warning")

    def _camera_command(self, session: CameraSession, kind: str, cmd: dict) -> dict:
        index = int(cmd.get("index", 0))
        if session.calibrating and kind not in WHILE_CALIBRATING and not kind.startswith("face_"):
            return {"ok": False, "error": f"{session.cfg.name} is being calibrated: it moves by itself until it is done"}
        if kind == "on_air":  # the manual on-air switch: true, false, or null to follow vMix
            session.set_on_air(None if cmd.get("on") is None else as_bool(cmd["on"]))
            return {"ok": True}
        if kind == "audio_follow":
            session.audio_follow = as_bool(cmd["on"])
            if not session.audio_follow:
                session.drop_cue()  # a microphone still waiting for its person doesn't pick them any more
            return {"ok": True}
        if kind == "vmix_input":  # which vMix input shows this camera (key or number; "" = none)
            session.cfg.vmix_input = str(cmd.get("input", ""))
            if self.config_path:
                self.config.save(self.config_path)
            self.inputs.on_tally()
            return {"ok": True}
        if kind.startswith("face_"):
            return self.faces.command(session, kind, cmd)
        if kind == "select":
            target, reason = session.select_at(float(cmd["x"]), float(cmd["y"]))
            return {"ok": True, "target": target, "message": reason}
        if kind == "clear_target":
            session.select_id(None)
        elif kind == "tracking":
            session.set_tracking(as_bool(cmd["on"]))
        elif kind == "manual":
            session.manual(int(cmd.get("pan", 0)), int(cmd.get("tilt", 0)), int(cmd.get("zoom", 0)))
        elif kind == "preset":
            session.recall_preset(int(cmd["number"]))
        elif kind == "preset_link":  # Camera Preset Link row: auto_tracking "", "on" or "off"; slot 0..4
            session.set_preset_link(int(cmd["number"]), str(cmd.get("auto_tracking", "")), int(cmd.get("slot", 0)))
        elif kind == "preset_links_reset":
            session.cfg.preset_links = {}
            session.settings_rev += 1
        elif kind == "slot":  # profile 1..5 (index 0..4)
            session.set_slot(index)
        elif kind == "slot_settings":  # partial profile change, live; kept after "save"
            slot = session.update_slot(cmd["settings"], cmd.get("slot"))  # (may change other values too)
            return {"ok": True, "problems": slot.problems(session.lens), "settings": slot.model_dump()}
        elif kind == "framing":  # composition values (older pages send these directly)
            keys = ("anchor_x", "anchor_y", "dead_zone_x", "dead_zone_y", "display_size", "auto_zoom", "target_height")
            session.update_slot({"composition": {k: cmd[k] for k in keys if k in cmd}})
        elif kind == "area":  # place (rect on the picture, 0..1) and/or switch an area on/off
            session.set_area(str(cmd["kind"]), index, cmd.get("rect"), cmd.get("enabled"))
            return {"ok": True, "problems": session.slot.problems(session.lens)}
        elif kind == "capture":  # "initial", a shooting range edge (left/right/...) or an area's view
            session.capture(str(cmd["what"]), index)
            return {"ok": True, "problems": session.slot.problems(session.lens)}
        elif kind == "view":  # "initial", a range edge, or an area kind with an index
            session.show(str(cmd["what"]), index)
        elif kind == "goto":  # pan/tilt/zoom sliders of the settings pages
            pose = session.require_pose()
            session.go_to_manually(View(set=True, pan=float(cmd.get("pan", pose.pan)), tilt=float(cmd.get("tilt", pose.tilt)),
                                        zoom=float(cmd.get("zoom", pose.zoom))), "manual position")
        elif kind == "click_center":
            session.click_center(float(cmd["x"]), float(cmd["y"]))
        elif kind == "initialize":  # "slot" (the selected profile) or "all"
            session.initialize("all" if cmd.get("scope") == "all" else "slot")
        elif kind == "loop":  # the loop between two shots: "set", "capture", "start", "stop"
            return self._loop_command(session, cmd)
        elif kind == "save":  # Save: changes made on the tracking screen are kept
            if self.config_path:
                self.config.save(self.config_path)
            self.log.event("settings", "tracking settings saved", source=session.cfg.id)
        else:
            return {"ok": False, "error": f"unknown command {kind}"}
        return {"ok": True}

    def _loop_command(self, session: CameraSession, cmd: dict) -> dict:
        action = cmd.get("action")
        if action == "set":  # settings (saved at once: they belong to the camera, not to a profile)
            session.loop_update(cmd["settings"])
            self._save_settings()
        elif action == "capture":  # point "a".."d": the view now, or a camera preset's view (preset 1..)
            session.loop_capture(str(cmd["point"]), int(cmd.get("preset", 0)))
        elif action == "clear":  # point "c" or "d"
            session.loop_clear(str(cmd["point"]))
            self._save_settings()
        elif action == "start":  # mode "loop" (until stopped), "forward" or "back" (once through; also "ab" / "ba")
            session.loop_start(str(cmd.get("mode", "loop")))
        elif action == "stop":
            session.loop_stop()
        elif action == "toggle":  # (Companion: one button)
            if session.loop:
                session.loop_stop()
            else:
                session.loop_start(str(cmd.get("mode", "loop")))
        else:
            return {"ok": False, "error": f"unknown loop action {action}"}
        return {"ok": True, "loop": session.loop_status(time.monotonic())}

    def _save_settings(self) -> None:
        """Save the settings now (a change that doesn't wait for Save); a failure goes to the log."""
        if not self.config_path:
            return
        try:
            self.config.save(self.config_path)
        except OSError as e:  # e.g. a full disk, or the file held open on Windows
            self._log_error("settings", f"can't save the settings: {e}")

    def slots(self, camera: str) -> dict:
        """The camera's profiles and preset actions, for the settings pages."""
        session = self.sessions[camera]
        cfg = session.cfg
        return {"active": cfg.active_slot, "rev": session.settings_rev,
                "slots": [s.model_dump() for s in cfg.slots],
                "preset_links": {str(k): v.model_dump() for k, v in cfg.preset_links.items()},
                "problems": [s.problems(session.lens) for s in cfg.slots]}

    def status(self) -> dict:
        cameras = []
        for s in self.sessions.values():
            st = s.status()
            src = st["source"] or {}
            dropped0, total0 = self.ndi_baseline.get(s.cfg.id, (0, 0))
            st["ndi_dropped"] = max(0, src.get("ndi_dropped", 0) - dropped0)  # since the last Reset
            st["ndi_total"] = max(0, src.get("ndi_total", 0) - total0)
            st.update(self.faces.camera_status(s.cfg.id))
            cameras.append(st)
        return {
            "engine": self.engine, "worker_alive": bool(self.worker and self.worker[0].is_alive()),
            "cameras": cameras,
            "stats": self.collector.latest,
            "problems": [p.__dict__ for p in self.collector.problems] + (self.gpu_libs.problems() if self.gpu_libs else []),
            "gpu_libs": self.gpu_libs.status() if self.gpu_libs else {"state": "not_needed"},
            "log_file": str(self.log.text_path),
            "hwtest_running": self.hwtest["running"],
            **self.inputs.status(),
            "audio_enabled": self.config.audio.enabled,
            "engine_building": self.engine_building,
            "engine_building_s": round(time.monotonic() - self.engine_building_since) if self.engine_building else 0,
            "performance": {"mode": self.config.performance_mode, "preset": self.active_preset().name,
                            "model": self.config.model_override or self.active_preset().model,
                            "imgsz": self.active_preset().imgsz},
        }

    def companion_status(self) -> dict:
        """For the Companion module (companion/): this program's version and a small status of each camera."""
        from trackxen.core.updates import current

        return {"app": "TrackXen", **current(), "cameras": [s.companion_status() for s in self.sessions.values()]}

    def reset_statistics(self) -> None:
        """Statistics page "Reset", like vMix: zero the counts that add up over time."""
        for s in self.sessions.values():
            src = s.source_stats or {}
            self.ndi_baseline[s.cfg.id] = (src.get("ndi_dropped", 0), src.get("ndi_total", 0))
            s.reset_counts()
        self.log.event("statistics", "statistics reset")

    async def discover(self) -> dict:
        """NDI sources (with BirdDog cameras behind them) and MR18 / X Air mixers on the network."""
        from trackxen.devices.birddog_rest import BirdDogRest
        from trackxen.devices.ndi_in import find_sources
        from trackxen.integrations import xair

        sources = await asyncio.to_thread(find_sources, 3.0)
        found = []
        for src in sources:
            entry = {"ndi": src.name, "host": "", "birddog": None}
            try:
                entry["host"] = await asyncio.to_thread(_resolve_host, src.host_name)
                async with BirdDogRest(entry["host"], timeout=1.0) as rest:
                    entry["birddog"] = await rest.about()
            except Exception:  # noqa: BLE001 - not resolvable or not a BirdDog: still list the source
                pass
            found.append(entry)
        mixers = [m.__dict__ for m in await xair.discover(timeout=1.5)]
        return {"ndi": found, "mixers": mixers}

    async def test_camera(self, cam: CameraConfig) -> dict:
        """Settings -> Cameras "Test camera": does it answer VISCA (and where does it point), and does its
        network stream play (size, codec, frame rate, decode time), or its NDI video arrive steadily (size, frame
        rate, arrival gaps p50 / p99 / max, dropped frames; at both NDI bandwidths)? Everything here is measured."""
        from trackxen.devices import visca
        from trackxen.vision.sources import StreamSource

        result: dict = {"visca": None, "video": None}
        if cam.host:
            client = visca.open_client(cam.host, cam.visca_port, cam.visca_transport, timeout=1.0)
            try:
                await client.connect()
                rtts = []
                for _ in range(5):  # a position inquiry each 100 ms, as without FreeD (sooner, a P400 answers slower)
                    pan, tilt = await client.pan_tilt_position()
                    rtts.append(client.last_rtt * 1000)
                    await asyncio.sleep(0.1)
                zoom = await client.zoom_position()
                rtt = sorted(rtts)[len(rtts) // 2]
                result["visca"] = {"ok": True, "rtt_ms": round(rtt, 1), "rtt_max_ms": round(max(rtts), 1),
                                   "pan": round(pan / cam.units_per_degree, 1),
                                   "tilt": round(tilt / (cam.tilt_units_per_degree or cam.units_per_degree), 1),
                                   "zoom": zoom}
            except (visca.ViscaError, OSError, ValueError) as e:
                result["visca"] = {"ok": False, "error": str(e) or type(e).__name__}
            finally:
                client.close()
        if cam.video == "stream" and cam.video_url:
            def play() -> dict:
                src = StreamSource(cam.video_url, cam.stream_transport, timeout=4.0)
                src.start()
                deadline = time.monotonic() + 8.0
                while time.monotonic() < deadline and src.frames_received < 45:
                    if src.last_error and not src.connected and time.monotonic() > deadline - 4.0:
                        break  # 4 seconds of failing to connect: report that
                    time.sleep(0.05)
                arrivals = list(src.arrivals)
                fps = (len(arrivals) - 1) / (arrivals[-1] - arrivals[0]) if len(arrivals) > 2 else 0.0
                src.stop()
                if not src.frames_received:
                    return {"ok": False, "error": src.last_error or "no picture within 8 seconds", "url": src.source_name}
                return {"ok": True, "url": src.source_name, "width": src.size[0], "height": src.size[1],
                        "codec": src.codec, "fps": round(fps, 1), "decode_ms": src.decode_ms,
                        "damaged": src.ndi_frames_dropped}

            result["video"] = await asyncio.to_thread(play)
        elif cam.video == "ndi" and cam.ndi:
            def receive() -> dict:
                from trackxen.devices.ndi_in import measure

                try:  # both: the tracking uses one of them (NDI low bandwidth in the camera's settings)
                    runs = [measure(cam.ndi, low, seconds=NDI_TEST_SECONDS) for low in (False, True)]
                except (LookupError, RuntimeError, OSError) as e:
                    return {"ok": False, "error": str(e) or type(e).__name__}
                return {"ok": True, "ndi": runs[0]["source"], "highest": runs[0], "lowest": runs[1]}

            result["video"] = await asyncio.to_thread(receive)
        return result

    # --- calibration (Settings -> Cameras: Calibrate speeds, Measure video delay) ----------------------------

    def start_calibration(self, camera: str, what: str, quick: bool = False, on_air_ok: bool = False) -> dict:
        """Start measuring a running camera's speed steps ("speeds") or video delay ("video_delay") in the
        background; progress and the result are in its status ("calibration"). The camera moves through part of its
        range: tracking, the loop and every move command are off meanwhile. A camera on air (vMix Program, or the
        On Air switch) is refused unless `on_air_ok` (the page asked the operator first)."""
        s = self.sessions.get(camera)
        if s is None:
            return {"ok": False, "error": "Save this camera first: calibration runs on the camera as it is running"}
        if what not in ("speeds", "video_delay"):
            return {"ok": False, "error": f"unknown calibration: {what}"}
        if s.calibrating:
            return {"ok": False, "error": "this camera is already being calibrated"}
        if not s.link.visca_ok:
            return {"ok": False, "error": "the camera doesn't answer VISCA"}
        if what == "video_delay" and s.cfg.video not in ("ndi", "stream"):
            return {"ok": False, "error": "the video delay is measured on NDI or network-stream video"}
        if s.on_air and not on_air_ok:
            return {"ok": False, "on_air": True, "error": f"{s.cfg.name} is on air: the calibration moves it"}
        s.set_tracking(False, "calibration")
        if s.loop:
            s.loop_stop("calibration")
        s.move, s.cue = None, None
        s.halt()
        s.calibrating = what
        s.calibration = {"what": what, "quick": quick, "state": "running", "lines": [], "result": None, "error": ""}
        self._calibrations[camera] = asyncio.ensure_future(self._calibrate(s, what, quick))
        self.log.event("calibration", f"{'quick ' if quick else ''}{what.replace('_', ' ')} calibration started"
                                      + (" while on air" if s.on_air else ""), source=camera)
        return {"ok": True}

    def stop_calibrations(self) -> None:
        """STOP ALL, a settings apply or closing: calibrations end at once (their cameras are stopped, not moved back)."""
        for task in self._calibrations.values():
            task.cancel()
        self._calibrations.clear()

    async def _calibrate(self, s: CameraSession, what: str, quick: bool) -> None:
        from trackxen.control.calibrate import Calibration, CalibrationError, FrameWatcher
        from trackxen.devices.visca import ViscaError

        state = s.calibration
        assert state is not None

        def progress(line: str) -> None:
            state["lines"] = [*state["lines"][-40:], line]

        source = watcher = None
        try:
            if what == "video_delay":
                from trackxen.vision.sources import open_source

                cfg = source_config(s.cfg)
                cfg.loop = False
                source = open_source(cfg)
                progress("Opening the video")
                await asyncio.to_thread(source.start, 8.0)
                watcher = FrameWatcher(source)
                watcher.start()
            async with Calibration(s.link, progress) as cal:
                if what == "speeds":
                    state["result"] = await cal.speeds(list(s.cfg.pan_speeds), list(s.cfg.tilt_speeds), quick)
                else:
                    state["result"] = await cal.video_delay(watcher)
            state["state"] = "done"
            self.log.event("calibration", f"{what.replace('_', ' ')} measured: {state['result']}", source=s.cfg.id)
        except asyncio.CancelledError:
            state["state"], state["error"] = "stopped", "stopped (the camera was stopped where it was)"
            self.log.event("calibration", "calibration stopped", level="warning", source=s.cfg.id)
        except (CalibrationError, ViscaError, OSError, LookupError, ValueError, RuntimeError) as e:
            state["state"], state["error"] = "failed", str(e) or type(e).__name__
            self.log.event("calibration", f"calibration failed: {state['error']}", level="warning", source=s.cfg.id)
        finally:
            if watcher:
                watcher.stop()
            if source:
                await asyncio.to_thread(source.stop)
            s.calibrating = None
            s.controller.hold()
            if self._calibrations.get(s.cfg.id) is asyncio.current_task():
                del self._calibrations[s.cfg.id]

    def run_hardware_test(self, cameras: int, fps: float, shared_with_vmix: bool, quick: bool) -> bool:
        """Start the hardware test in the background (progress lines appear in self.hwtest)."""
        if self.hwtest["running"]:
            return False
        if self.gpu_libs and self.gpu_libs.state in ("checking", "downloading", "failed"):
            why = (f"they couldn't be downloaded ({self.gpu_libs.error}). Use \"Download again now\" once this PC "
                   "is online" if self.gpu_libs.state == "failed" else "they are still being downloaded")
            self.hwtest = {"running": False, "report": None,
                           "lines": [f"The hardware test waits for NVIDIA's libraries: {why} "
                                     "(without them it would only measure the processor)."]}
            return False
        from trackxen.core import hwtest

        self.hwtest = {"running": True, "lines": [], "report": None}

        def progress(line: str) -> None:
            self.hwtest["lines"].append(line)

        def work() -> None:
            try:
                report = hwtest.run(self.models, cameras, fps, shared_with_vmix, tensorrt=not quick,
                                    cache_dir=engine_cache_dir(),
                                    progress=progress)
                report["text_file"] = str(hwtest.save(report, self.data / "hardware-tests"))
                self.hwtest["report"] = report
                self.log.event("hardware test", report["recommendation"]["mode"].upper() + " recommended")
            except Exception as e:  # noqa: BLE001 - show the failure in the UI
                progress(f"hardware test failed: {e}")
            finally:
                self.hwtest["running"] = False

        threading.Thread(target=work, name="hardware-test", daemon=True).start()
        self.log.event("hardware test", "started")
        return True
