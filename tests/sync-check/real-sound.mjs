/**
 * Real sound test: AWNN on an Android phone plays its clicks through the real output (Bluetooth
 * earbuds) and records them through the real microphone. Every recorded click must land on its
 * beat. Nobody has to keep time. `npm run test:sound` (phone on a USB cable, browser open, unlocked).
 *
 * Set up once: earbuds connected, together in a small box or under a folded towel with the phone's
 * lower edge, so that whichever microphone AWNN opens hears them. Quiet room. Then nobody touches
 * anything for about 15 minutes.
 *
 * The clicks are replaced by a sound made for measuring: a short sweep, found in the recording by its
 * shape (as the box test does), which stays exact to a fraction of a millisecond when barely louder
 * than the background. Which sweep gets through best, and how loud it may be, is tried on the device
 * first. The phone's volumes are set near the top for the run and put back afterwards. The clicks
 * travel exactly as AWNN's own (same worklet, same schedule), so what holds for the sweep holds for them.
 *
 * The delay used for the calibration is measured the same way from the first takes, so any bias of the
 * method cancels: this checks that takes land where the measured delay says, every time (after reloads,
 * during playback, over minutes, on top of earlier takes), not how well AWNN's own calibration measures.
 *
 * Within TARGET_MS is in sync; beyond LIMIT_MS fails; in between is reported as missing the target.
 * `--out=<folder>` keeps every take as a WAV file with its figures (default: a new temporary folder).
 * `--simulated`: on this computer, headless, the output fed back as the microphone after 430 ms with
 * background noise. To check the test itself: it must find 430 ms and pass everything.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { adb, openTab, serve, sleep, STAY_ON } from './browser.mjs';

const args = process.argv.slice(2);
const SIMULATED = args.includes('--simulated');
const SIMULATED_MS = 430;
/** --simulated --lowpass=<Hz>: the simulated route also cuts off above that, with a filter that delays all frequencies equally (by 127 samples). */
const LOWPASS = Number(args.find((a) => a.startsWith('--lowpass='))?.slice('--lowpass='.length) ?? 0);
/** --explore-only: stop after trying the sweeps. */
const EXPLORE_ONLY = args.includes('--explore-only');
/** --bands: only compare sweeps of different ranges within the same takes, then stop. */
const BANDS = args.includes('--bands');
/** --mic=<part of its name>: open that microphone instead of the default, e.g. --mic=earpiece for the phone's own on Android. */
const MIC = args.find((a) => a.startsWith('--mic='))?.slice('--mic='.length) ?? '';
/** --real-size: the phone's own screen size instead of a desktop's (more to draw, as when scrolling the timeline). */
const REAL_SIZE = args.includes('--real-size');
/** Beats per bar: 2 when comparing, so that the two sweeps alternate beat by beat. */
const BEATS_PER_BAR = BANDS ? 2 : 4;
const DIST = path.resolve(args.find((a) => !a.startsWith('--')) ?? 'dist');
const OUT = args.find((a) => a.startsWith('--out='))?.slice('--out='.length)
    ?? fs.mkdtempSync(path.join(os.tmpdir(), 'awnn-real-sound-'));
const TARGET_MS = 2.5;
const LIMIT_MS = 5;
// Slow, so that a click cannot be taken for the next one before the delay is known: 40 bpm, 4/4.
const BPM = 40;
const BEAT = 60 / BPM;
const LONG_TAKE_S = 180;

