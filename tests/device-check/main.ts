import { describeReach, type DelayResult } from './analysis';
import { Bench, listMics, sleep, type MicChoice } from './audio';
import { CASES } from './cases';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STORE = 'awnn-device-check';
const PER_ROUND = 3;

interface Run { delayMs: number | null; spreadMs: number; heard: number; level: number; claimed: number; atS: number; round: number }
interface Result {
  kind: 'self-check' | 'full' | 'delay' | 'stability';
  at: string;
  output: string;
  setup: string;
  when: string;
  mic?: string;
  processing?: boolean;
  settings?: Awaited<ReturnType<Bench['openMic']>>;
  contextRate?: number;
  claims?: { output: number; base: number };
  claimsWithMic?: { output: number; base: number };
  soundWithMic?: string;
  taps?: { phone: number; headphones: number | null };
  heldAgainst?: string;
  runs?: Run[];
  tones?: number[];
  checks?: { name: string; ok: boolean; detail: string }[];
  stoppedBy?: string;
}

/* ── Saved answers and results ───────────────────────── */

const saved: { results: Result[]; fields: Record<string, string> } = (() => {
  try { return { results: [], fields: {}, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') }; } catch { return { results: [], fields: {} }; }
})();
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* private mode: keep going */ } };

const field = (id: string) => $<HTMLInputElement>(id);
for (const id of ['output', 'setup', 'volume', 'note']) {
  if (saved.fields[id]) field(id).value = saved.fields[id];
  field(id).addEventListener('input', () => { saved.fields[id] = field(id).value; save(); showVolume(); });
}
const volume = () => Number(field('volume').value);
function showVolume() { $('volume-text').textContent = `${Math.round(volume() * 100)}%`; }
showVolume();

const begin = (kind: Result['kind']): Result => ({ kind, at: new Date().toISOString(), output: field('output').value, setup: field('setup').value, when: field('when').value });

/* ── Full-screen steps ───────────────────────────────── */

let stopper = new AbortController();
let busy = false;

/** Shows a step. With `answers`, waits for one and returns it. */
function step(title: string, text = '', answers: string[] = []): Promise<string> {
  if (stopper.signal.aborted) return Promise.reject(new Error('stopped'));
  $('step-title').textContent = title;
  $('step-text').textContent = text;
  const box = $('step-buttons');
  box.replaceChildren();
  if (!$<HTMLDialogElement>('step').open) $<HTMLDialogElement>('step').showModal();
  return new Promise((resolve, reject) => {
    for (const answer of answers) {
      const b = document.createElement('button');
      b.textContent = answer;
      b.onclick = () => resolve(answer);
      box.append(b);
    }
    const stop = document.createElement('button');
    stop.className = 'plain';
    stop.textContent = 'Stop';
    stop.onclick = () => { stopper.abort(); reject(new Error('stopped')); };
    box.append(stop);
  });
}
/** Shows a step without waiting for it. Its Stop button works through the signal. */
function show(title: string, text = '') { step(title, text).catch(() => undefined); }
$('step').addEventListener('cancel', (e) => e.preventDefault()); // Android's back button

/** Runs one guided test; whatever was measured before a stop or an error is kept. */
async function guided(result: Result, body: (signal: AbortSignal, bench: Bench) => Promise<void>) {
  if (busy) return;
  busy = true;
  stopper = new AbortController();
  let bench: Bench | null = null;
  let lock: { release(): Promise<void> } | null = null;
  try {
    bench = await Bench.open();
    lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').catch(() => null) ?? null;
    await body(stopper.signal, bench);
  } catch (e) {
    result.stoppedBy = e instanceof Error ? `${e.name === 'Error' ? '' : `${e.name}: `}${e.message}` : String(e);
  } finally {
    await bench?.close();
    await lock?.release().catch(() => undefined);
    $<HTMLDialogElement>('step').close();
    busy = false;
    if (result.stoppedBy !== 'stopped' || result.runs?.length || result.soundWithMic) { saved.results.unshift(result); save(); }
    showResults();
    if (result.stoppedBy !== 'stopped') $('results').scrollIntoView({ behavior: 'smooth' });
  }
}

