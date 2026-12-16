import { describeReach, micFromTaps, type DelayResult, type Taps } from '../src/analysis';
import { Bench, listMics, sleep, type MicChoice } from '../src/audio';
import { boxTest, SURE, type BoxResult } from '../src/box-test';
import { CASES } from '../src/cases';
import { ALL_BANDS, BANDS } from '../src/coded';
import { afterConnection, largestChange, RESTART_STEPS, type Hints, restartTest, type RestartReading, type RestartSource } from '../src/restart-test';
import { currentSetup, describeMic, realDefault } from '../src/setup';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STORE = 'awnn-device-check';
/** Goes into every report, and is shown on the page. Raise it when a test changes. */
const VERSION = 11;
const PER_ROUND = 3;
/** What was done before each round of delays. */
const ROUNDS = ['Microphone opened', 'Connection rebuilt, microphone left open', 'Microphone reopened', 'Microphone opened as AWNN does it'];

interface Run { delayMs: number | null; spreadMs: number; heard: number; level: number; match: number; claimed: number; atS: number; round: number }
interface Result {
  kind: 'self-check' | 'identify' | 'restart' | 'box' | 'full' | 'delay' | 'stability';
  at: string;
  output: string;
  setup: string;
  when: string;
  /** What AWNN would file a calibration under. `id` is a short form of the key, to compare results. */
  identity?: { id: string; name: string; typeOnly: boolean };
  /** Reported output latency once capture has run for a while: middle, lowest, highest. A hint, never a result. */
  figure?: { middle: number; low: number; high: number; all: number[] };
  mic?: string;
  processing?: boolean;
  settings?: Awaited<ReturnType<Bench['openMic']>>;
  contextRate?: number;
  claims?: { output: number; base: number };
  claimsWithMic?: { output: number; base: number };
  soundWithMic?: string;
  /** Everything the browser offered at that moment. */
  offered?: string[];
  /** Output latency the browser claims, over time: [seconds since opening the microphone, ms]. */
  claimTrace?: [number, number][];
  taps?: Taps;
  /** Set when the microphone opened but heard nothing. */
  silent?: boolean;
  /** Best level found while looking for the right spot, dB above the quiet. */
  spotDb?: number;
  /** Attempts in which the chirps were not heard. */
  misses?: Run[];
  heldAgainst?: string;
  runs?: Run[];
  /** Set since the connection step was added; before, round 2 was "reopened". */
  rounds?: { name: string; hints: Hints }[];
  box?: BoxResult;
  restarts?: RestartReading[];
  tones?: number[];
  checks?: { name: string; ok: boolean; detail: string }[];
  stoppedBy?: string;
  note?: string;
}

/* ── Saved answers and results ───────────────────────── */

const saved: { results: Result[]; fields: Record<string, string> } = (() => {
  try { return { results: [], fields: {}, ...JSON.parse(localStorage.getItem(STORE) ?? '{}') }; } catch { return { results: [], fields: {} }; }
})();
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch { /* private mode: keep going */ } };

const field = (id: string) => $<HTMLInputElement>(id);
delete saved.fields.note; // (Past: kept between visits, so an old note went out with new results.)
for (const id of ['output', 'setup', 'volume']) {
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
    $('meter').hidden = true;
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
    if (result.mic) result.offered = await navigator.mediaDevices.enumerateDevices().then((all) => all.filter((d) => d.kind === 'audioinput').map((d) => d.label), () => undefined);
    await bench?.close();
    await lock?.release().catch(() => undefined);
    $<HTMLDialogElement>('step').close();
    busy = false;
    if (result.stoppedBy !== 'stopped' || result.box || result.restarts?.length || result.figure || result.runs?.length || result.misses?.length || result.soundWithMic) { saved.results.unshift(result); save(); }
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
  runs.push({ delayMs: r.ok ? Number(r.delayMs.toFixed(2)) : null, spreadMs: Number(r.spreadMs.toFixed(2)), heard: r.heard, level: Number(r.level.toFixed(5)), match: Number(r.match.toFixed(2)), claimed: bench.claims().output, atS: Math.round((performance.now() - t0) / 1000), round });
  return r;
}

