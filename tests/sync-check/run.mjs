/**
 * Sync check: runs the built app in headless Chromium and fails if tracks, metronome
 * clicks and recorded clips disagree. `npm run test:sync` (needs Chromium or Chrome;
 * set CHROME_PATH if it is not found).
 *
 * The metronome is connected straight to the recorder in place of the microphone, so its
 * clicks must be found exactly on the beat. Only the metronome: earlier clips play along
 * and contain clicks of their own. (Past: all output, through a MediaStream, which added
 * those echoes and a delay of its own.)
 *
 * `npm run test:phone`: the same checks in the browser of an Android phone on a USB cable
 * (USB debugging on, browser open, phone unlocked). Muted, in a tab of its own, with the app served
 * from this computer, so songs and settings of the real site are not touched.
 * `--shots=<folder>` also saves pictures of the notices at the screen's real size.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const PHONE = args.includes('--phone');
const SHOTS = args.find((a) => a.startsWith('--shots='))?.slice('--shots='.length);
const DIST = path.resolve(args.find((a) => !a.startsWith('--')) ?? 'dist');
const BAR = 2; // default song: 120 bpm, 4/4
const MAX_SCHEDULE_MS = 1;
const MAX_CLICK_MS = 0.5;
/** Default head: the sound kept from before the punch-in. It must never be cut short. */
const HEAD_S = 0.5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = !PHONE && [process.env.CHROME_PATH, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']
    .find((c) => c && spawnSync(c, ['--version']).status === 0);
if (!PHONE && !chrome) throw new Error('Chromium not found. Set CHROME_PATH.');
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
function hook(mute) {
    const events = (window.__sync = []);
    const taps = new WeakMap();
    const connect = AudioNode.prototype.connect;
    const tap = (ctx) => {
        if (!taps.has(ctx)) taps.set(ctx, ctx.createGain());
        return taps.get(ctx);
    };
    // On a phone: the screen stays on, the output stays open, but nothing is heard.
    if (mute) {
        const stayOn = () => { if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {}); };
        addEventListener('load', stayOn);
        document.addEventListener('visibilitychange', stayOn);
    }
    const mutes = new WeakMap();
    const muted = (ctx) => {
        if (!mutes.has(ctx)) { const g = ctx.createGain(); g.gain.value = 0; connect.call(g, ctx.destination); mutes.set(ctx, g); }
        return mutes.get(ctx);
    };
    AudioNode.prototype.connect = function (target, ...rest) {
        if (target instanceof AudioDestinationNode && this instanceof AudioWorkletNode) connect.call(this, tap(this.context));
        if (mute && target instanceof AudioDestinationNode) { connect.call(this, muted(this.context)); return target; }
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
        events.push({ type: 'SOURCE', when, offset: rest[0] ?? 0, duration: this.buffer?.duration ?? 0, now: this.context.currentTime });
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

/** In the page: start time (s) of every click in the last clip. A click already sounding when the clip begins has no start in it. */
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
    return onsets.filter((o) => o > 0.002);
}

const port = server.address().port;
const adb = (...a) => {
    const r = spawnSync('adb', a, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`adb ${a.join(' ')}: ${r.error?.message ?? r.stderr.trim()}`);
    return r.stdout.trim();
};

/** Both return { write, onMessage, close }: DevTools messages to and from the browser. */
function openDesktop() {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'awnn-sync-'));
    // DevTools over a pipe: no port, and no WebSocket needed.
    const browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    return {
        write: (text) => browser.stdio[3].write(text + '\0'),
        onMessage: (fn) => {
            let buffered = '';
            browser.stdio[4].on('data', (chunk) => {
                buffered += chunk;
                const parts = buffered.split('\0');
                buffered = parts.pop();
                parts.forEach((p) => fn(JSON.parse(p)));
            });
        },
        close: async () => {
            browser.kill();
            await sleep(500);
            fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        },
    };
}
async function openPhone() {
    if (typeof WebSocket === 'undefined') throw new Error('No WebSocket: use npm run test:phone (Node 20 or later).');
    if (!/Awake/.test(adb('shell', 'dumpsys power | grep mWakefulness='))) throw new Error('The phone is asleep. Unlock it and open the browser.');
    const local = adb('forward', 'tcp:0', 'localabstract:chrome_devtools_remote');
    adb('reverse', `tcp:${port}`, `tcp:${port}`); // the phone's localhost is this computer: a secure page, so the microphone is allowed
    const about = await (await fetch(`http://127.0.0.1:${local}/json/version`)).json();
    console.log(`${adb('shell', 'getprop ro.product.model')}, Android ${adb('shell', 'getprop ro.build.version.release')}, ${about['Android-Package']}, ${about.Browser}`);
    const socket = new WebSocket(about.webSocketDebuggerUrl);
    await new Promise((r, j) => { socket.onopen = r; socket.onerror = () => j(new Error('The browser on the phone does not answer.')); });
    return {
        write: (text) => socket.send(text),
        onMessage: (fn) => { socket.onmessage = (e) => fn(JSON.parse(e.data)); },
        onLost: (fn) => { socket.onclose = fn; },
        close: async () => {
            socket.onclose = null;
            socket.close();
            // Already gone if the cable was pulled.
            try { adb('forward', '--remove', `tcp:${local}`); adb('reverse', '--remove', `tcp:${port}`); } catch { /* nothing left to remove */ }
        },
    };
}
const browser = PHONE ? await openPhone() : openDesktop();
let tidy = async () => {};
let failures = 0;
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); if (!ok) failures++; };