/** In the page before the app: notes what is scheduled and keeps every take. */
function hook() {
    const events = (window.__sync = []);
    window.__wavs = [];
    // The measuring sound replaces AWNN's clicks, also after a reload. Chosen by the test: sessionStorage 'sweep'.
    const post = MessagePort.prototype.postMessage;
    /** `first`: the sound for the first beat of a bar, which may be another range (`down`), to compare two at the same moment. */
    window.__sweep = (sr, quadrature = false, first = false) => {
        const chosen = JSON.parse(sessionStorage.getItem('sweep') ?? 'null');
        if (!chosen) return null;
        const want = first && chosen.down ? { ...chosen, ...chosen.down } : chosen;
        const n = Math.round(sr * want.ms / 1000), out = new Float32Array(n), k = (want.high - want.low) / (want.ms / 1000);
        for (let i = 0; i < n; i++) {
            const t = i / sr, phase = 2 * Math.PI * (want.low * t + k * t * t / 2);
            out[i] = (quadrature ? Math.sin(phase) : Math.cos(phase)) * Math.sin(Math.PI * i / n) ** 2 * (quadrature ? 1 : want.level);
        }
        return out;
    };
    MessagePort.prototype.postMessage = function (m, ...rest) {
        if (m?.type === 'START_RECORDING') { events.push({ type: m.type }); recordingSince = performance.now(); }
        if (m?.type === 'SET_CLICK_SOUNDS') {
            window.__metronomePort = this;
            const sr = window.__audioContext?.sampleRate ?? 48000, sweep = window.__sweep(sr);
            if (sweep) return post.call(this, { type: m.type, downbeat: window.__sweep(sr, false, true), offbeat: sweep });
        }
        return post.call(this, m, ...rest);
    };
    /** Gives the running metronome the sound now in sessionStorage. */
    window.__useSweep = () => {
        const sr = window.__audioContext.sampleRate, sweep = window.__sweep(sr);
        if (sweep && window.__metronomePort) post.call(window.__metronomePort, { type: 'SET_CLICK_SOUNDS', downbeat: window.__sweep(sr, false, true), offbeat: sweep });
        return !!(sweep && window.__metronomePort);
    };
    const createURL = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
        if (blob.type === 'audio/wav') window.__wavs.push(blob);
        return createURL.call(this, blob);
    };
    // What the browser reports about the microphone, to compare with the delay measured.
    let mic = null;
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    // Counted across reloads: each opening may come with a delay of its own.
    navigator.mediaDevices.getUserMedia = async (c) => {
        const wanted = sessionStorage.getItem('mic');
        if (wanted && c?.audio) {
            const found = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label.toLowerCase().includes(wanted.toLowerCase()));
            if (found) c = { ...c, audio: { ...(typeof c.audio === 'object' ? c.audio : {}), deviceId: { exact: found.deviceId } } };
        }
        const s = await open(c); mic = s.getAudioTracks()[0];
        sessionStorage.setItem('opens', String(Number(sessionStorage.getItem('opens') ?? 0) + 1));
        return s;
    };
    const reported = () => {
        const stats = mic?.stats;
        return { opens: Number(sessionStorage.getItem('opens') ?? 0), micLatencyMs: (mic?.getSettings().latency ?? NaN) * 1000, micStatsLatencyMs: stats?.latency ?? NaN, micStatsAverageMs: stats?.averageLatency ?? NaN };
    };
    // The audio engine standing still shows as its clock falling behind the system's: the largest step during each take.
    let behind = [], recordingSince = 0;
    setInterval(() => { const c = window.__audioContext; if (c?.state === 'running') behind.push([performance.now(), performance.now() - c.currentTime * 1000]); if (behind.length > 6000) behind.shift(); }, 20);
    const stalled = () => {
        const during = behind.filter(([t]) => t >= recordingSince);
        let most = 0, low = Infinity;
        for (const [, b] of during) { low = Math.min(low, b); most = Math.max(most, b - low); }
        return most;
    };
    const log = console.log;
    console.log = function (...args) {
        if (args[0] === 'RECORDING_DELTA') events.push({ type: 'CLIP', ...args[1], ...reported(), stoodStillMs: stalled(), label: mic?.label, wav: window.__wavs.length });
        return log.apply(this, args);
    };
}

/** In the page, with --simulated: the output comes back as the microphone, late and with noise. */
function simulatedMicrophone(delayMs, lowpass) {
    const connect = AudioNode.prototype.connect;
    const loops = new WeakMap();
    const loop = (ctx) => {
        if (!loops.has(ctx)) {
            const into = ctx.createGain(), late = ctx.createDelay(2), out = ctx.createGain();
            late.delayTime.value = delayMs / 1000; into.gain.value = 0.3;
            const noise = ctx.createBufferSource(), data = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
            data.getChannelData(0).forEach((_, i, a) => { a[i] = (Math.random() * 2 - 1) * 0.01; });
            noise.buffer = data; noise.loop = true; noise.start();
            if (lowpass) {
                // Windowed sinc, 255 taps: the same delay (127 samples) at every frequency.
                const taps = 255, h = ctx.createBuffer(1, taps, ctx.sampleRate), c = h.getChannelData(0), f = lowpass / ctx.sampleRate;
                for (let i = 0; i < taps; i++) { const n = i - (taps - 1) / 2; c[i] = (n === 0 ? 2 * f : Math.sin(2 * Math.PI * f * n) / (Math.PI * n)) * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1))); }
                const filter = ctx.createConvolver(); filter.normalize = false; filter.buffer = h;
                connect.call(into, late); connect.call(late, filter); connect.call(filter, out);
            } else connect.call(into, late), connect.call(late, out);
            connect.call(noise, out);
            loops.set(ctx, { into, out });
        }
        return loops.get(ctx);
    };
    // Everything played reaches the "air" (the delay), as from earbuds.
    AudioNode.prototype.connect = function (target, ...rest) {
        if (target instanceof AudioDestinationNode) connect.call(this, loop(this.context).into);
        return connect.call(this, target, ...rest);
    };
    navigator.mediaDevices.getUserMedia = async () => window.__audioContext.createMediaStreamDestination().stream;
    AudioContext.prototype.createMediaStreamSource = function () { const mic = this.createGain(); connect.call(loop(this).out, mic); return mic; };
}