const onHead = () => !/speaker/i.test(field('output').value);

/** Guides the sound to the microphone with a live level, instead of hoping for the best. */
async function holdStill(against: string, bench: Bench, signal: AbortSignal, result: Result) {
  const worn = onHead();
  const title = worn ? `Hold ${/earbud/i.test(field('output').value) ? 'an earbud' : 'one side of the headphones'} against ${against}` : 'Put the device down in a quiet place';
  await step(title, `${worn ? 'Not in your ear: the sounds can be loud.\n\n' : ''}Next you will hear a steady hiss. Be quiet for the first second, then move slowly until the bar is as long as possible.`, ['Start the hiss']);
  show('Quiet, please…');
  const meter = await bench.meter(volume(), signal);
  let best = -99;
  const timer = setInterval(() => {
    const db = Math.max(0, meter.read());
    best = Math.max(best, db);
    $('meter').hidden = false;
    $('meter').className = db >= 12 ? 'good' : '';
    $('meter').querySelector('i')!.style.width = `${Math.min(100, db * 2.5)}%`;
    $('meter').querySelector('p')!.textContent = db >= 12 ? 'Good. Stay there.' : db >= 5 ? 'It hears it, but faintly.' : 'It does not hear it yet.';
  }, 100);
  try {
    while ((await step(title, 'Move slowly until the bar is green and as long as possible. Try other spots along the edges too: phones often have several holes.', ['Measure here', 'Louder'])) === 'Louder') {
      field('volume').value = String(Math.min(0.9, volume() + 0.15));
      showVolume();
      meter.setVolume(volume());
    }
  } finally {
    clearInterval(timer);
    meter.stop();
    result.spotDb = Math.round(best);
  }
  show('Hold it there', 'A tone and some chirps will play, several times.');
  await sleep(800, signal);
}

/** First try; if nothing is heard, goes back to finding the spot. Every miss is kept. */
async function firstContact(bench: Bench, signal: AbortSignal, t0: number, against: string, result: Result) {
  result.misses = [];
  for (;;) {
    const tries: Run[] = [];
    const r = await measure(bench, signal, tries, 0, t0, 'Listening…');
    if (r.ok) return true;
    result.misses.push(...tries);
    const answer = await step('The microphone did not hear the chirps', tries[0].level > 0.98
      ? 'It was too loud and distorted. Lower the volume or move away a little.'
      : 'Let us find a better spot. If the bar never turns green, this microphone may be somewhere else: that is worth knowing too.', ['Find a better spot', 'Skip the delay']);
    if (answer === 'Skip the delay') return false;
    await holdStill(against, bench, signal, result);
  }
}

async function delayRounds(bench: Bench, signal: AbortSignal, choice: MicChoice, result: Result, t0: number, against: string) {
  result.runs = [];
  if (!(await firstContact(bench, signal, t0, against, result))) return;
  result.rounds = [];
  for (const [index, name] of ROUNDS.entries()) {
    if (index > 0) {
      show(`${name}…`, 'Keep holding it.');
      if (index === 1) bench.reconnect(); else if (index === 2) await bench.openMic(choice); else await bench.openMicSteadily(choice);
      await sleep(1500, signal);
    }
    for (let i = 1; i <= PER_ROUND; i++) await measure(bench, signal, result.runs, index + 1, t0, `Measuring ${index * PER_ROUND + i} of ${ROUNDS.length * PER_ROUND}`);
    result.rounds.push({ name, hints: bench.hints() });
  }
}

