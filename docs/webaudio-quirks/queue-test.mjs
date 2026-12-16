/**
 * Shows in a real Chromium that a stall of the audio engine leaves a lasting delay on
 * a microphone connection. Silent, and opens no microphone: a second engine plays noise
 * into a MediaStream, which goes through the same queue. See README.md.
 *
 *   node queue-test.mjs [chromium]        (Node 22 or later)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>queue test'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-test-'));
const PORT = 9481;
const browser = spawn(process.argv[2] ?? 'chromium', ['--headless=new', '--no-sandbox', '--mute-audio', '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });

/** Runs in the page. */
const PAGE = async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // "Microphone": noise from a separate engine that never stops.
  const A = new AudioContext(), dest = A.createMediaStreamDestination(); dest.channelCount = 1;
  const nb = A.createBuffer(1, A.sampleRate * 20, A.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() - 0.5;
  const n = A.createBufferSource(); n.buffer = nb; n.loop = true; n.connect(dest); n.start();
  const code = `registerProcessor('two', class extends AudioWorkletProcessor { constructor(){super();this.a=[];this.b=[];this.on=false;this.port.onmessage=()=>{this.a=[];this.b=[];this.on=true}} process(i){ if(this.on){const x=i[0][0],y=i[1][0];for(let k=0;k<128;k++){this.a.push(x?x[k]:0);this.b.push(y?y[k]:0)} if(this.a.length>=48000){this.on=false;this.port.postMessage([this.a,this.b])}} return true } })`;
  const out = [];
  for (const stall of [0, 0, 20, 40, 60, 100, 200, 500]) {
    const B = new AudioContext(); await B.resume(); await B.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const two = new AudioWorkletNode(B, 'two', { numberOfInputs: 2, channelCount: 1 }); two.connect(B.destination);
    const old = B.createMediaStreamSource(dest.stream); old.connect(two, 0, 0); await wait(700);
    const c0 = B.currentTime, p0 = performance.now();
    if (stall) { await B.suspend(); await wait(stall); await B.resume(); }
    await wait(700); const behind = performance.now() - p0 - (B.currentTime - c0) * 1000;
    const fresh = B.createMediaStreamSource(dest.stream); fresh.connect(two, 0, 1); await wait(500);
    const [a, b] = await new Promise((r) => { two.port.onmessage = (e) => r(e.data); two.port.postMessage(0); });
    // how much later does the same sound come out of the old connection?
    let best = -1, lag = 0; for (let l = -2400; l <= 14400; l++) { let s = 0; for (let i = 16000; i < 18000; i++) s += a[i + l] * b[i]; if (s > best) { best = s; lag = l; } }
    out.push(`engine stopped for ${behind.toFixed(0).padStart(4)} ms: old connection ${(lag / 48).toFixed(1).padStart(6)} ms behind a fresh one`); await B.close();
  }
  return out.join('\n');
};
try {
  let version;
  for (let i = 0; i < 60 && !version; i++) version = await fetch(`http://localhost:${PORT}/json/version`).then((r) => r.json()).catch(() => sleep(250));
  const target = await (await fetch(`http://localhost:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await sleep(800);
  const { result } = await send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(${PAGE})()` });
  console.log(version.Browser);
  console.log(result.exceptionDetails?.exception?.description ?? result.result.value);
  ws.close();
} finally {
  browser.kill();
  server.close();
  await sleep(600);
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