/* ── Measuring ───────────────────────────────────────── */

async function measure(bench: Bench, signal: AbortSignal, runs: Run[], round: number, t0: number, title: string): Promise<DelayResult> {
  const last = runs.filter((r) => r.delayMs !== null).pop();
  show(title, `${last ? `Last: ${last.delayMs!.toFixed(1)} ms` : 'Keep still and quiet…'}`);
  const r = await Promise.race([bench.delay(volume()), sleep(20000, signal) as Promise<never>]);
  if (signal.aborted) throw new Error('stopped');
  runs.push({ delayMs: r.ok ? Number(r.delayMs.toFixed(2)) : null, spreadMs: Number(r.spreadMs.toFixed(2)), heard: r.heard, level: Number(r.level.toFixed(4)), claimed: bench.claims().output, atS: Math.round((performance.now() - t0) / 1000), round });
  return r;
}

const onHead = () => !/speaker/i.test(field('output').value);

async function holdStill(against: string) {
  await step(
    onHead() ? `Hold ${/earbud/i.test(field('output').value) ? 'an earbud' : 'one side of the headphones'} against ${against}` : 'Put the device down in a quiet place',
    `${onHead() ? 'Not in your ear: the sounds can be loud. The side that plays must touch the microphone.\n\n' : ''}You will hear a tone and some chirps, several times.`,
    ['Ready'],
  );
}

/** First try; if nothing is heard, lets the person fix it instead of recording a failure. */
async function firstContact(bench: Bench, signal: AbortSignal, t0: number) {
  for (;;) {
    const tries: Run[] = [];
    const r = await measure(bench, signal, tries, 0, t0, 'Listening…');
    if (r.ok) return true;
    const loud = tries[0].level > 0.98, quiet = tries[0].level < 0.01;
    const answer = await step('The microphone did not hear the chirps', loud
      ? 'It was too loud and distorted. Move a little away, or lower the volume.'
      : quiet ? 'It was almost silent. Move closer, or raise the volume.' : 'It heard something, but not the chirps. Try another spot, closer to the microphone.', ['Try again', 'Louder, and try again', 'Give up']);
    if (answer === 'Give up') return false;
    if (answer.startsWith('Louder')) { field('volume').value = String(Math.min(0.9, volume() + 0.2)); showVolume(); }
  }
}

async function delayRounds(bench: Bench, signal: AbortSignal, choice: MicChoice, result: Result, t0: number) {
  result.runs = [];
  if (!(await firstContact(bench, signal, t0))) return;
  for (let round = 1; round <= 2; round++) {
    // AWNN closes the microphone when idle: does the delay survive that?
    if (round === 2) { show('Reopening the microphone…', 'Keep holding it.'); await bench.openMic(choice); await sleep(1500, signal); }
    for (let i = 1; i <= PER_ROUND; i++) await measure(bench, signal, result.runs, round, t0, `Measuring ${(round - 1) * PER_ROUND + i} of ${2 * PER_ROUND}`);
  }
}

function describeChoice(choice: MicChoice) { return { mic: choice.label, processing: choice.processing }; }