/** AWNN reads this figure while the microphone is open, so follow what it does. */
function traceClaims(bench: Bench, signal: AbortSignal, result: Result) {
  const t0 = performance.now();
  const trace: [number, number][] = (result.claimTrace = []);
  const look = () => {
    if (signal.aborted || bench.ctx.state === 'closed') { clearInterval(timer); return; }
    const ms = bench.claims().output;
    if (trace.length < 40 && Math.abs(ms - (trace[trace.length - 1]?.[1] ?? -99)) > 3) trace.push([Math.round((performance.now() - t0) / 100) / 10, ms]);
  };
  const timer = setInterval(look, 300);
  look();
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
    traceClaims(bench, signal, result);
    await sleep(1500, signal);
    show('Second time', 'The microphone is on.');
    await bench.music(volume(), signal);
    result.claimsWithMic = bench.claims();
    result.soundWithMic = await step('How was the second time?', '', ['The same', 'Worse, like a phone call', 'It came from the phone instead', 'I heard nothing', 'Different in another way']);

    let against = 'the microphone';
    if (onHead()) {
      for (let attempt = 1; ; attempt++) {
        await step('Which microphone is on?', 'First two seconds of quiet. Then, when the screen says so, tap the phone itself with a fingernail, near its bottom edge.\n\nKeep the headphones still.', ['Start']);
        show('Quiet, please…');
        const quiet = await bench.listen(2);
        show('Tap the phone now', 'Tap, tap, tap…');
        const phone = await bench.listen(3.5);
        const next = await step('Now the headphones', 'When you press Start, tap them with a fingernail, where their microphone is, for 3 seconds.\n\nKeep the phone still.', ['Start', 'They have no microphone']);
        let headphones: number | null = null;
        if (next === 'Start') { show('Tap the headphones now', 'Tap, tap, tap…'); headphones = await bench.listen(3.5); }
        result.taps = { quiet: Number(quiet.toFixed(5)), phone: Number(phone.toFixed(5)), headphones: headphones === null ? null : Number(headphones.toFixed(5)) };
        const heard = micUsed(result);
        if (heard === 'none') {
          const answer = await step('This microphone hears nothing', 'It opened, but no tap got through. It may be broken, muted or covered, or it may be a third microphone.', ['Try again', 'It is silent: skip the delay']);
          if (answer === 'Try again') continue;
          result.silent = true;
          return;
        }
        if (heard !== 'unclear' || attempt === 3) break;
        if ((await step('Not clear which one it was', 'The taps were too faint, or sounded alike. Tap harder, and keep the other one further away.', ['Try again', 'Go on anyway'])) === 'Go on anyway') break;
      }
      const used = micUsed(result);
      against = used === 'headphones'
        ? /earbuds/i.test(field('output').value) ? 'the microphone of the other earbud' : "the headphones' own microphone"
        : "the phone's microphone";
      if (used === 'unclear') against = `${against} (usually at the bottom edge)`;
      result.heldAgainst = against;
    }
    await holdStill(against, bench, signal, result);
    await delayRounds(bench, signal, choice, result, performance.now(), against);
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
    traceClaims(bench, signal, result);
    const against = 'the same microphone as before';
    await holdStill(against, bench, signal, result);
    await delayRounds(bench, signal, choice, result, performance.now(), against);
    result.claimsWithMic = bench.claims();
  });
}

async function stability(choice: MicChoice) {
  const result: Result = { ...begin('stability'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    result.claims = bench.claims();
    result.settings = await bench.openMic(choice);
    traceClaims(bench, signal, result);
    const against = 'the same microphone as before, resting on a table if you can';
    await holdStill(against, bench, signal, result);
    const t0 = performance.now();
    result.runs = [];
    if (!(await firstContact(bench, signal, t0, against, result))) return;
    const TIMES = 12;
    for (let i = 1; i <= TIMES; i++) {
      await measure(bench, signal, result.runs, 1, t0, `Measuring ${i} of ${TIMES}`);
      if (i < TIMES) { show(`${i} of ${TIMES} done`, 'Waiting for the next one. Keep it in place.'); await sleep(10000, signal); }
    }
    result.claimsWithMic = bench.claims();
  });
}