/**
 * In the page: where each sweep starts in a take, against its beat on the timeline (ms, late is
 * positive). Each beat's stretch is matched against the sweep (and the same sweep a quarter turn
 * on, which makes the match independent of the phase the route gives it). All sweeps of a take
 * arrive with the same delay, so the matches are first added up over the beats: a stray knock
 * cannot win against that. Each sweep is then found within 5 ms of that place, to a fraction of a
 * sample. Also returns the take as a 16-bit WAV (base64) to keep.
 */
async function analyse(wavIndex, startPos, beat, keep, reach, perBar = 4) {
    const blob = window.__wavs[wavIndex - 1];
    const sr = window.__audioContext.sampleRate;
    const buffer = await new OfflineAudioContext(1, 1, sr).decodeAudioData(await blob.arrayBuffer());
    const x = buffer.getChannelData(0);
    const sweep = window.__sweep(sr);
    /** First beats of a bar (UserTime: bar 1 starts at 0, four beats a bar) may carry another sweep. */
    const kindOf = (k) => (((k % perBar) + perBar) % perBar === 0 ? 'first' : 'other');
    const fft = (re, im, inverse) => {
        const n = re.length;
        for (let i = 1, j = 0; i < n; i++) {
            let bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
        }
        for (let len = 2; len <= n; len <<= 1) {
            const a = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
            for (let i = 0; i < n; i += len) {
                let cr = 1, ci = 0;
                for (let j = 0; j < len / 2; j++) {
                    const ur = re[i + j], ui = im[i + j], vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci, vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
                    re[i + j] = ur + vr; im[i + j] = ui + vi; re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
                    [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
                }
            }
        }
    };
    const R = Math.round(reach * sr), L = sweep.length;
    let N = 1; while (N < 2 * R + 2 * L) N <<= 1;
    const spectrum = (signal) => { const re = new Float64Array(N), im = new Float64Array(N); re.set(signal); fft(re, im, false); return [re, im]; };
    const kernels = {};
    for (const kind of ['first', 'other']) kernels[kind] = [...spectrum(window.__sweep(sr, false, kind === 'first')), ...spectrum(window.__sweep(sr, true, kind === 'first'))];
    const first = Math.ceil((startPos + reach) / beat), last = Math.floor((startPos + buffer.duration - reach) / beat - L / sr);
    const index = (k) => Math.round((k * beat - startPos) * sr);
    const beats = [], matches = [], clipped = [];
    for (let k = first; k <= last; k++) {
        const from = index(k) - R;
        const re = new Float64Array(N), im = new Float64Array(N);
        let top = 0;
        for (let i = 0; i < 2 * R + L && from + i < x.length; i++) { re[i] = x[from + i] ?? 0; top = Math.max(top, Math.abs(re[i])); }
        fft(re, im, false);
        const match = new Float32Array(2 * R + 1);
        const [sr1, si1, sr2, si2] = kernels[kindOf(k)];
        const pr = new Float64Array(N), pi = new Float64Array(N), qr = new Float64Array(N), qi = new Float64Array(N);
        for (let i = 0; i < N; i++) {
            pr[i] = re[i] * sr1[i] + im[i] * si1[i]; pi[i] = im[i] * sr1[i] - re[i] * si1[i];
            qr[i] = re[i] * sr2[i] + im[i] * si2[i]; qi[i] = im[i] * sr2[i] - re[i] * si2[i];
        }
        fft(pr, pi, true); fft(qr, qi, true);
        for (let l = 0; l <= 2 * R; l++) match[l] = Math.hypot(pr[l], qr[l]) / N;
        const sorted = Float32Array.from(match).sort();
        const floor = Math.max(sorted[Math.floor(sorted.length / 2)], 1e-12);
        for (let l = 0; l <= 2 * R; l++) match[l] /= floor; // how far above this stretch's background
        beats.push(k); matches.push(match); clipped.push(top >= 0.98);
    }
    /** Where the matches of one kind of beat add up highest. */
    const fold = (kind) => {
        let best = -1, at = R;
        for (let l = 0; l <= 2 * R; l++) {
            let total = 0;
            beats.forEach((k, b) => { if (kindOf(k) === kind) total += Math.min(matches[b][l], 30); }); // a stray knock counts no more than a clear sweep
            if (total > best) { best = total; at = l; }
        }
        return at;
    };
    // One sound for all beats: one common place. Two: each kind its own, so that neither pulls the other.
    const two = !!JSON.parse(sessionStorage.getItem('sweep')).down;
    const commons = two ? { first: fold('first'), other: fold('other') } : (() => { const c = fold('other'); const all = beats.map((k, b) => b); let best = -1, at = c; for (let l = 0; l <= 2 * R; l++) { let t = 0; for (const b of all) t += Math.min(matches[b][l], 30); if (t > best) { best = t; at = l; } } return { first: at, other: at }; })();
    const common = commons.other;
    const clicks = [], near = Math.round(0.005 * sr);
    beats.forEach((k, b) => {
        const m = matches[b], common = commons[kindOf(k)];
        let top = common;
        for (let l = Math.max(1, common - near); l <= Math.min(2 * R - 1, common + near); l++) if (m[l] > m[top]) top = l;
        const snr = m[top];
        if (snr < 8) { clicks.push({ beat: k, kind: kindOf(k), heard: false, snr, clipped: clipped[b] }); return; }
        const a = m[top - 1] ?? snr, c = m[top + 1] ?? snr, bend = a - 2 * snr + c;
        const lag = top - R + (bend < 0 ? 0.5 * (a - c) / bend : 0);
        const at = startPos + (index(k) + lag) / sr;
        clicks.push({ beat: k, kind: kindOf(k), heard: true, snr, clipped: clipped[b], at, errorMs: (at - k * beat) * 1000 });
    });
    const noise = 0;
    let wav = null;
    if (keep) {
        const data = new DataView(new ArrayBuffer(44 + x.length * 2));
        const text = (o, s) => [...s].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
        text(0, 'RIFF'); data.setUint32(4, 36 + x.length * 2, true); text(8, 'WAVEfmt ');
        data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
        data.setUint32(24, sr, true); data.setUint32(28, sr * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
        text(36, 'data'); data.setUint32(40, x.length * 2, true);
        for (let i = 0; i < x.length; i++) data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
        const bytes = new Uint8Array(data.buffer);
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        wav = btoa(s);
    }
    return { clicks, noise, seconds: buffer.duration, commonMs: ((common - R) / sr) * 1000, wav };
}

const server = await serve(DIST);
let failures = 0, misses = 0;
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) failures++; };
const say = (text) => console.log(`     ${text}`);
const tab = await openTab({ phone: !SIMULATED, port: server.port, onDialog: (m) => check(false, `dialog: ${m}`) });
const { send, run, press } = tab;
/** The phone's volumes that may carry the sound: call (in call mode, as with a Bluetooth microphone), media, Bluetooth call. */
const STREAMS = SIMULATED ? {} : { call: 0, media: 3, 'Bluetooth call': 6 };
const volumeOf = (stream) => { const m = /volume is (\d+) in range \[(\d+)\.\.(\d+)\]/.exec(adb('shell', `cmd media_session volume --stream ${stream} --get`)); return m && { now: +m[1], max: +m[3] }; };
const setVolume = (stream, value) => adb('shell', `cmd media_session volume --stream ${stream} --set ${value}`);
const before = Object.fromEntries(Object.entries(STREAMS).map(([name, stream]) => [name, volumeOf(stream)]));
const round = (x, d = 2) => (x >= 0 ? '+' : '') + x.toFixed(d);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const median = (a) => { const b = [...a].sort((p, q) => p - q); return b[Math.floor(b.length / 2)]; };