async function fullTest(choice: MicChoice) {
  const result: Result = { ...begin('full'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    if (onHead()) {
      await step('Put your headphones on', 'You will hear a plain tone and a short tune, twice. Listen to how it sounds, above all the cymbals.', ['Play it']);
    } else await step('Listen to a short tune', 'You will hear a plain tone and then the tune, twice. Notice how the tune sounds, above all the cymbals.', ['Play it']);
    show('First time', 'The microphone is off.');
    await bench.music(volume(), signal);
    result.claims = bench.claims();
    show('Opening the microphone…', 'Allow it if the browser asks.');
    result.settings = await bench.openMic(choice);
    await sleep(1500, signal);
    show('Second time', 'The microphone is on.');
    await bench.music(volume(), signal);
    result.claimsWithMic = bench.claims();
    result.soundWithMic = await step('How was the second time?', '', ['The same', 'Worse, like a phone call', 'It came from the phone instead', 'I heard nothing', 'Different in another way']);

    let against = 'the microphone';
    if (onHead()) {
      await step('Which microphone is on?', 'When you press Start, tap the phone itself with a fingernail, near its bottom edge, for 3 seconds.\n\nKeep the headphones still.', ['Start']);
      show('Tap the phone now', 'Tap, tap, tap…');
      const phone = await bench.listen(3.5);
      const next = await step('Now the headphones', 'When you press Start, tap them with a fingernail, where their microphone is, for 3 seconds.\n\nKeep the phone still.', ['Start', 'They have no microphone']);
      let headphones: number | null = null;
      if (next === 'Start') { show('Tap the headphones now', 'Tap, tap, tap…'); headphones = await bench.listen(3.5); }
      result.taps = { phone: Number(phone.toFixed(4)), headphones: headphones === null ? null : Number(headphones.toFixed(4)) };
      const used = micUsed(result);
      against = used === 'headphones' ? "the headphones' own microphone" : "the phone's microphone";
      if (used === 'unclear') against = `${against} (usually at the bottom edge)`;
      result.heldAgainst = against;
    }
    await holdStill(against);
    await delayRounds(bench, signal, choice, result, performance.now());
    const good = result.runs?.filter((r) => r.delayMs !== null) ?? [];
    if (good.length) {
      show('Last one', 'Eight tones, low to high. Keep holding it.');
      result.tones = await bench.tones(volume(), good[good.length - 1].delayMs!);
    }
  });
}

async function delayOnly(choice: MicChoice) {
  const result: Result = { ...begin('delay'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    result.claims = bench.claims();
    result.settings = await bench.openMic(choice);
    await holdStill('the same microphone as before');
    await delayRounds(bench, signal, choice, result, performance.now());
    result.claimsWithMic = bench.claims();
  });
}

async function stability(choice: MicChoice) {
  const result: Result = { ...begin('stability'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    result.claims = bench.claims();
    result.settings = await bench.openMic(choice);
    await holdStill('the same microphone as before, resting on a table if you can');
    const t0 = performance.now();
    result.runs = [];
    if (!(await firstContact(bench, signal, t0))) return;
    const TIMES = 12;
    for (let i = 1; i <= TIMES; i++) {
      await measure(bench, signal, result.runs, 1, t0, `Measuring ${i} of ${TIMES}`);
      if (i < TIMES) { show(`${i} of ${TIMES} done`, 'Waiting for the next one. Keep it in place.'); await sleep(10000, signal); }
    }
    result.claimsWithMic = bench.claims();
  });
}

/* ── Self-check ──────────────────────────────────────── */