try {
    let id = 0; let session;
    const waiting = new Map();
    let lost = false;
    browser.onLost?.(() => {
        lost = true;
        for (const w of waiting.values()) w.reject(new Error('Connection to the phone lost. Check the cable.'));
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        if (lost) { reject(new Error('Connection to the phone lost. Check the cable.')); return; }
        waiting.set(++id, { resolve, reject });
        browser.write(JSON.stringify({ id, method, params, sessionId: session }));
    });
    browser.onMessage((m) => {
        if (m.method === 'Page.javascriptDialogOpening') { if (m.params.type !== 'beforeunload') check(false, `dialog: ${m.params.message}`); void send('Page.handleJavaScriptDialog', { accept: true }); }
        const w = waiting.get(m.id); waiting.delete(m.id);
        if (w) { if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); }
    });
    const run = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
        return r.result.value;
    };
    if (PHONE) {
        // A tab left behind by a run that lost its connection. Only this test uses 127.0.0.1 on the phone.
        const { targetInfos } = await send('Target.getTargets');
        for (const t of targetInfos) if (t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url)) await send('Target.closeTarget', { targetId: t.targetId });
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await send('Page.enable');
    const ORIGIN = `http://127.0.0.1:${port}`;
    const wide = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await wide();
    if (PHONE) {
        tidy = async () => {
            await send('Page.navigate', { url: 'about:blank' });
            await send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
            session = undefined;
            await send('Target.closeTarget', { targetId });
        };
        await send('Page.bringToFront');
    }
    /** A picture as the phone shows it, then back to the size the checks use. */
    const shot = async (name) => {
        if (!SHOTS) return;
        if (PHONE) { await send('Emulation.clearDeviceMetricsOverride'); await sleep(1500); }
        const { data } = await send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(SHOTS, { recursive: true });
        fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
        if (PHONE) { await wide(); await sleep(1500); }
    };
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${hook})(${PHONE})` });
    await send('Page.navigate', { url: `${ORIGIN}/` });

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
    if (PHONE) {
        for (let i = 0; i < 40 && (await run('document.visibilityState')) !== 'visible'; i++) { await send('Page.bringToFront'); await sleep(500); }
        if (await run('document.visibilityState') !== 'visible') throw new Error('The test tab is not in front. Unlock the phone and open the browser.');
    }
    // The last track, so playing back earlier clips never hides a click.
    const REC = record(4);

    const beatError = (clickFrame, sr, startedAt) => { const t = clickFrame / sr - startedAt; return (t - Math.round(t / 0.5) * 0.5) * 1000; };
    const checkClip = async (name, list, startedAt) => {
        const clip = list.find((e) => e.type === 'CLIP');
        const rec = list.find((e) => e.type === 'START_RECORDING');
        if (!clip || !rec || startedAt === undefined) { check(false, `${name}: ${clip ? 'clip' : 'NO clip'}, ${rec ? 'recording started' : 'recording NOT started'}, tracks started at ${startedAt}, message "${await run(`document.querySelector('[role=status]')?.textContent ?? ''`)}"`); return; }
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

    // ── Playback: one clip full of clicks, and the metronome ────────────────────────
    // With a slow output (Bluetooth): the app used to move tracks that were in time.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
        Object.defineProperty(AudioContext.prototype, 'outputLatency', { get: () => 0.35 });
        navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'm', groupId: 'g', label: 'Test microphone' }];` });
    await run(`(() => { const o = JSON.parse(localStorage.getItem('awnn-settings') ?? '{"state":{},"version":0}'); o.state.preRollMode = 'recording'; o.state.deviceLatencyCache = { 'm|with microphone|raw': { deviceFingerprint: 'm|with microphone|raw', totalRoundtripMs: 0, captureOutputLatencyMs: 0, captureBaseLatencyMs: 0, extraLatencyMs: 0, lastCalibrated: 1, calibrationMethod: 'manual' } }; localStorage.setItem('awnn-settings', JSON.stringify(o)); })()`);
    await send('Page.navigate', { url: `${ORIGIN}/?slow-output` });
    await sleep(1500);
    for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
    await sleep(2500);
    await events();
    await press(REC); await sleep(11000); await press(REC); await sleep(1500);
    const clip = (await events()).find((e) => e.type === 'CLIP');
    if (!clip) check(false, 'playback: no clip to play');
    else {
        let bar = BAR, beat = BAR / 4;
        const round = (x, m) => x - Math.round(x / m) * m;
        /** Every start of the clip must put it where the clicks of the same moment are. */
        const together = (name, list) => {
            const starts = list.filter((e) => e.type === 'SOURCE' && e.duration > 5);
            const clicks = list.filter((e) => e.type === 'START_AT');
            if (!starts.length || !clicks.length) { check(false, `${name}: clip started ${starts.length} times, clicks ${clicks.length}`); return; }
            const errors = starts.map((e, i) => {
                const c = clicks[Math.min(i, clicks.length - 1)];
                return round((e.when - e.offset - clip.startPos - bar) - (c.nextBeatFrame / c.sr - c.beatIndex * beat), bar) * 1000;
            });
            check(starts.length === clicks.length && errors.every((e) => Math.abs(e) < MAX_SCHEDULE_MS), `${name}: ${starts.length} start(s), clip ${errors.map((e) => e.toFixed(2)).join(', ')} ms from the clicks`);
        };
        await rewind();
        await press(PLAY); await sleep(4000);
        together('slow output, play for 4 s', await events());
        await press(REWIND); await sleep(600);
        together('slow output, back to the start while playing', await events());
        // Real clicks on the timeline, on an empty track.
        const box = await run(`(() => { const r = [...document.querySelector('.multitrack-scroll-container').firstElementChild.children].map((e) => e.getBoundingClientRect()).find((r) => r.height > 50 && r.width > 40 && r.width < 3000); return r && [r.left, r.top, r.width, r.height] })()`);
        if (!box) throw new Error('The clip is not on the timeline');
        const inClip = (part) => [box[0] + box[2] * part, box[1] - 100];
        const tap = async (at, hold = 30) => { for (const type of ['mousePressed', 'mouseReleased']) { await send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }); await sleep(hold); } };
        for (const part of [0.5, 0.52, 0.8, 0.2]) { await events(); await tap(inClip(part)); await sleep(400); together(`slow output, tap on the timeline at ${part * 100}% of the clip while playing`, await events()); }

        // The loop button appears after a long press on the clip.
        const onClip = [box[0] + box[2] / 2, box[1] + box[3] / 2];
        await tap(onClip, 800); await sleep(300);
        const LOOP = `[...document.querySelectorAll('button')].find((b) => b.title.startsWith('Loop playback'))`;
        if (!(await run(`!!(${LOOP})`))) check(false, 'loop button not found');
        else {
            await press(LOOP); await events(); await sleep(34000);
            const list = await events();
            together('slow output, loop', list);
            const turns = list.filter((e) => e.type === 'START_AT').map((e) => e.switchFrame / e.sr);
            const gaps = turns.slice(1).map((t, k) => t - turns[k]);
            check(gaps.length > 0 && gaps.every((g) => Math.abs(g - gaps[0]) < 0.001), `slow output, loop: every pass takes the same time (${gaps.map((g) => g.toFixed(4)).join(', ')} s)`);
            await press(LOOP); await sleep(200);
        }

        // Another tempo while playing, through the dialog.
        await press(REWIND); await sleep(600); // the loop may have ended past the clip
        await press(`[...document.querySelectorAll('span')].find((x) => x.textContent === 'BPM')`); await sleep(400); await events();
        const setTempo = (v) => run(`(() => { const i = [...document.querySelectorAll('input[type=range]')].find((x) => x.max === '250'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${v}'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        const button = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('${text}'))`;
        const heading = (text) => `[...document.querySelectorAll('h2')].find((h) => h.textContent === '${text}')`;
        const closeDialog = async () => { await press(`${heading('Tempo and Time Signature')}.parentElement.querySelector('button')`); await sleep(300); };
        const asks = () => run(`!!(${heading('Change the tempo?')})`);
        const openDialog = async () => { await press(`[...document.querySelectorAll('span')].find((x) => x.textContent === 'BPM')`); await sleep(400); };
        const starts = (list) => list.filter((e) => e.type === 'START_AT').length;

        // With clips: nothing changes while adjusting, one question on closing.
        for (const v of [110, 105, 100]) { await setTempo(v); await sleep(150); }
        check(starts(await events()) === 0 && !(await asks()), 'tempo with clips: nothing changes and nothing asks while adjusting');
        await closeDialog();
        check(await asks(), 'tempo with clips: one question when the dialog is closed');
        await press(button('Keep 120 BPM')); await sleep(400);
        check(starts(await events()) === 0 && !(await asks()) && !(await run(`!!(${heading('Tempo and Time Signature')})`)), 'tempo with clips: "Keep" changes nothing and closes');
        await openDialog(); await closeDialog();
        check(!(await asks()), 'tempo with clips: no question when nothing was changed');
        await press(REWIND); await sleep(600);
        await openDialog(); await setTempo(100); await sleep(100); await closeDialog(); await events();
        await press(button('Change to 100 BPM')); await sleep(900);
        bar = 2.4; beat = 0.6;
        together('slow output, 120 to 100 bpm while playing', await events());
        await press(REWIND); await sleep(600);
        await openDialog(); await press(button('3/4')); await sleep(100); await closeDialog(); await events();
        await press(button('Change to 3/4')); await sleep(900);
        bar = 1.8;
        together('slow output, 4/4 to 3/4 while playing', await events());
        await press(PLAY);
    }

    // Play pressed while Record still waits for a slow microphone.
    // Settings written before the app starts: a running app would write its own over them.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.search === '?slow-microphone') { const o = JSON.parse(localStorage.getItem('awnn-settings')); Object.assign(o.state, { bpm: 120, timeSignature: [4, 4], preRollMode: 'always' }); localStorage.setItem('awnn-settings', JSON.stringify(o)); }` });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const open = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = async (c) => { window.__opening = true; await new Promise((r) => setTimeout(r, 1500)); return open(c); }; }` });
    await send('Page.navigate', { url: `${ORIGIN}/?slow-microphone` });
    await sleep(1500);
    for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
    await sleep(2500); await events();
    const used = await run(`(() => { const s = JSON.parse(localStorage.getItem('awnn-settings')).state; return s.bpm + ' bpm, count-in ' + s.preRollMode; })()`);
    check(used === '120 bpm, count-in always', `play while the microphone gets ready: set to ${used}`);
    await press(REC); await sleep(400);
    check(await run(`!!window.__opening && !window.__sync.some((e) => e.type === 'START_RECORDING')`), 'play while the microphone gets ready: Record is waiting');
    const playedAt = Date.now();
    await press(PLAY);
    // Android opens the microphone twice and lets the sound route settle in between: seconds, not a fixed time.
    for (let i = 0; i < 80 && !(await run(`window.__sync.some((e) => e.type === 'START_RECORDING')`)); i++) await sleep(250);
    console.log(`     (recording began ${((Date.now() - playedAt) / 1000).toFixed(1)} s after Play)`);
    await sleep(4500);
    const list = await events();
    check(list.filter((e) => e.type === 'START_AT').length === 1, 'play while the microphone gets ready: playback is not started again');
    await press(REC); await sleep(1500);
    await checkClip('play while the microphone gets ready', list.concat(await events()), trackStart(list));

    // A setup never calibrated: told after the first take, then the take is placed again.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.search === '?uncalibrated') { const o = JSON.parse(localStorage.getItem('awnn-settings')); Object.assign(o.state, { deviceLatencyCache: {}, extraLatencyMs: 0 }); localStorage.setItem('awnn-settings', JSON.stringify(o)); }` });
    await send('Page.navigate', { url: `${ORIGIN}/?uncalibrated` });
    await sleep(1500);
    for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
    await sleep(2500); await events();
    const named = (text) => `[...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('${text}'))`;
    const told = () => run(`document.querySelector('[role=alert]')?.textContent ?? ''`);
    const take = async () => {
        await press(REC);
        for (let i = 0; i < 60 && !(await run(`window.__sync.some((e) => e.type === 'START_RECORDING')`)); i++) await sleep(250);
        await sleep(4500); const during = await told(); await press(REC); await sleep(1500);
        return { clip: (await events()).find((e) => e.type === 'CLIP'), during };
    };
    const first = await take();
    check(first.during === '' && /Test microphone.*never measured/.test(await told()), `uncalibrated: told after the take, not during it ("${await told()}")`);
    await shot('notice');
    await sleep(5000);
    check(/never measured/.test(await told()), 'uncalibrated: the notice stays until it is closed');
    await run(`document.querySelector('[role=alert] button[title=Close]').click()`); await sleep(200);
    await rewind();
    const second = await take();
    check((await told()) === '', 'uncalibrated: told once, not after every take');
    check(Math.abs(second.clip?.latencyCompMs - first.clip?.latencyCompMs) < 60 && second.clip?.hasCache === false, 'uncalibrated: both takes placed by the guess');

    // A new session: calibrate from the notice, then move the take.
    await send('Page.navigate', { url: `${ORIGIN}/?uncalibrated` });
    await sleep(1500);
    for (let i = 0; i < 60 && !(await run(`!!(${record(0)}) && !!(${PLAY}) && !!window.__audioContext`)); i++) await sleep(250);
    await sleep(2500); await events();
    const { clip: guessed } = await take();
    await press(named('Calibrate')); await sleep(500);
    await press(`(${named('Start')}) ?? (${named('Run')}) ?? (${named('Begin')})`);
    const ACCEPT = named('Accept Calibration');
    for (let i = 0; i < 80 && !(await run(`!!(${ACCEPT})`)); i++) await sleep(250);
    await run(`(() => { const i = [...document.querySelectorAll('input[type=range]')].find((x) => Number(x.max) >= 600); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '465'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(200); await press(ACCEPT); await sleep(600);
    const question = await run(`[...document.querySelectorAll('h2')].find((h) => h.textContent === 'Move your last take?')?.parentElement.parentElement.textContent ?? ''`);
    await shot('question');
    const stall = guessed.latencyCompMs - Number(/guessed delay of (\d+) ms/.exec(question)?.[1]);
    const shift = 465 + stall - guessed.latencyCompMs;
    check(/Measured now: 465 ms/.test(question) && question.includes(`${Math.abs(Math.round(shift))} ms ${shift > 0 ? 'earlier' : 'later'}`), `calibrated after a take: asks to move it ("${question}")`);
    await press(named('Move it')); await sleep(600);
    await rewind(); await events();
    await press(PLAY); await sleep(1500);
    {
        const played = await events();
        const c = played.find((e) => e.type === 'START_AT');
        const t = played.find((e) => e.type === 'SOURCE' && Math.abs(e.duration - guessed.headLength) > 0.01 && e.duration > 2);
        const at = t && (t.when - t.offset) - (c.nextBeatFrame / c.sr - c.beatIndex * BAR / 4) - BAR; // where it sounds, in UserTime
        check(Math.abs((at - (guessed.startPos - shift / 1000)) * 1000) < MAX_SCHEDULE_MS, `calibrated after a take: it sounds ${(shift).toFixed(0)} ms earlier than before (${((at - guessed.startPos) * -1000).toFixed(2)})`);
    }
    await press(PLAY); await rewind(); await events();
    const { clip: measured } = await take();
    check(measured?.hasCache && Math.abs(measured.latencyCompMs - 465 - stall) < 60 && (await told()) === '', `calibrated: the next take uses the measured delay (${measured?.latencyCompMs} ms), no notice`);
} finally {
    await Promise.race([tidy().catch(() => {}), sleep(5000)]);
    await browser.close();
    server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll in sync');
process.exit(failures ? 1 : 0);