/** Short and not reversible: enough to see whether two results share an ID. */
function shorten(key: string): string {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = (h * 33 + key.charCodeAt(i)) >>> 0;
  return h.toString(36).padStart(7, '0').slice(-7);
}
async function identity(processing: boolean, openedId?: string | null): Promise<Result['identity']> {
  const setup = await currentSetup(processing, openedId ?? undefined);
  return setup ? { id: shorten(setup.key), name: setup.name, typeOnly: setup.typeOnly } : undefined;
}

async function identify() {
  const result: Result = begin('identify');
  if (!(await currentSetup(false).catch(() => null))) {
    try { await listMics(); } catch (e) { $('identify-note').textContent = `The browser only tells device names once the microphone is allowed (${e instanceof Error ? e.message : e}).`; return; }
  }
  $('identify-note').textContent = '';
  await guided(result, async (signal, bench) => {
    show('Identifying this setup', 'Silent, about 12 seconds. The microphone is on, but nothing is kept.');
    result.contextRate = bench.ctx.sampleRate;
    // As in the first calibration page: the figure only means something once capture runs.
    result.claims = bench.claims();
    result.settings = await bench.openMic({ label: '', processing: false });
    const all: number[] = [];
    await bench.idle(12, signal, () => all.push(bench.claims().output));
    const settled = all.slice(-24).sort((a, b) => a - b);
    result.figure = { middle: settled[settled.length >> 1], low: settled[0], high: settled[settled.length - 1], all };
    result.identity = await identity(false, bench.setup?.micId);
    result.offered = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind !== 'videoinput').map((d) => `${d.kind === 'audioinput' ? 'mic' : 'out'}: ${d.label}`);
  });
}

async function box(choice: MicChoice) {
  const result: Result = { ...begin('box'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    result.claims = bench.claims();
    result.settings = await bench.openMic(choice);
    traceClaims(bench, signal, result);
    await step(onHead() ? 'Put them together in a small box' : 'Put the device where it can hear its sound', `${onHead() ? 'Both earbuds, touching, in any small box or cup with something soft around it. Not in their charging case: that turns them off.\n\n' : ''}Usually only one of the two has its microphone on, so one hears the other but not the reverse. Side by side it does not matter which.\n\nTurn the media volume up. You can press Start first and close the box afterwards: moving things is fine, it listens for a pattern, not for loudness.\n\nIt takes 1 to 2 minutes.`, ['Start']);
    $('meter').className = '';
    const r = await Promise.race([
      boxTest(bench, volume(), signal, (p) => {
        const title = p.stage === 'explore' ? `Trying ${p.kind}` : p.stage === 'measure' ? 'Measuring' : 'Checking the result';
        show(title, p.stage === 'explore' ? 'Finding out which sounds get through.' : `With ${p.kind}. It goes on until it is sure, up to 40 seconds.`);
        // Noise alone gives about 1, so the bar starts there.
        const part = Math.max(0, Math.min(1, (p.confidence - 1) / (p.needed - 1)));
        $('meter').hidden = false;
        $('meter').className = part >= 1 ? 'good' : '';
        $('meter').querySelector('i')!.style.width = `${part * 100}%`;
        $('meter').querySelector('p')!.textContent = part >= 1 ? 'It hears the pattern.' : p.repetition ? 'Not sure yet…' : 'Starting…';
      }),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })),
    ]);
    result.box = r;
    result.identity = await identity(choice.processing, bench.setup?.micId);
    result.claimsWithMic = bench.claims();
  });
}

async function restart(choice: MicChoice) {
  const result: Result = { ...begin('restart'), ...describeChoice(choice) };
  await guided(result, async (signal, bench) => {
    result.contextRate = bench.ctx.sampleRate;
    result.identity = await identity(choice.processing, choice.deviceId);
    await step('Does the delay survive a restart?', `Place everything as in the box test, and leave it there.\n\nIt measures ${RESTART_STEPS.length} times, rebuilding the connection, reopening the microphone and restarting the audio engine in between. About 2 minutes. Short silences are normal.`, ['Start']);
    await bench.close(); // the test opens its own, one at a time
    result.restarts = [];
    await Promise.race([
      restartTest(() => Bench.open(), (b: RestartSource) => (b as Bench).openMic(choice), volume(), signal, (ms) => sleep(ms, signal), (i, done) => {
        const last = done[done.length - 1];
        show(`${i + 1} of ${RESTART_STEPS.length}: ${RESTART_STEPS[i][1]}`, last ? `Last: ${last.delayMs === null ? 'not heard' : `${last.delayMs.toFixed(1)} ms`}` : 'Listening for the pattern…');
      }, result.restarts),
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })),
    ]);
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