async function selfCheck() {
  if (busy) return;
  busy = true;
  const button = $<HTMLButtonElement>('self');
  button.disabled = true;
  const list = $('self-list');
  list.replaceChildren();
  const result: Result = { ...begin('self-check'), checks: [] };
  const check = async (name: string, run: () => unknown) => {
    const li = document.createElement('li');
    li.textContent = `${name}…`;
    list.append(li);
    await sleep(20); // let it draw
    const t = performance.now();
    let ok = true, detail = '';
    try { const r = await run(); if (typeof r === 'string') detail = r; } catch (e) { ok = false; detail = e instanceof Error ? e.message : String(e); }
    li.className = ok ? 'ok' : 'bad';
    li.textContent = name + (detail ? `: ${detail}` : '');
    result.checks!.push({ name, ok, detail: `${detail}${detail ? ', ' : ''}${Math.round(performance.now() - t)} ms` });
  };
  let bench: Bench | null = null;
  try {
    await check('audio starts', async () => { bench = await Bench.open(); result.contextRate = bench.ctx.sampleRate; return `${bench.ctx.sampleRate / 1000} kHz`; });
    if (bench) {
      const b: Bench = bench;
      await check('audio engine plays and records on the exact sample', async () => {
        for (let i = 0; i < 2; i++) {
          const r = await b.delay(0.3, true);
          if (!r.ok || Math.abs(r.delayMs) > 0.05) throw new Error(r.ok ? `${r.delayMs.toFixed(2)} ms off` : 'sound lost');
        }
      });
      await check('audio clock keeps pace with the system clock', async () => {
        const ms = await b.clockDrift(5);
        if (Math.abs(ms) > 60) throw new Error(`${ms.toFixed(0)} ms apart after 5 s`);
        return `${ms.toFixed(0)} ms apart after 5 s`;
      });
      result.claims = b.claims();
      await check('browser reports an output latency', () => {
        if (!result.claims!.output) throw new Error('it reports none, so AWNN has to guess');
        return `${result.claims!.output} ms`;
      });
    }
    await check('browser can list microphones', () => { if (!navigator.mediaDevices?.enumerateDevices) throw new Error('not available (needs https)'); });
    for (const c of CASES) await check(c.name, c.run);
  } finally {
    await (bench as Bench | null)?.close();
    button.disabled = false;
    busy = false;
  }
  saved.results.unshift(result);
  save();
  showResults();
}

/* ── Results ─────────────────────────────────────────── */

function micUsed(r: Result): 'phone' | 'headphones' | 'unclear' {
  if (!r.taps) return 'unclear';
  const { phone, headphones } = r.taps;
  if (headphones === null) return phone > 0.02 ? 'phone' : 'unclear';
  if (Math.max(phone, headphones) < 0.02) return 'unclear';
  return phone > 2 * headphones ? 'phone' : headphones > 2 * phone ? 'headphones' : 'unclear';
}

function summary(r: Result): string {
  const lines: string[] = [];
  const names = { 'self-check': 'Self-check', full: 'Full test', delay: 'Delay only', stability: 'Stability' };
  lines.push(`${names[r.kind]} · ${new Date(r.at).toLocaleString()} · ${r.when}`);
  lines.push([r.output, r.setup].filter(Boolean).join(', '));
  if (r.checks) {
    const bad = r.checks.filter((c) => !c.ok);
    lines.push(bad.length ? `${bad.length} of ${r.checks.length} failed:` : `All ${r.checks.length} checks passed`);
    for (const c of bad) lines.push(`✗ ${c.name}: ${c.detail}`);
  }
  if (r.mic) lines.push(`Asked for: ${r.mic}, echo cancellation ${r.processing ? 'on' : 'off'}`);
  if (r.settings) lines.push(`Got: ${r.settings.label || 'no name'}, ${r.settings.sampleRate ?? '?'} Hz, echo cancellation ${r.settings.echoCancellation === undefined ? 'unknown' : r.settings.echoCancellation ? 'on' : 'off'}`);
  if (r.taps) lines.push(`Microphone really used: ${micUsed(r)} (phone ${r.taps.phone}, headphones ${r.taps.headphones ?? 'none'})`);
  if (r.soundWithMic) lines.push(`Sound with the microphone on: ${r.soundWithMic.toLowerCase()}`);
  if (r.runs) {
    const good = r.runs.filter((x) => x.delayMs !== null);
    if (!good.length) lines.push('Delay: could not be measured');
    else {
      const values = good.map((x) => x.delayMs!).sort((a, b) => a - b);
      lines.push(`Delay: ${values[values.length >> 1].toFixed(1)} ms, from ${values[0].toFixed(1)} to ${values[values.length - 1].toFixed(1)} (${good.length} of ${r.runs.length} measured)`);
      for (const round of [...new Set(r.runs.map((x) => x.round))]) {
        lines.push(`  ${r.kind === 'stability' ? 'In order' : round === 1 ? 'Microphone opened' : 'Opened again'}: ${r.runs.filter((x) => x.round === round).map((x) => x.delayMs?.toFixed(1) ?? '–').join(', ')}`);
      }
    }
  }
  const claim = r.claimsWithMic ?? r.claims;
  if (claim && r.mic) lines.push(`Browser says: output ${claim.output} ms, base ${claim.base} ms`);
  if (r.tones) lines.push(`Tones: ${describeReach(r.tones)}`);
  if (r.stoppedBy) lines.push(`Ended early: ${r.stoppedBy}`);
  return lines.join('\n');
}

