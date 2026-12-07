<script lang="ts">
  import { onDestroy } from "svelte";
  import { live, type CameraStatus, type LoopPoint, type LoopPointName, type LoopRoute, type LoopSettings,
  } from "../lib/live.svelte";
  import { curvePath, ease, EASINGS, type Easing } from "../lib/easing";
  import { ui } from "../lib/ui.svelte";
  import NumberSlider from "../ui/NumberSlider.svelte";
  import Toggle from "../ui/Toggle.svelte";

  // The loop through two to four shots (engine: control/loop.py). The camera glides A -> B (-> C -> D) along an
  // eased path, pausing at each shot: back and forth (A B C D C B A ...) or round (A B C D A ...). The picture of
  // one round shows the curve, and a dot where the camera is on it.
  // Settings are sent a moment after the last change (a slider being dragged sends once) and saved at once.
  let { camera }: { camera: CameraStatus } = $props();
  let loop = $derived(camera.loop);
  let draft = $state<LoopSettings | null>(null); // local changes not yet confirmed by the engine
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Partial<LoopSettings> = {};
  let busy = $state("");
  let presetFor = $state<Record<LoopPointName, number>>({ a: 1, b: 2, c: 3, d: 4 });
  let s = $derived(draft ?? loop?.settings);
  const NAMES: LoopPointName[] = ["a", "b", "c", "d"];

  function change(patch: Partial<LoopSettings>) {
    if (!s) return;
    draft = { ...s, ...patch };
    pending = { ...pending, ...patch };
    clearTimeout(timer);
    timer = setTimeout(flush, 250);
  }

  async function flush() {
    const settings = pending;
    pending = {};
    const reply = await live.request({ type: "loop", camera: camera.id, action: "set", settings });
    if (!reply.ok) ui.notify(`Loop: ${reply.error}`);
    if (Object.keys(pending).length === 0) setTimeout(() => (draft = null), 400); // until the status has it
  }
  onDestroy(() => {
    if (Object.keys(pending).length) void flush();
  });

  async function act(action: string, extra: Record<string, unknown> = {}, label = action) {
    busy = label;
    const reply = await live.request({ type: "loop", camera: camera.id, action, ...extra });
    busy = "";
    if (!reply.ok) ui.notify(`Loop: ${reply.error}`);
  }

  const goTo = (p: LoopPoint) => live.request({ type: "goto", camera: camera.id, pan: p.pan, tilt: p.tilt, zoom: p.zoom });
  const deg = (v: number) => `${v.toFixed(1)}°`;
  const where = (p: LoopPoint, optional: boolean) =>
    p.set ? `${p.preset ? `Preset ${p.preset} · ` : ""}${deg(p.pan)}, ${deg(p.tilt)}` : optional ? "optional" : "not set";
  const up = (n: string) => n.toUpperCase();
  const running = $derived(!!loop?.running);
  // the shots in use: the ones set (while running: the ones the loop runs through)
  let names = $derived<LoopPointName[]>(running && loop?.points ? loop.points : s ? NAMES.filter((n) => s![n].set) : []);
  const ready = $derived(names.length >= 2);
  let route = $derived<LoopRoute>((running && loop?.route) || s?.route || "back_and_forth");
  let mode = $derived(running ? loop?.mode ?? "loop" : "loop");

  /** The shots in the order they are visited (indexes into `names`), as the engine's LoopPlan.order(). */
  function order(n: number, how: string, r: LoopRoute): number[] {
    const idx = Array.from({ length: n }, (_, i) => i);
    if (how === "back") return idx.reverse();
    if (how === "forward" || r === "round" || n === 2) return idx;
    return [...idx, ...idx.slice(1, -1).reverse()];
  }
  const ends = (back: boolean) => {
    const [first, last] = names.length >= 2 ? [up(names[0]), up(names[names.length - 1])] : ["A", "B"];
    return back ? `${last} → ${first}` : `${first} → ${last}`;
  };
  const routeText = (r: LoopRoute) => {
    const n = names.map(up);
    if (n.length < 2) return "";
    return r === "round" ? [...n, n[0]].join("→") : [...n, ...n.slice(0, -1).reverse()].join("→");
  };

  // --- the picture of one round: a pause at each shot and the eased moves between them ------------------------
  const W = 300, H = 96, PAD = 14, TOP = 10;
  let round = $derived(s ? { hold: s.hold, move: Math.max(s.duration, loop?.limits.fastest ?? 0) } : { hold: 0, move: 1 });
  let seq = $derived(order(Math.max(names.length, 2), mode, route));
  let wraps = $derived(mode === "loop"); // the round ends back at the first shot
  let slots = $derived(wraps ? seq.length : seq.length - 1); // moves in the picture
  let total = $derived(Math.max(0.001, slots * (round.hold + round.move) + (wraps ? 0 : round.hold)));
  const x = (t: number) => PAD + (t / total) * (W - 2 * PAD);
  const y = (i: number) => H - PAD - (i / Math.max(1, Math.max(names.length, 2) - 1)) * (H - PAD - TOP);
  const seg = (k: number) => {
    const t0 = k * (round.hold + round.move);
    return { t0, from: seq[k], to: seq[(k + 1) % seq.length] };
  };
  let path = $derived.by(() => {
    if (!s) return "";
    let d = `M${x(0)},${y(seq[0])}`;
    for (let k = 0; k < slots; k++) {
      const { t0, from, to } = seg(k);
      const m0 = x(t0 + round.hold), w = x(t0 + round.hold + round.move) - m0;
      const y0 = y(from), y1 = y(to);
      d += `L${m0},${y0}`;
      d += curvePath(s.easing, s.ease, m0, y0, w, y0 - y1).replace("M", "L");
    }
    if (!wraps) d += `L${x(total)},${y(seq[seq.length - 1])}`;
    return d;
  });

  // where the camera is on the picture, moved on between status updates for a smooth dot
  let got = $state({ at: performance.now(), progress: 0, hold: 0 });
  $effect(() => {
    got = { at: performance.now(), progress: loop?.progress ?? 0, hold: loop?.hold_left ?? 0 };
  });
  let clock = $state(performance.now());
  let frame = 0;
  const animate = () => {
    clock = performance.now();
    frame = requestAnimationFrame(animate);
  };
  $effect(() => {
    if (running) frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  });
  let dot = $derived.by(() => {
    if (!s || !loop?.running || loop.phase === "lead" || loop.step === undefined) return null;
    const since = (clock - got.at) / 1000;
    const k = loop.step % seq.length;
    const { t0, from, to } = seg(k);
    if (loop.phase === "hold") {
      const t = Math.max(0, round.hold - Math.max(0, got.hold - since));
      return { x: x(t0 + t), y: y(from) };
    }
    const u = Math.min(1, got.progress + since / (loop.length || round.move));
    const e = ease(s.easing, s.ease, u);
    return { x: x(t0 + round.hold + u * round.move), y: y(from) + e * (y(to) - y(from)) };
  });

  let statusText = $derived.by(() => {
    if (!loop?.running) return ready ? "Off" : "Set two shots";
    const pct = `${Math.round((loop.progress ?? 0) * 100)} %`;
    if (loop.phase === "lead") return `Going to ${up(loop.to ?? "")} first`;
    if (loop.phase === "hold") return `At ${up(loop.from ?? "")} · ${(loop.hold_left ?? 0).toFixed(1)} s`;
    return `${up(loop.from ?? "")} → ${up(loop.to ?? "")} · ${pct}`;
  });

  let speedHelp = $derived.by(() => {
    const l = loop?.limits;
    if (!l || l.fastest === null || !s) return "";
    const out = [`Fastest this camera can do: ${l.fastest} s.`];
    if (l.slowest_smooth !== null && s.duration > l.slowest_smooth)
      out.push(`Slower than ${l.slowest_smooth} s the camera can only move in small steps (its slowest speed).`);
    return out.join(" ");
  });

  // a tiny curve for each easing button
  const icon = (kind: Easing) => curvePath(kind, 0.55, 2, 18, 24, 16);