try {
    fs.mkdirSync(OUT, { recursive: true });
    say(`Takes are kept in ${OUT}`);
    /** Near the top first: at the very top some earbuds distort. */
    const volumes = (fromTop) => {
        for (const [name, stream] of Object.entries(STREAMS)) if (before[name]) setVolume(stream, Math.max(before[name].now, before[name].max - fromTop));
        say(`Volumes: ${Object.entries(STREAMS).map(([name, stream]) => `${name} ${volumeOf(stream)?.now}/${before[name]?.max}`).join(', ')}`);
    };
    volumes(1);

    const wide = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    if (!REAL_SIZE) await wide();
    await send('Page.addScriptToEvaluateOnNewDocument', { source: STAY_ON });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `sessionStorage.setItem('mic', ${JSON.stringify(MIC)})` });
    if (SIMULATED) await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${simulatedMicrophone})(${SIMULATED_MS}, ${LOWPASS})` });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
    // A fresh song, never calibrated: settings written before the app starts (it overwrites them once running).
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.search === '?fresh') localStorage.setItem('awnn-settings', JSON.stringify({ state: { bpm: ${BPM}, timeSignature: [${BEATS_PER_BAR}, 4], preRollMode: 'always', deviceLatencyCache: {}, extraLatencyMs: 0 }, version: 0 }));` });
    if (!SIMULATED && !(await tab.allowMicrophone())) say('Could not allow the microphone from here: tap Allow on the phone when asked.');

    const icon = (names) => `[...document.querySelectorAll('button')].find((b) => b.querySelector('${names}'))`;
    const PLAY = icon('.lucide-play, .lucide-pause');
    const REWIND = icon('.lucide-rewind');
    const named = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('${text}'))`;
    const titled = (text) => `[...document.querySelectorAll('button')].find((b) => b.title?.startsWith('${text}'))`;
    const record = (n) => `[...document.querySelectorAll('button')].filter((b) => b.querySelector('.lucide-mic'))[${n}]`;
    const mute = (n) => `[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Mute')[${n}]`;
    const TRACK = { inst: 0, sopr: 1, alto: 2, teno: 3, bass: 4 };
    /** Mutes every track but these. Earlier takes would otherwise be heard again by the microphone, as extra clicks. */
    const hearOnly = async (...keep) => {
        for (const t of Object.values(TRACK)) {
            const muted = await run(`${mute(t)}.className.includes('text-red-400')`);
            if (muted === keep.includes(t)) { await press(mute(t)); await sleep(150); }
        }
    };
    const events = () => run('window.__sync.splice(0)');
    /** For buttons in a dialog, which may be below what is shown. */
    const reach = async (element) => { await run(`(${element})?.scrollIntoView({ block: 'center' })`); await sleep(200); await press(element); };
    const rewind = async () => { await sleep(500); await press(REWIND); await sleep(500); await events(); };

    const load = async (search = '') => {
        await send('Page.navigate', { url: `${tab.origin}/${search}` });
        await sleep(1500);
        for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
        await sleep(2500);
        await tab.inFront();
        await hearOnly();
        await events();
    };

    let countIn = true;
    /** Records on a track: Record, `seconds` of recording after the count-in, Stop. `during`: Play first, then Record after that long. */
    const take = async (track, seconds, { during } = {}) => {
        if (during !== undefined) { await press(PLAY); await sleep(during * 1000); }
        await press(record(track));
        let began = false;
        for (let i = 0; i < 120 && !began; i++) { await sleep(250); began = await run(`window.__sync.some((e) => e.type === 'START_RECORDING')`); }
        if (!began) throw new Error('Recording did not start. Was the microphone allowed?');
        // Recording is set to begin when the count-in ends; one bar of it may still be ahead.
        await sleep((seconds + (countIn ? 4 * BEAT : 0)) * 1000);
        await press(record(track));
        let clip;
        for (let i = 0; i < 40 && !clip; i++) { await sleep(250); clip = (await run(`window.__sync.slice()`)).find((e) => e.type === 'CLIP'); }
        if (during !== undefined) await press(PLAY);
        await rewind();
        if (!clip) throw new Error('No take arrived after Stop.');
        return clip;
    };

    let taken = 0;
    /** Analyses a take, keeps it, and prints one line. Returns the heard clicks' errors (ms). */
    /** `reach`: how far from its beat a click is looked for (s). Wide before the delay is known. */
    /** `trial`: only trying a sound; not heard is no failure. */
    const measure = async (name, clip, { keep = true, reach = 0.3, trial = false } = {}) => {
        const result = await run(`(${analyse})(${clip.wav}, ${clip.startPos}, ${BEAT}, ${keep}, ${reach}, ${BEATS_PER_BAR})`);
        ++taken;
        const file = path.join(OUT, `${String(taken).padStart(2, '0')} ${name}`);
        if (keep) fs.writeFileSync(`${file}.wav`, Buffer.from(result.wav, 'base64'));
        fs.writeFileSync(`${file}.json`, JSON.stringify({ clip, clicks: result.clicks, noise: result.noise, commonMs: result.commonMs }, null, 1));
        const heard = result.clicks.filter((c) => c.heard);
        const errors = heard.map((c) => c.errorMs);
        const line = `${name}: ${heard.length} of ${result.clicks.length} clicks heard (weakest ${Math.min(...heard.map((c) => c.snr)).toFixed(0)}× the background)`;
        if (result.clicks.length < 3) { check(false, `${line}. The take is too short to judge.`); return { errors: [], clicks: result.clicks, clip }; }
        if (heard.length < result.clicks.length / 2 && trial) { say(`${line}: not enough.`); return { errors: [], clicks: result.clicks, clip }; }
        if (heard.length < result.clicks.length / 2) { check(false, `${line}. Too quiet: turn the volume up, or put the earbuds closer to the phone.`); return { errors: [], clicks: result.clicks, clip }; }
        say(`${line}, ${round(Math.min(...errors))} to ${round(Math.max(...errors))} ms, delay used ${clip.latencyCompMs.toFixed(1)} ms, microphone: ${clip.setup}`);
        // The real delay of this take next to what the browser reported: does any of these follow it?
        const f = (x) => (Number.isFinite(x) ? x.toFixed(1) : '-');
        say(`  real delay ${(clip.latencyCompMs + median(errors)).toFixed(2)} ms, engine stood still up to ${clip.stoodStillMs?.toFixed(0)} ms, microphone opened ${clip.opens} times so far (${clip.label}); reported: output ${f(clip.outputLatencyMs)}, base ${f(clip.baseLatencyMs)}, microphone ${f(clip.micLatencyMs)}, its statistics ${f(clip.micStatsLatencyMs)} (average ${f(clip.micStatsAverageMs)})`);
        return { errors, clicks: result.clicks, clip };
    };
    /** Judges takes recorded with the calibration. */
    const judge = (name, errors) => {
        if (!errors.length) return;
        const worst = Math.max(...errors.map(Math.abs));
        const average = mean(errors);
        if (worst > LIMIT_MS) check(false, `${name}: a click ${round(errors.find((e) => Math.abs(e) === worst))} ms off the beat (limit ${LIMIT_MS} ms)`);
        else if (Math.abs(average) > TARGET_MS || worst > TARGET_MS) { misses++; console.log(`MISS ${name}: on average ${round(average)} ms, at most ${worst.toFixed(2)} ms off (target ${TARGET_MS} ms)`); }
        else check(true, `${name}: on average ${round(average)} ms, at most ${worst.toFixed(2)} ms off the beat`);
    };

    // ── 1. Which sweep gets through, how loud, and the delay ─────────────────────────
    await load('?fresh');
    const useSweep = async (sweep) => { await run(`sessionStorage.setItem('sweep', '${JSON.stringify(sweep)}'); window.__useSweep()`); };
    const unknown = { reach: BEAT / 2 - 0.05, trial: true }; // the delay is not known yet
    const score = (m) => { const heard = m.clicks.filter((c) => c.heard); return heard.length >= m.clicks.length / 2 ? median(heard.map((c) => c.snr)) : 0; };
    if (BANDS) {
        // Two ranges in the same take, alternating (the first beat of each bar the one, the others the other), then swapped.
        const pairs = [[[300, 3400], [400, 7000]], [[800, 3000], [1500, 6000]]];
        for (const [a, b] of pairs) {
            for (const [first, other] of [[a, b], [b, a]]) {
                await useSweep({ low: other[0], high: other[1], ms: 40, level: 0.5, down: { low: first[0], high: first[1] } });
                const clip = await take(TRACK.inst, 18);
                const m = await measure(`first beats ${first.join('-')} Hz, others ${other.join('-')} Hz`, clip, unknown);
                const delays = (kind) => m.clicks.filter((c) => c.heard && c.kind === kind).map((c) => clip.latencyCompMs + c.errorMs);
                const f = delays('first'), o = delays('other');
                const show = (d) => (d.length ? `${median(d).toFixed(2)} ms (${d.length}, ${(Math.max(...d) - Math.min(...d)).toFixed(2)} ms apart)` : 'not heard');
                say(`  ${first.join('-')} Hz: ${show(f)}; ${other.join('-')} Hz: ${show(o)}${f.length && o.length ? `; difference ${(median(f) - median(o)).toFixed(2)} ms` : ''}`);
            }
        }
        throw new Error('stopped after comparing ranges (--bands)');
    }
    const tried = [];
    for (const [low, high] of [[300, 3400], [800, 3000], [400, 7000], [1500, 6000]]) {
        const sweep = { low, high, ms: 40, level: 0.5 };
        await useSweep(sweep);
        const m = await measure(`sweep ${low}-${high} Hz`, await take(TRACK.inst, 6), unknown);
        tried.push({ sweep, m, score: score(m), clipped: m.clicks.some((c) => c.clipped) });
    }
    if (EXPLORE_ONLY) { say(`Expected: ${(SIMULATED_MS + (LOWPASS ? 127 / 48 : 0)).toFixed(2)} ms at 48 kHz`); throw new Error('stopped after exploring (--explore-only)'); }
    let chosen = tried.reduce((a, b) => (b.score > a.score ? b : a));
    if (!chosen.score) throw new Error('No sweep was heard: are the earbuds close to the microphone?');
    say(`Chosen: ${chosen.sweep.low}-${chosen.sweep.high} Hz, ${chosen.score.toFixed(0)}× the background${chosen.clipped ? ', too loud' : ''}`);
    // Loudness: lower if the recording clips, higher if weak; the phone's volume to the very top only if still weak.
    for (let step = 0; step < 3 && (chosen.clipped || chosen.score < 30); step++) {
        const sweep = { ...chosen.sweep };
        if (chosen.clipped) sweep.level = chosen.sweep.level / 2;
        else if (sweep.level < 1) sweep.level = Math.min(1, sweep.level * 2);
        else volumes(0);
        await useSweep(sweep);
        const m = await measure(`sweep at level ${sweep.level}`, await take(TRACK.inst, 6), unknown);
        const now = { sweep, m, score: score(m), clipped: m.clicks.some((c) => c.clipped) };
        say(`Level ${sweep.level}: ${now.score.toFixed(0)}× the background${now.clipped ? ', too loud' : ''}`);
        if (now.score && (now.score >= chosen.score || chosen.clipped)) chosen = now;
        else break;
    }
    await useSweep(chosen.sweep);
    const guessed = [chosen.m];
    for (let i = 2; i <= 3; i++) guessed.push(await measure(`uncalibrated ${i}`, await take(TRACK.inst, 6), unknown));
    const delays = guessed.filter((m) => m.errors.length).map((m) => m.clip.latencyCompMs + median(m.errors));
    if (delays.length < 2) throw new Error('Too few takes heard to measure the delay.');
    const delay = median(delays);
    say(`Measured delay: ${delays.map((d) => d.toFixed(2)).join(', ')} ms. Calibrating with ${Math.round(delay)} ms.`);
    check(Math.max(...delays) - Math.min(...delays) <= TARGET_MS, `the delay was the same in these takes (within ${(Math.max(...delays) - Math.min(...delays)).toFixed(2)} ms)`);

    if (delay > 650) throw new Error(`The delay of ${delay.toFixed(0)} ms is beyond the calibration's slider (650 ms).`);

    // ── 2. Calibration with the measured delay ──────────────────────────────────────
    const notice = await run(`document.querySelector('[role=alert]')?.textContent ?? ''`);
    check(/never measured/.test(notice), `calibration notice after the first takes ("${notice}")`);
    await reach(named('Calibrate')); await sleep(600);
    await reach(named('Start Calibration'));
    for (let i = 0; i < 80 && !(await run(`!!(${named('Accept Calibration')})`)); i++) await sleep(250);
    // (Past: AWNN's automatic calibration was run here and reported. It said 26 ms where 487 ms were measured, and
    // opened the microphone five more times, which is what this test watches.)
    const SLIDER = `[...document.querySelectorAll('input[type=range]')].find((x) => Number(x.max) >= 600)`;
    await run(`(() => { const i = ${SLIDER}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${Math.round(delay)}'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200); await reach(named('Accept Calibration')); await sleep(800);
    if (await run(`!!(${named('Leave it')})`)) await reach(named('Leave it'));
    await sleep(300);

    // ── 3. Takes with the calibration ────────────────────────────────────────────────
    const all = [];
    const calibrated = async (name, track, seconds, options) => { const m = await measure(name, await take(track, seconds, options)); judge(name, m.errors); all.push(...m.errors); return m; };
    for (let i = 1; i <= 3; i++) await calibrated(`from stop ${i}`, TRACK.bass, 9);
    for (let i = 1; i <= 2; i++) await calibrated(`while playing ${i}`, TRACK.bass, 8, { during: 7.3 + i * 0.37 });
    // Count-in off: Record starts at once, right after the last take.
    for (let i = 0; i < 4 && !(await run(`/none/i.test(${titled('Count-in')}.title)`)); i++) { await press(titled('Count-in')); await sleep(200); }
    countIn = false;
    for (let i = 1; i <= 2; i++) await calibrated(`count-in off, right after the last ${i}`, TRACK.bass, 8);
    for (let i = 0; i < 4 && !(await run(`/always/i.test(${titled('Count-in')}.title)`)); i++) { await press(titled('Count-in')); await sleep(200); }
    countIn = true;

    // ── 4. After reloading: the microphone and the sound route are opened afresh ─────
    const reopened = [];
    for (let i = 1; i <= 5; i++) {
        await load();
        const m = await calibrated(`after reload ${i}`, TRACK.alto, 8);
        if (m.errors.length) reopened.push(mean(m.errors));
    }
    if (reopened.length > 1) {
        const spread = Math.max(...reopened) - Math.min(...reopened);
        if (spread > LIMIT_MS) check(false, `after reloads: the takes differ by ${spread.toFixed(2)} ms`);
        else if (spread > TARGET_MS) { misses++; console.log(`MISS after reloads: the takes differ by ${spread.toFixed(2)} ms`); }
        else check(true, `after reloads: the takes agree within ${spread.toFixed(2)} ms`);
    }

    // ── 5. Overdub: a take of clicks played back, metronome off, recorded again ──────
    {
        const reference = await calibrated('overdub: the take to sing along to', TRACK.sopr, 9);
        await hearOnly(TRACK.sopr);
        await press(titled('Toggle Metronome')); await sleep(300);
        const again = await measure('overdub: the same take recorded again', await take(TRACK.teno, 9, { during: 0.3 }));
        await press(titled('Toggle Metronome'));
        await hearOnly();
        const pairs = again.clicks.filter((c) => c.heard).map((c) => [c, reference.clicks.find((r) => r.beat === c.beat && r.heard)]).filter(([, r]) => r);
        const differences = pairs.map(([c, r]) => (c.at - r.at) * 1000);
        if (differences.length < 3) check(false, `overdub: too few clicks heard in both takes (${differences.length})`);
        else judge('overdub: the new take against the old one', differences);
    }

    // ── 6. One long take: do output and microphone drift apart? ──────────────────────
    {
        const m = await measure(`one take of ${LONG_TAKE_S / 60} minutes`, await take(TRACK.bass, LONG_TAKE_S), { keep: false }); // too large to pass on
        judge(`${LONG_TAKE_S / 60} minute take`, m.errors);
        const heard = m.clicks.filter((c) => c.heard);
        if (heard.length > 20) {
            const firstPart = mean(heard.slice(0, 10).map((c) => c.errorMs)), lastPart = mean(heard.slice(-10).map((c) => c.errorMs));
            const drift = lastPart - firstPart;
            const minutes = (heard.at(-1).at - heard[0].at) / 60;
            if (Math.abs(drift) > LIMIT_MS) check(false, `drift: the end is ${round(drift)} ms off the start after ${minutes.toFixed(1)} min`);
            else if (Math.abs(drift) > TARGET_MS) { misses++; console.log(`MISS drift: the end is ${round(drift)} ms off the start after ${minutes.toFixed(1)} min`); }
            else check(true, `drift: the end is ${round(drift)} ms off the start after ${minutes.toFixed(1)} min`);
        }
    }

    if (all.length) say(`All calibrated takes: ${all.length} clicks, on average ${round(mean(all))} ms, ${all.filter((e) => Math.abs(e) <= TARGET_MS).length} within ${TARGET_MS} ms, worst ${Math.max(...all.map(Math.abs)).toFixed(2)} ms.`);
} catch (e) {
    check(false, e.message);
} finally {
    await tab.close();
    server.close();
    for (const [name, stream] of Object.entries(STREAMS)) if (before[name]) { try { setVolume(stream, before[name].now); } catch { /* cable gone */ } }
}
console.log(`\nTakes kept in ${OUT}`);
console.log(failures ? `${failures} check(s) failed` : misses ? `In sync within ${LIMIT_MS} ms; ${misses} missed the ${TARGET_MS} ms target` : `All within ${TARGET_MS} ms`);
process.exit(failures ? 1 : 0);
