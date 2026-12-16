/**
 * Sync check: runs the built app in headless Chromium and fails if tracks, metronome
 * clicks and recorded clips disagree. `npm run test:sync` (needs Chromium or Chrome;
 * set CHROME_PATH if it is not found).
 *
 * The metronome is connected straight to the recorder in place of the microphone, so its
 * clicks must be found exactly on the beat. Only the metronome: earlier clips play along
 * and contain clicks of their own. (Past: all output, through a MediaStream, which added
 * those echoes and a delay of its own.)
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DIST = path.resolve(process.argv[2] ?? 'dist');
const BAR = 2; // default song: 120 bpm, 4/4
const MAX_SCHEDULE_MS = 1;
const MAX_CLICK_MS = 0.5;
/** Default head: the sound kept from before the punch-in. It must never be cut short. */
const HEAD_S = 0.5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = [process.env.CHROME_PATH, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']
    .find((c) => c && spawnSync(c, ['--version']).status === 0);
if (!chrome) throw new Error('Chromium not found. Set CHROME_PATH.');
if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error(`No build in ${DIST}. Run npm run build first.`);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    const file = path.join(DIST, url === '/' ? 'index.html' : url);
    if (!file.startsWith(DIST) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

/** Runs in the page before the app: records what it schedules and loops its output back. */
function hook() {
    const events = (window.__sync = []);
    const taps = new WeakMap();
    const connect = AudioNode.prototype.connect;
    const tap = (ctx) => {
        if (!taps.has(ctx)) taps.set(ctx, ctx.createGain());
        return taps.get(ctx);
    };
    AudioNode.prototype.connect = function (target, ...rest) {
        if (target instanceof AudioDestinationNode && this instanceof AudioWorkletNode) connect.call(this, tap(this.context));
        return connect.call(this, target, ...rest);
    };
    const silence = () => window.__audioContext.createMediaStreamDestination().stream;
    navigator.mediaDevices.getUserMedia = async () => silence();
    // A fresh node each time, as with a real microphone, so that disconnecting it is safe.
    AudioContext.prototype.createMediaStreamSource = function () {
        const mic = this.createGain();
        connect.call(tap(this), mic);
        return mic;
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, ...rest) {
        events.push({ type: 'SOURCE', when, now: this.context.currentTime });
        return start.call(this, when, ...rest);
    };
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (m, ...rest) {
        if (m?.type === 'START_AT' || m?.type === 'START_RECORDING') events.push({ ...m, sr: window.__audioContext.sampleRate, out: window.__audioContext.outputLatency });
        return post.call(this, m, ...rest);
    };
    const createURL = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
        if (blob.type === 'audio/wav') window.__wav = blob;
        return createURL.call(this, blob);
    };
    const log = console.log;
    console.log = function (...args) {
        if (args[0] === 'RECORDING_DELTA') events.push({ type: 'CLIP', ...args[1] });
        return log.apply(this, args);
    };
}

/** In the page: start time (s) of every click in the last clip. */
async function clickOnsets() {
    const data = await (await window.__wav.arrayBuffer());
    const buffer = await new OfflineAudioContext(1, 1, window.__audioContext.sampleRate).decodeAudioData(data);
    const x = buffer.getChannelData(0);
    const onsets = [];
    let last = -1e9;
    for (let i = 0; i < x.length; i++) {
        if (Math.abs(x[i]) < 0.05) continue;
        if (i - last > buffer.sampleRate * 0.1) onsets.push(i / buffer.sampleRate);
        last = i;
    }
    return onsets;
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'awnn-sync-'));
// DevTools over a pipe: no port, and no WebSocket needed.
const browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let failures = 0;
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) failures++; };