</script>

{#if s}
  <div class="loop">
    <div class="head">
      <h2 class="section">Loop</h2>
      <span class="badge" class:on={running}>{statusText}</span>
    </div>

    <svg viewBox="0 0 {W} {H}" class="round" role="img"
         aria-label="One round of the loop: {routeText(route) || 'set two shots'}, pausing at each shot">
      {#each Array.from({ length: Math.max(names.length, 2) }, (_, i) => i) as i}
        <line x1={PAD} x2={W - PAD} y1={y(i)} y2={y(i)} class="guide" />
        <text x="2" y={y(i) + 4} class="lbl">{up(names[i] ?? (i ? "b" : "a"))}</text>
      {/each}
      <path d={path} class="curve" class:live={running} />
      {#if dot}<circle cx={dot.x} cy={dot.y} r="5" class="dot" />{/if}
    </svg>
    <div class="go">
      {#if running}
        <button class="stop" onclick={() => act("stop")}>■ Stop</button>
      {:else}
        <button class="primary" disabled={!ready || !!busy} onclick={() => act("start", { mode: "loop" })}>▶ Start loop</button>
      {/if}
      <div class="once">
        <button disabled={!ready || running || !!busy} onclick={() => act("start", { mode: "forward" })}
                title="Once through the shots: {names.map(up).join(' → ')}">Once {ends(false)}</button>
        <button disabled={!ready || running || !!busy} onclick={() => act("start", { mode: "back" })}
                title="Once through the shots: {[...names].reverse().map(up).join(' → ')}">Once {ends(true)}</button>
      </div>
    </div>

    <h3 class="sub">Shots</h3>
    {#each NAMES as key}
      {@const p = s[key]}
      {@const optional = key === "c" || key === "d"}
      <div class="point" class:unset={!p.set}>
        <span class="name">{up(key)}</span>
        <span class="where mono dim">{where(p, optional)}</span>
        {#if optional && p.set}
          <button class="small" disabled={running} onclick={() => act("clear", { point: key }, `clear-${key}`)}
                  title="Leave shot {up(key)} out of the loop">Clear</button>
        {/if}
        <button class="small" disabled={!p.set || running} onclick={() => goTo(p)} title="Move the camera to this shot">Go to</button>
      </div>
      <div class="point-set">
        <button class="small" disabled={running} onclick={() => act("capture", { point: key }, `here-${key}`)}
                title="The camera's view now becomes shot {up(key)}">Set from view</button>
        <span class="or dim">or</span>
        <select bind:value={presetFor[key]} disabled={running} aria-label="Camera preset for shot {up(key)}">
          {#each Array.from({ length: 16 }, (_, i) => i + 1) as n}<option value={n}>Preset {n}</option>{/each}
        </select>
        <button class="small" disabled={running} onclick={() => act("capture", { point: key, preset: presetFor[key] }, `preset-${key}`)}
                title="The camera goes to the preset; its view there becomes shot {up(key)}">Set</button>
      </div>
    {/each}

    {#if names.length > 2}
      <span class="label">Route</span>
      <div class="routes" role="radiogroup" aria-label="Route">
        {#each [["back_and_forth", "Back and forth"], ["round", "Round"]] as [id, label]}
          <button class:on={s.route === id} role="radio" aria-checked={s.route === id} disabled={running}
                  onclick={() => change({ route: id as LoopRoute })}>
            <span>{label}</span><span class="mono small-text">{routeText(id as LoopRoute)}</span>
          </button>
        {/each}
      </div>
    {/if}

    <h3 class="sub">Motion</h3>
    <div class="easings" role="radiogroup" aria-label="Easing">
      {#each EASINGS as e}
        <button class:on={s.easing === e.id} role="radio" aria-checked={s.easing === e.id} title={e.help}
                onclick={() => change({ easing: e.id })}>
          <svg viewBox="0 0 28 20" aria-hidden="true"><path d={icon(e.id)} /></svg>
          <span>{e.label}</span>
        </button>
      {/each}
    </div>
    <p class="help">{EASINGS.find((e) => e.id === s.easing)?.help}.</p>

    <span class="label">Easing strength</span>
    <NumberSlider value={Math.round(s.ease * 100)} min={10} max={80} step={5} minLabel="gentle" maxLabel="strong"
                  disabled={s.easing === "linear"} onchange={(v) => change({ ease: v / 100 })} />

    <span class="label">Time per move (s)</span>
    <NumberSlider value={s.duration} min={1} max={120} step={0.5} digits={1} minLabel="1 s" maxLabel="2 min"
                  onchange={(v) => change({ duration: v })} />
    {#if speedHelp}<p class="help">{speedHelp}</p>{/if}
    {#if loop?.note}<p class="warn">{loop.note}</p>{/if}

    <span class="label">Pause at each shot (s)</span>
    <NumberSlider value={s.hold} min={0} max={30} step={0.5} digits={1} onchange={(v) => change({ hold: v })} />

    <div class="row"><span>Zoom too</span><Toggle checked={s.zoom} onchange={(on) => change({ zoom: on })} /></div>
    <p class="help">Off: the zoom stays as it is and only pan and tilt move.</p>

    <p class="hint">Auto tracking goes off while the loop runs. Moving the camera by hand, a preset, auto tracking or
      STOP ALL ends it; Stop slows it down softly. Changes work from the next move; adding or clearing a shot or
      changing the route stops the loop. Every move takes the same time, short or long.</p>
  </div>
{/if}

<style>
  .loop { display: flex; flex-direction: column; gap: 4px; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .head h2 { margin: 0; }
  .badge.on { background: var(--blue); color: #fff; }
  .round { width: 100%; height: auto; background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius);
           margin: 6px 0 2px; }
  .guide { stroke: var(--line); stroke-dasharray: 3 4; }
  .lbl { font-size: 10px; fill: var(--dim); }
  .curve { fill: none; stroke: var(--dim); stroke-width: 2; stroke-linejoin: round; }
  .curve.live { stroke: var(--accent); }
  .dot { fill: #fff; stroke: var(--accent); stroke-width: 3; }
  .sub { font-size: 11px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--dim);
         margin: 12px 0 2px; }
  .point { display: flex; align-items: center; gap: 8px; min-height: 32px; }
  .point .name { font-weight: 700; width: 16px; }
  .point .where { flex: 1; font-size: 12px; }
  .point.unset .name { color: var(--dim); }
  .point-set { display: flex; align-items: center; gap: 6px; margin: 0 0 6px 24px; }
  .point-set select { min-height: 28px; padding: 2px 6px; }
  .or { font-size: 12px; }
  .small { min-height: 28px; padding: 2px 10px; font-size: 12px; }
  .easings { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
  .easings button { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px 2px; font-size: 11px; }
  .easings svg { width: 28px; height: 20px; }
  .easings path { fill: none; stroke: currentColor; stroke-width: 2; }
  .easings button.on { color: #fff; }
  .label { font-size: 12px; color: var(--dim); margin-top: 8px; display: block; }
  .help { font-size: 12px; color: var(--dim); margin: 0 0 4px; }
  .row { display: flex; justify-content: space-between; align-items: center; min-height: 34px; gap: 8px; }
  .go { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 2px; }
  .go > button { min-height: 44px; font-size: 15px; }
  .stop { background: var(--red); color: #fff; border-color: transparent; }
  .once { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .routes { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
  .routes button { display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 6px 4px; font-size: 12px; }
  .routes button.on { color: #fff; }
  .small-text { font-size: 10px; opacity: 0.85; }
</style>
