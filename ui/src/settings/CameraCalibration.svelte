<script lang="ts">
  import { onDestroy } from "svelte";
  import { getJSON, postJSON, HttpError } from "../lib/live.svelte";

  // Measures this camera's own speed steps and video delay (engine: control/calibrate.py). The camera moves; its
  // result goes into the camera's settings here with "Use these values", and is kept with Save.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let { cam }: { cam: Record<string, any> } = $props();

  type Result = {
    pan_speeds?: number[]; tilt_speeds?: number[]; pan_dead?: boolean; tilt_dead?: boolean;
    pan_measured?: Record<string, number>; tilt_measured?: Record<string, number>;
    video_delay?: number; runs_ms?: number[]; spread_ms?: number;
  };
  type State = { what: string; quick: boolean; state: string; lines: string[]; result: Result | null; error: string };
  let info = $state<State | null>(null);
  let message = $state("");
  let used = $state(false);
  let timer: ReturnType<typeof setInterval> | undefined;

  const NAMES: Record<string, string> = { speeds: "Speed calibration", video_delay: "Video delay measurement" };

  async function poll() {
    try {
      const got = await getJSON<State | Record<string, never>>(`/api/calibration/${encodeURIComponent(cam.id)}`);
      info = "state" in got ? (got as State) : null;
    } catch {
      info = null;
    }
    if (info?.state !== "running") stopPolling();
  }

  function stopPolling() {
    if (timer) clearInterval(timer);
    timer = undefined;
  }
  onDestroy(stopPolling);

  async function start(what: string, quick = false) {
    const moves = what === "speeds"
      ? `${cam.name} turns to its left side (pan −75°) and drives right at each speed step, then tilts from −10° ` +
        `upwards, and comes back where it is now. ${quick ? "About half a minute." : "A few minutes."}`
      : `${cam.name} pans to and fro six times (a little, at speed step 10) and comes back. Point it at a scene ` +
        "with detail first, not a plain wall. About half a minute.";
    if (!confirm(`${moves}\n\nThe camera moves now. Start?`)) return;
    message = "";
    used = false;
    try {
      await post(what, quick, false);
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) {
        if (!confirm(`${cam.name} is ON AIR (vMix Program or the On Air switch). The calibration moves it on air. Start anyway?`)) return;
        try {
          await post(what, quick, true);
        } catch (e2) {
          message = detail(e2);
        }
      } else {
        message = detail(e);
      }
    }
  }

  async function post(what: string, quick: boolean, onAirOk: boolean) {
    await postJSON("/api/calibrate", { camera: cam.id, what, quick, on_air_ok: onAirOk });
    await poll();
    stopPolling();
    timer = setInterval(poll, 500);
  }

  function detail(e: unknown): string {
    if (e instanceof HttpError) {
      try {
        return JSON.parse(e.body).detail ?? e.message;
      } catch {
        return e.message;
      }
    }
    return String(e);
  }

  async function stop() {
    await postJSON("/api/calibrate/stop", { camera: cam.id });
    await poll();
  }

  function use() {
    const r = info?.result;
    if (!r) return;
    if (r.pan_speeds) cam.pan_speeds = [...r.pan_speeds];
    if (r.tilt_speeds) cam.tilt_speeds = [...r.tilt_speeds];
    if (r.video_delay !== undefined) cam.video_delay = r.video_delay;
    used = true;
  }

  const running = $derived(info?.state === "running");
  const table = (t?: number[]) => (t ?? []).map((v) => v.toFixed(2)).join(" ");
</script>

<div class="cal">
  <div class="buttons">
    <button onclick={() => start("speeds")} disabled={running || !cam.host}>Calibrate speeds</button>
    <button onclick={() => start("speeds", true)} disabled={running || !cam.host}>Quick speed check</button>
    <button onclick={() => start("video_delay")} disabled={running || !cam.host || !["ndi", "stream"].includes(cam.video ?? "ndi")}>
      Measure video delay
    </button>
    {#if running}<button class="stop" onclick={stop}>Stop</button>{/if}
  </div>
  <p class="dim small">The camera moves while it is measured (not while it is on air), and comes back where it was.
    Runs on the camera as it was last saved. STOP ALL ends it at once.</p>
  {#if message}<p class="error">{message}</p>{/if}
  {#if info}
    <div class="box">
      <strong>{NAMES[info.what] ?? info.what}{info.quick ? " (quick)" : ""}:</strong>
      {info.state === "running" ? "running…" : info.state === "done" ? "done" : info.state === "stopped" ? "stopped" : "failed"}
      {#if info.error}<div class="error">{info.error}</div>{/if}
      {#if info.state === "running" && info.lines.length}<div class="dim">{info.lines[info.lines.length - 1]}</div>{/if}
      {#if info.state === "done" && info.result}
        {#if info.result.pan_speeds}
          <div>Pan °/s: {table(info.result.pan_speeds)}{info.result.pan_dead ? " (step 1 doesn't move it)" : ""}</div>
          <div>Tilt °/s: {table(info.result.tilt_speeds)}{info.result.tilt_dead ? " (step 1 doesn't move it)" : ""}</div>
          <div class="dim">Now: pan {table(cam.pan_speeds)}; tilt {table(cam.tilt_speeds)}</div>
        {/if}
        {#if info.result.video_delay !== undefined}
          <div>Video delay {info.result.video_delay.toFixed(3)} s (runs {info.result.runs_ms?.join(", ")} ms, spread
            {info.result.spread_ms} ms). Now: {cam.video_delay} s</div>
        {/if}
        <button onclick={use} disabled={used}>{used ? "Used: press Save to keep" : "Use these values"}</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .cal { margin-top: 8px; }
  .buttons { display: flex; gap: 8px; flex-wrap: wrap; }
  .box { font-size: 13px; margin-top: 6px; display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
  .small { font-size: 12px; margin: 4px 0 0; }
  .error { color: var(--red); }
</style>
