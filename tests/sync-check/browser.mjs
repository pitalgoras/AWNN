/**
 * Shared by the sync check (`run.mjs`) and the real sound test (`real-sound.mjs`): serves the build
 * and drives a browser through DevTools, either headless Chromium on this computer or the
 * browser of an Android phone on a USB cable (`adb`).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const adb = (...a) => {
    const r = spawnSync('adb', a, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`adb ${a.join(' ')}: ${r.error?.message ?? r.stderr.trim()}`);
    return r.stdout.trim();
};

/** Serves the build on 127.0.0.1. Returns its port and a close(). */
export async function serve(dist) {
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error(`No build in ${dist}. Run npm run build first.`);
    const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x').pathname;
        const file = path.join(dist, url === '/' ? 'index.html' : url);
        if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { port: server.address().port, close: () => server.close() };
}

/** Both return { write, onMessage, onLost?, close }: DevTools messages to and from the browser. */
function openDesktop() {
    const chrome = [process.env.CHROME_PATH, 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']
        .find((c) => c && spawnSync(c, ['--version']).status === 0);
    if (!chrome) throw new Error('Chromium not found. Set CHROME_PATH.');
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

async function openPhone(port) {
    if (typeof WebSocket === 'undefined') throw new Error('No WebSocket: run node with --experimental-websocket (Node 20 or later).');
    // The test's own page keeps the screen on, but only once it is open: until then, wait for someone to unlock the phone.
    // Not connected counts as not ready: a cable may be plugged in again.
    const ready = () => { try { return /Awake/.test(adb('shell', 'dumpsys power | grep mWakefulness=')) && !/isKeyguardShowing=true/.test(adb('shell', 'dumpsys window | grep isKeyguardShowing')); } catch { return false; } };
    if (!ready()) {
        console.log('     Waiting for the phone: connect it, unlock it and open the browser (3 minutes at most).');
        for (let i = 0; i < 180 && !ready(); i++) await sleep(1000);
        if (!ready()) throw new Error('The phone stayed locked. Unlock it and open the browser.');
        await sleep(2000);
    }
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

/**
 * Opens a tab of its own and returns helpers for it. On a phone the tab's site data is cleared and
 * the tab closed by close(); a tab left behind by an earlier run is closed first.
 * `onDialog(message)` is told of every alert or confirm, which is then accepted.
 */
export async function openTab({ phone, port, onDialog = () => {} }) {
    const browser = phone ? await openPhone(port) : openDesktop();
    const origin = `http://127.0.0.1:${port}`;
    let id = 0; let session;
    const waiting = new Map();
    let lost = false;
    browser.onLost?.(() => {
        lost = true;
        for (const w of waiting.values()) w.reject(new Error('Connection to the phone lost. Check the cable.'));
    });
    const message = (method, params, sessionId) => new Promise((resolve, reject) => {
        if (lost) { reject(new Error('Connection to the phone lost. Check the cable.')); return; }
        waiting.set(++id, { resolve, reject });
        browser.write(JSON.stringify({ id, method, params, sessionId }));
    });
    /** To the tab. */
    const send = (method, params = {}) => message(method, params, session);
    browser.onMessage((m) => {
        if (m.method === 'Page.javascriptDialogOpening') { if (m.params.type !== 'beforeunload') onDialog(m.params.message); void send('Page.handleJavaScriptDialog', { accept: true }); }
        const w = waiting.get(m.id); waiting.delete(m.id);
        if (w) { if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); }
    });
    const run = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
        return r.result.value;
    };
    if (phone) {
        // Only these tests use 127.0.0.1 on the phone.
        const { targetInfos } = await send('Target.getTargets');
        for (const t of targetInfos) if (t.type === 'page' && /^http:\/\/127\.0\.0\.1:\d+\//.test(t.url)) await send('Target.closeTarget', { targetId: t.targetId });
    }
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await send('Page.enable');
    if (phone) await send('Page.bringToFront');

    /** Taps the middle of the element an expression finds. */
    const press = async (element, hold = 30) => {
        const at = await run(`(() => { const r = (${element})?.getBoundingClientRect(); return r && [r.left + r.width / 2, r.top + r.height / 2] })()`);
        if (!at) throw new Error(`Not found: ${element}`);
        await tap(at, hold);
    };
    const tap = async (at, hold = 30) => {
        for (const type of ['mousePressed', 'mouseReleased']) { await send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }); await sleep(hold); }
    };
    /** On a phone: waits until the tab is the one shown, or fails. */
    const inFront = async () => {
        if (!phone) return;
        for (let i = 0; i < 40 && (await run('document.visibilityState')) !== 'visible'; i++) { await send('Page.bringToFront'); await sleep(500); }
        if (await run('document.visibilityState') !== 'visible') throw new Error('The test tab is not in front. Unlock the phone and open the browser.');
    };
    const close = async () => {
        if (phone && !lost) {
            await Promise.race([(async () => {
                await send('Page.navigate', { url: 'about:blank' });
                await send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
                session = undefined;
                await send('Target.closeTarget', { targetId });
            })().catch(() => {}), sleep(5000)]);
        }
        await browser.close();
    };
    /** Allows the microphone for the served site, so nobody has to tap Allow. False if the browser refuses. */
    const allowMicrophone = () => message('Browser.grantPermissions', { origin, permissions: ['audioCapture'] }).then(() => true, () => false);
    return { origin, send, run, press, tap, inFront, allowMicrophone, close };
}

/** A script for the page: keeps a phone's screen on while the tab is shown. */
export const STAY_ON = `{ const stayOn = () => { if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {}); };
    addEventListener('load', stayOn); document.addEventListener('visibilitychange', stayOn); }`;