function micUsed(r: Result): ReturnType<typeof micFromTaps> {
  return r.taps ? micFromTaps(r.taps) : 'unclear';
}

function summary(r: Result): string {
  const lines: string[] = [];
  const names = { 'self-check': 'Self-check', identify: 'Identify', restart: 'Restart test', box: 'Box test', full: 'Full test', delay: 'Delay only', stability: 'Stability' };
  lines.push(`${names[r.kind]} · ${new Date(r.at).toLocaleString()} · ${r.when}`);
  lines.push([r.output, r.setup].filter(Boolean).join(', '));
  if (r.checks) {
    const bad = r.checks.filter((c) => !c.ok);
    lines.push(bad.length ? `${bad.length} of ${r.checks.length} failed:` : `All ${r.checks.length} checks passed`);
    for (const c of bad) lines.push(`✗ ${c.name}: ${c.detail}`);
  }
  if (r.identity) {
    const same = saved.results.filter((x) => x !== r && x.identity?.id === r.identity!.id && x.kind === 'identify').length;
    lines.push(`Setup: ${r.identity.name}, ID ${r.identity.id}${r.identity.typeOnly ? ' (the type of device only)' : ''}`);
    if (r.kind === 'identify') lines.push(same ? `Same ID as ${same} other result${same > 1 ? 's' : ''} here` : 'No other result here has this ID');
  }
  if (r.restarts) {
    for (const [i, x] of r.restarts.entries()) lines.push(`  ${RESTART_STEPS[i][1]}: ${x.delayMs === null ? 'not heard' : `${x.delayMs.toFixed(1)} ms`} (browser reports: output ${x.hints?.output ?? '?'}, input ${x.hints?.inputLatency ?? '?'}, input buffer ${x.hints?.inputBuffer ?? '?'})`);
    const c = largestChange(r.restarts), ms = (v?: number) => (v === undefined ? 'unknown' : `${v.toFixed(1)} ms`);
    lines.push(`Largest change: untouched ${ms(c.nothing)}, connection rebuilt ${ms(c.connection)}, microphone reopened ${ms(c.microphone)}, engine restarted ${ms(c.engine)}`);
    const fresh = afterConnection(r.restarts);
    if (fresh) lines.push(`Every time the connection was rebuilt: ${fresh.lowest.toFixed(1)} to ${fresh.highest.toFixed(1)} ms`);
  }
  if (r.figure) lines.push(`Browser reports, while recording: output ${r.figure.middle} ms (${r.figure.low} to ${r.figure.high})`);
  if (r.mic) lines.push(`Asked for: ${r.mic}, echo cancellation ${r.processing ? 'on' : 'off'}`);
  if (r.offered) lines.push(`Browser offers: ${r.offered.join(', ')}`);
  if (r.settings) lines.push(`Got: ${r.settings.label || 'no name'}, ${r.settings.sampleRate ?? '?'} Hz, echo cancellation ${r.settings.echoCancellation === undefined ? 'unknown' : r.settings.echoCancellation ? 'on' : 'off'}`);
  if (r.taps) lines.push(`Microphone really used: ${micUsed(r)} (quiet ${r.taps.quiet ?? '?'}, phone ${r.taps.phone}, headphones ${r.taps.headphones ?? 'none'})`);
  if (r.silent) lines.push('This microphone is silent: broken, muted or covered');
  if (r.soundWithMic) lines.push(`Sound with the microphone on: ${r.soundWithMic.toLowerCase()}`);
  if (r.runs && !r.silent) {
    const good = r.runs.filter((x) => x.delayMs !== null);
    if (!good.length) lines.push(`Delay: could not be measured${r.misses?.length ? ` (${r.misses.length} tries, best match ${Math.max(...r.misses.map((m) => m.match))}, level ${Math.max(...r.misses.map((m) => m.level))})` : ''}`);
    else {
      const values = good.map((x) => x.delayMs!).sort((a, b) => a - b);
      lines.push(`Delay: ${values[values.length >> 1].toFixed(1)} ms, from ${values[0].toFixed(1)} to ${values[values.length - 1].toFixed(1)} (${good.length} of ${r.runs.length} measured)`);
      for (const round of [...new Set(r.runs.map((x) => x.round))]) {
        lines.push(`  ${r.kind === 'stability' ? 'In order' : r.rounds?.[round - 1]?.name ?? (round === 1 ? ROUNDS[0] : round === 2 && !r.rounds ? ROUNDS[2] : 'Unfinished')}: ${r.runs.filter((x) => x.round === round).map((x) => x.delayMs?.toFixed(1) ?? '–').join(', ')}${r.rounds?.[round - 1]?.hints.stoodStill === undefined ? '' : ` (engine stood still ${r.rounds[round - 1].hints.stoodStill} ms)`}`);
      }
    }
  }
  const block = r.rounds?.[0]?.hints.inputBuffer;
  if (block !== undefined) lines.push(`Microphone's block: ${block} ms (a stalled queue can add up to about ${Math.round(block * 5)} ms)`);
  if (r.box) {
    const bands = (b: number[]) => (b.length === ALL_BANDS.length ? 'all frequencies' : b.map((i) => BANDS[i].join('–')).join(', ') + ' Hz');
    lines.push(r.box.ok ? `Delay: ${r.box.delayMs!.toFixed(1)} ms, confirmed within ${r.box.differenceMs!.toFixed(2)} ms` : 'Delay: could not be measured');
    for (const x of r.box.explored) lines.push(`  ${x.kind}: ${x.confidence >= SURE ? `heard, ${x.delayMs.toFixed(1)} ms` : 'not heard yet'} (${x.confidence.toFixed(2)}, ${bands(x.bands)})`);
    lines.push(`  Used ${r.box.kind}, ${bands(r.box.bands)}`);
    for (const [name, x] of [['Measured', r.box.measured], ['Confirmed', r.box.confirmed]] as const) if (x) lines.push(`  ${name}: ${x.delayMs.toFixed(1)} ms after ${x.seconds} s (${x.confidence.toFixed(2)}; needs ${SURE})`);
  }
  if (r.spotDb !== undefined) lines.push(`Best spot: ${r.spotDb} dB above the quiet`);
  if (r.claims && r.mic) {
    const trace = r.claimTrace?.length ? r.claimTrace.map(([t, ms]) => `${ms} at ${t} s`).join(', ') : r.claimsWithMic ? `${r.claimsWithMic.output}` : '?';
    lines.push(`Browser says: output ${r.claims.output} ms before the microphone opened, then ${trace}; base ${r.claims.base} ms`);
  }
  if (r.tones) lines.push(`Tones: ${describeReach(r.tones)}`);
  if (r.stoppedBy) lines.push(`Ended early: ${r.stoppedBy}`);
  if (r.note) lines.push(`Note: ${r.note}`);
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

/** The note belongs to the newest result: it is stored there once, and the field is free for the next one. */
function keepNote() {
  const note = field('note').value.trim();
  if (note && saved.results.length) {
    saved.results[0].note = [saved.results[0].note, note].filter(Boolean).join(' / ');
    save();
    showResults();
  }
  field('note').value = '';
}

const report = () => ({ page: 'device-check', version: VERSION, sentAt: new Date().toISOString(), userAgent: navigator.userAgent, results: saved.results });

$('copy').onclick = async () => {
  keepNote();
  const text = `${saved.results.map(summary).join('\n\n')}\n\n${JSON.stringify(report())}`;
  try { await navigator.clipboard.writeText(text); $('sent').textContent = 'Copied.'; } catch { $('sent').textContent = 'Copying is blocked here. Use the link instead.'; }
};
$('upload').onclick = async () => {
  keepNote();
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

/** Names and explanations for the list. The browser's own name stays visible in the explanation. */
function micNames(): Map<string | undefined, { name: string; detail: string }> {
  const names = new Map<string | undefined, { name: string; detail: string }>();
  const all = mics ?? [];
  const inUse = realDefault(all, 'audioinput');
  names.set(undefined, inUse
    ? { name: "The browser's default", detail: `Here that should be: ${describeMic(inUse, all).name}.` }
    : { name: "The browser's default", detail: 'This browser does not tell which of the microphones below that is.' });
  for (const m of all) names.set(m.deviceId, describeMic(m, all));
  return names;
}

function micChoices(): MicChoice[] {
  const names = micNames();
  const modes = field('processed').checked ? [false, true] : [false];
  return modes.flatMap((processing): MicChoice[] => [
    { label: names.get(undefined)!.name, processing },
    ...(mics ?? []).map((m) => ({ deviceId: m.deviceId, label: names.get(m.deviceId)!.name, processing })),
  ]);
}

const tested = new Set<string>();
const key = (c: MicChoice) => `${c.deviceId}|${c.processing}`;

/** One test leads to the next, whatever happened in the last one. */
async function testInTurn(first: MicChoice) {
  for (let choice: MicChoice | undefined = first; choice;) {
    tested.add(key(choice));
    await fullTest(choice);
    if (stopper.signal.aborted) return;
    const left: MicChoice[] = micChoices().filter((c) => !tested.has(key(c)));
    if (!left.length) return;
    const name = (c: MicChoice) => `Test: ${c.label}${c.processing ? ', echo cancellation on' : ''}`;
    const last = saved.results[0];
    const title = last?.silent ? 'Noted: that microphone is silent' : last?.stoppedBy ? 'That test ended early' : 'Done';
    const text = `${last?.stoppedBy ? `${last.stoppedBy}.\n\n` : ''}The result is saved. Go on with another microphone?`;
    const answer = await step(title, text, [...left.map(name), 'Finish']).catch(() => 'Finish');
    $<HTMLDialogElement>('step').close();
    choice = left.find((c) => name(c) === answer);
  }
}

function showMics() {
  if (!mics) return;
  $('processed-row').hidden = false;
  $('mics').replaceChildren(...micChoices().map((choice) => {
    const div = document.createElement('div');
    div.className = 'mic';
    const name = document.createElement('b');
    name.textContent = choice.label;
    const mode = document.createElement('p');
    mode.textContent = `${micNames().get(choice.deviceId)?.detail ?? ''} Echo cancellation ${choice.processing ? 'on' : 'off'}.`.trim();
    const row = document.createElement('div');
    row.className = 'row';
    const add = (text: string, run: (c: MicChoice) => Promise<void>, plain: boolean) => {
      const b = document.createElement('button');
      b.textContent = text;
      if (plain) b.className = 'plain';
      b.onclick = () => void run(choice);
      row.append(b);
    };
    add('Box test', box, false);
    add('Full test', testInTurn, true);
    add('Restart test', restart, true);
    add('Stability', stability, true);
    add('Delay only', delayOnly, true);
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

/* ── Outdated page ───────────────────────────────────── */

$('version').textContent = `Version ${VERSION}`;
/** A tab can stay open for days. The script's name changes with every build, so compare that. */
async function lookForUpdate() {
  const mine = document.querySelector<HTMLScriptElement>('script[type=module][src]')?.getAttribute('src');
  const html = await fetch(location.pathname, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => '');
  if (mine && html.includes('<script') && !html.includes(mine)) $('update').hidden = false;
}
$('reload').onclick = () => location.reload();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void lookForUpdate(); });
setInterval(() => { if (!busy) void lookForUpdate(); }, 60000);
void lookForUpdate();
$('identify').onclick = () => { if (!busy) void identify(); };
showResults();