function showResults() {
  $('results').replaceChildren(...saved.results.map((r) => {
    const div = document.createElement('div');
    div.className = 'result';
    div.textContent = summary(r);
    return div;
  }));
  $('empty').hidden = saved.results.length > 0;
  $('send-box').hidden = saved.results.length === 0;
}

const report = () => ({ page: 'device-check', version: 1, sentAt: new Date().toISOString(), userAgent: navigator.userAgent, note: field('note').value, results: saved.results });

$('copy').onclick = async () => {
  const text = `${saved.results.map(summary).join('\n\n')}\n\n${field('note').value}\n${JSON.stringify(report())}`;
  try { await navigator.clipboard.writeText(text); $('sent').textContent = 'Copied.'; } catch { $('sent').textContent = 'Copying is blocked here. Use the link instead.'; }
};
$('upload').onclick = async () => {
  const button = $<HTMLButtonElement>('upload');
  button.disabled = true;
  $('sent').textContent = 'Uploading…';
  try {
    const res = await fetch('/api/upload-debug-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report()) });
    const data = await res.json() as { url?: string; error?: string };
    if (!data.url) throw new Error(data.error ?? `error ${res.status}`);
    const a = document.createElement('a');
    a.href = a.textContent = data.url;
    $('sent').replaceChildren(a);
  } catch (e) {
    $('sent').textContent = `Upload failed (${e instanceof Error ? e.message : e}). Use Copy results instead.`;
  } finally { button.disabled = false; }
};
$('clear').onclick = () => {
  if (!confirm('Delete all results on this device?')) return;
  saved.results = [];
  save();
  showResults();
};

/* ── Microphone list ─────────────────────────────────── */

let mics: MediaDeviceInfo[] | null = null;

function showMics() {
  if (!mics) return;
  $('processed-row').hidden = false;
  const modes = field('processed').checked ? [false, true] : [false];
  const choices = modes.flatMap((processing): MicChoice[] => [
    { label: 'Chosen by the browser (AWNN today)', processing },
    ...mics!.map((m, i) => ({ deviceId: m.deviceId, label: m.label || `Microphone ${i + 1}`, processing })),
  ]);
  $('mics').replaceChildren(...choices.map((choice) => {
    const div = document.createElement('div');
    div.className = 'mic';
    const name = document.createElement('b');
    name.textContent = choice.label;
    const mode = document.createElement('p');
    mode.textContent = `Echo cancellation ${choice.processing ? 'on' : 'off'}`;
    const row = document.createElement('div');
    row.className = 'row';
    const add = (text: string, run: (c: MicChoice) => Promise<void>, plain: boolean) => {
      const b = document.createElement('button');
      b.textContent = text;
      if (plain) b.className = 'plain';
      b.onclick = () => void run(choice);
      row.append(b);
    };
    add('Full test', fullTest, false);
    add('Delay only', delayOnly, true);
    add('Stability', stability, true);
    div.append(name, mode, row);
    return div;
  }));
}

$('find').onclick = async () => {
  if (busy) return;
  try { mics = await listMics(); showMics(); $('find').textContent = 'Look again'; } catch (e) {
    const p = document.createElement('p');
    p.className = 'warn';
    p.textContent = `No microphone: ${e instanceof Error ? e.message : e}. Allow it in the browser's site settings and try again.`;
    $('mics').replaceChildren(p);
  }
};
field('processed').onchange = showMics;
// Earbuds that connect or disconnect change the list. Never during a test.
navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  if (busy || !mics) return;
  const all = await navigator.mediaDevices.enumerateDevices();
  mics = all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  showMics();
});
$('self').onclick = () => void selfCheck();
showResults();