try {
    let id = 0; let buffered = ''; let session;
    const waiting = new Map();
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        waiting.set(++id, { resolve, reject });
        browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + '\0');
    });
    browser.stdio[4].on('data', (chunk) => {
        buffered += chunk;
        const parts = buffered.split('\0');
        buffered = parts.pop();
        for (const m of parts.map((p) => JSON.parse(p))) {
            if (m.method === 'Page.javascriptDialogOpening') { check(false, `dialog: ${m.params.message}`); void send('Page.handleJavaScriptDialog', { accept: true }); }
            const w = waiting.get(m.id); waiting.delete(m.id);
            if (w) { if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); }
        }
    });
    const run = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
        return r.result.value;
    };
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})()` });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });

    const press = async (button) => {
        const at = await run(`(() => { const r = (${button})?.getBoundingClientRect(); return r && [r.left + r.width / 2, r.top + r.height / 2] })()`);
        if (!at) throw new Error(`Button not found: ${button}`);
        for (const type of ['mousePressed', 'mouseReleased']) { await send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }); await sleep(30); }
    };
    const icon = (names) => `[...document.querySelectorAll('button')].find((b) => b.querySelector('${names}'))`;
    const PLAY = icon('.lucide-play, .lucide-pause');
    const REWIND = icon('.lucide-rewind');
    const record = (n) => `[...document.querySelectorAll('button')].filter((b) => b.querySelector('.lucide-mic'))[${n}]`;
    const events = () => run('window.__sync.splice(0)');
    const trackStart = (list) => list.find((e) => e.type === 'SOURCE' && e.when > e.now + 0.01)?.when;
    const rewind = async () => { await sleep(700); await press(REWIND); await sleep(500); await events(); };

    for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
    await sleep(2500);
    // The last track, so playing back earlier clips never hides a click.
    const REC = record(4);

    const beatError = (clickFrame, sr, startedAt) => { const t = clickFrame / sr - startedAt; return (t - Math.round(t / 0.5) * 0.5) * 1000; };
    const checkClip = async (name, list, startedAt) => {
        const clip = list.find((e) => e.type === 'CLIP');
        const rec = list.find((e) => e.type === 'START_RECORDING');
        if (!clip || !rec || startedAt === undefined) { check(false, `${name}: no clip`); return; }
        const placed = clip.startPos + clip.headLength + clip.latencyCompMs / 1000;
        const real = clip.anchoredFrame / rec.sr - startedAt - BAR;
        check(Math.abs(placed - real) * 1000 < MAX_SCHEDULE_MS, `${name}: clip is ${((placed - real) * 1000).toFixed(2)} ms from where it was recorded`);
        check(Math.abs(clip.headLength - HEAD_S) < 0.001, `${name}: head of ${clip.headLength.toFixed(3)} s kept`);
        const onsets = await run(`(${clickOnsets})()`);
        const errors = onsets.map((o) => { const t = clip.startPos + clip.latencyCompMs / 1000 + o; return (t - Math.round(t / 0.5) * 0.5) * 1000; }).sort((a, b) => a - b);
        check(errors.length >= 3 && errors.every((e) => Math.abs(e) < MAX_CLICK_MS), `${name}: ${errors.length} recorded clicks, ${errors[0]?.toFixed(2)} to ${errors.at(-1)?.toFixed(2)} ms from the beat`);
    };

    await events();
    for (let i = 1; i <= 2; i++) {
        await press(PLAY); await sleep(2500);
        const list = await events();
        const click = list.find((e) => e.type === 'START_AT');
        const error = click && beatError(click.nextBeatFrame, click.sr, trackStart(list));
        check(Math.abs(error) < MAX_SCHEDULE_MS, `play ${i}: clicks ${error?.toFixed(2)} ms from the tracks (output latency ${(click?.out * 1000).toFixed(0)} ms)`);
        const first = click && (click.nextBeatFrame / click.sr - trackStart(list)) * 1000;
        check(Math.abs(first) < MAX_SCHEDULE_MS && click.beatIndex === 0, `play ${i}: the count-in clicks from its first beat (${first?.toFixed(2)} ms)`);
        await press(PLAY); await rewind();
    }
    for (let i = 1; i <= 3; i++) {
        await press(REC); await sleep(5200); await press(REC); await sleep(1500);
        const list = await events();
        const click = list.find((e) => e.type === 'START_AT');
        const error = click && beatError(click.nextBeatFrame, click.sr, trackStart(list));
        check(Math.abs(error) < MAX_SCHEDULE_MS, `record ${i}: clicks ${error?.toFixed(2)} ms from the tracks`);
        await checkClip(`record ${i}`, list, trackStart(list));
        await rewind();
    }
    for (let i = 1; i <= 3; i++) {
        await press(PLAY); await sleep(3500 + i * 137);
        const startedAt = trackStart(await events());
        await press(REC); await sleep(2800); await press(REC); await sleep(1500);
        await checkClip(`record while playing ${i}`, await events(), startedAt);
        await rewind();
    }
    {
        await press(PLAY); await sleep(900);
        const startedAt = trackStart(await events());
        await press(REC); await sleep(4000); await press(REC); await sleep(1500);
        await checkClip('record during the count-in of playback', await events(), startedAt);
        await rewind();
    }
    {
        // Count-in off: Record may start at once, but only with a full head behind it.
        const COUNT_IN = `[...document.querySelectorAll('button')].find((b) => b.title.startsWith('Count-in'))`;
        for (let i = 0; i < 4 && !(await run(`/none/i.test(${COUNT_IN}.title)`)); i++) { await press(COUNT_IN); await sleep(200); }
        check(await run(`/none/i.test(${COUNT_IN}.title)`), 'count-in switched off');
        await events();
        for (const [name, pause] of [['after a pause', 3000], ['again at once', 120], ['again after 0.3 s', 300]]) {
            await sleep(pause);
            const pressed = Date.now();
            await press(REC);
            while (!(await run(`window.__sync.some((e) => e.type === 'START_RECORDING')`)) && Date.now() - pressed < 5000) await sleep(10);
            const waited = Date.now() - pressed;
            await sleep(1600); await press(REC);
            let list = [];
            for (let t = 0; t < 2000 && !list.some((e) => e.type === 'CLIP'); t += 50) { await sleep(50); list = list.concat(await events()); }
            const head = list.find((e) => e.type === 'CLIP')?.headLength;
            check(Math.abs(head - HEAD_S) < 0.001, `count-in off, ${name}: head of ${head?.toFixed(3)} s kept, recording ${waited} ms after the press`);
            check(waited < 900, `count-in off, ${name}: no waiting for the microphone, although a setting was changed`);
        }
        for (let i = 0; i < 4 && !(await run(`/always/i.test(${COUNT_IN}.title)`)); i++) { await press(COUNT_IN); await sleep(200); }
        await rewind();
    }
    for (const [name, wait] of [['early', 900], ['just before the punch-in', 1900]]) {
        await press(REC); await sleep(wait); await press(REC); await sleep(700);
        const clip = (await events()).some((e) => e.type === 'CLIP');
        const notice = await run(`document.querySelector('[role=status]')?.textContent ?? ''`);
        check(!clip && /count-in/.test(notice), `stop ${name}: no clip, message "${notice}"`);
        await rewind();
    }
} finally {
    browser.kill();
    server.close();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll in sync');
process.exit(failures ? 1 : 0);
