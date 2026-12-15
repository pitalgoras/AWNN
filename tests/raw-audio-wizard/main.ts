import { detectPlatform, getAudioBackendInference, getExpectedConstraintProfile } from './modules/detector';
import { runAllConstraintTests } from './modules/constraint-test';
import { testSignalQuality } from './modules/signal-test';
import { testAECPresence } from './modules/aec-test';
import { testLatency } from './modules/latency-test';
import { generateRemediation, renderRemediationSteps } from './modules/remediation';
import { renderMatrixTable } from './modules/matrix';
import { WizardRecorder } from './shared/recorder';
import type { TestResult } from './shared/ui';
import { renderProgressBar, renderResults, showToast, CSS } from './shared/ui';

const ALL_MODULES = ['detector', 'constraint', 'signal', 'aec', 'latency'] as const;
type ModuleName = typeof ALL_MODULES[number];

async function main() {
  injectStyles();
  const results: TestResult[] = [];
  const totalModules = ALL_MODULES.length;
  let currentModule = 0;
  const info = detectPlatform();
  let recorder: WizardRecorder | null = null;

  const runBtn = getEl('run-all');
  const statusEl = getEl('status');
  const resultsEl = getEl('results');
  const platformEl = getEl('platform-info');
  const remediationEl = getEl('remediation');
  const moduleButtons = document.querySelectorAll('[data-module]');

  renderPlatformInfo(info, platformEl);

  runBtn?.addEventListener('click', async () => {
    runBtn.setAttribute('disabled', 'true');
    results.length = 0;
    currentModule = 0;
    resultsEl.innerHTML = '';
    remediationEl.innerHTML = '';

    try {
      // Init recorder
      recorder = new WizardRecorder();
      showToast('status', 'Initializing audio...', 'info');
      await recorder.init('/worklets/wizard-recorder.worklet.js');

      // Module A: detection (already done)
      currentModule++;
      renderProgressBar('progress', currentModule, totalModules);

      // Module B: constraint tests
      showToast('status', 'Testing constraints...', 'info');
      const constraintResults = await runAllConstraintTests(info);
      results.push(...constraintResults);
      currentModule++;
      renderProgressBar('progress', currentModule, totalModules);

      // Acquire mic with best constraints
      showToast('status', 'Acquiring microphone...', 'info');
      const profile = getExpectedConstraintProfile(info);
      const constraints = buildMicConstraints(info);
      const settings = await recorder.acquireMic(constraints);

      // Module C: signal quality
      showToast('status', 'Analyzing signal quality...', 'info');
      const signalResult = await testSignalQuality(
        (ms) => recorder!.record(ms),
        (await getSampleRate()),
      );
      results.push(signalResult);
      currentModule++;
      renderProgressBar('progress', currentModule, totalModules);

      // Module D: AEC
      showToast('status', 'Testing AEC presence...', 'info');
      const ctx = await getAudioContext();
      const aecResult = await testAECPresence(
        (ms) => recorder!.record(ms),
        (freq, dur, amp) => recorder!.playTone(freq, dur, amp),
        ctx.sampleRate,
      );
      results.push(aecResult);
      currentModule++;
      renderProgressBar('progress', currentModule, totalModules);

      // Module E: latency
      showToast('status', 'Measuring latency...', 'info');
      const latencyResult = await testLatency(
        (ms) => recorder!.record(ms),
        (freq, dur, amp) => recorder!.playTone(freq, dur, amp),
        ctx,
        ctx.sampleRate,
      );
      results.push(latencyResult);
      currentModule++;
      renderProgressBar('progress', currentModule, totalModules);

      // Results
      renderResults(results, 'results');
      showToast('status', 'Diagnostic complete', 'ok');

      // Remediation
      const steps = generateRemediation(info, results);
      renderRemediationSteps(steps, 'remediation');

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('status', `Error: ${msg}`, 'err');
      renderResults(results, 'results');
    } finally {
      recorder?.close();
      runBtn?.removeAttribute('disabled');
    }
  });

  // Individual module buttons
  moduleButtons.forEach(btn => {
    btn.addEventListener('click', async () => {
      const mod = (btn as HTMLElement).dataset.module as ModuleName | undefined;
      if (!mod) return;
      await runSingleModule(mod, results, recorder);
      renderResults(results, 'results');
    });
  });

  // Matrix render
  renderMatrixTable('matrix-table');
}

async function runSingleModule(
  module: ModuleName,
  results: TestResult[],
  recorder: WizardRecorder | null,
): Promise<void> {
  const info = detectPlatform();
  try {
    switch (module) {
      case 'detector': {
        const platformEl = getEl('platform-info');
        renderPlatformInfo(info, platformEl);
        showToast('status', 'Detection complete', 'ok');
        break;
      }
      case 'constraint': {
        if (!recorder) {
          const r = new WizardRecorder();
          await r.init('/worklets/wizard-recorder.worklet.js');
          const constraintResults = await runAllConstraintTests(info);
          results.push(...constraintResults);
          r.close();
        } else {
          const constraintResults = await runAllConstraintTests(info);
          results.push(...constraintResults);
        }
        showToast('status', 'Constraint tests complete', 'ok');
        break;
      }
      case 'signal': {
        const r = recorder || new WizardRecorder();
        if (!recorder) await r.init('/worklets/wizard-recorder.worklet.js');
        const constraints = buildMicConstraints(info);
        await r.acquireMic(constraints);
        const result = await testSignalQuality(
          (ms) => r.record(ms),
          (await getSampleRate()),
        );
        results.push(result);
        if (!recorder) r.close();
        showToast('status', 'Signal test complete', 'ok');
        break;
      }
      case 'aec': {
        const r = recorder || new WizardRecorder();
        if (!recorder) await r.init('/worklets/wizard-recorder.worklet.js');
        const constraints = buildMicConstraints(info);
        await r.acquireMic(constraints);
        const ctx = await getAudioContext();
        const result = await testAECPresence(
          (ms) => r.record(ms),
          (freq, dur, amp) => r.playTone(freq, dur, amp),
          ctx.sampleRate,
        );
        results.push(result);
        if (!recorder) r.close();
        showToast('status', 'AEC test complete', 'ok');
        break;
      }
      case 'latency': {
        const r = recorder || new WizardRecorder();
        if (!recorder) await r.init('/worklets/wizard-recorder.worklet.js');
        const constraints = buildMicConstraints(info);
        await r.acquireMic(constraints);
        const ctx = await getAudioContext();
        const result = await testLatency(
          (ms) => r.record(ms),
          (freq, dur, amp) => r.playTone(freq, dur, amp),
          ctx,
          ctx.sampleRate,
        );
        results.push(result);
        if (!recorder) r.close();
        showToast('status', 'Latency test complete', 'ok');
        break;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showToast('status', `Error: ${msg}`, 'err');
  }
}

function renderPlatformInfo(info: ReturnType<typeof detectPlatform>, el: HTMLElement | null): void {
  if (!el) return;
  const backend = getAudioBackendInference(info);
  const profile = getExpectedConstraintProfile(info);
  el.innerHTML = `
    <div class="platform-grid">
      <div><strong>Browser:</strong> ${info.browser}</div>
      <div><strong>OS:</strong> ${info.os}</div>
      <div><strong>Mobile:</strong> ${info.isMobile ? 'Yes' : 'No'}</div>
      <div><strong>AudioWorklet:</strong> ${info.audioWorkletSupported ? '✓' : '✗'}</div>
      <div><strong>Audio backend:</strong> ${backend}</div>
      <div><strong>Profile:</strong> ${profile.chromeStyle ? 'Chrome-style' : 'Standard'} constraints</div>
      <div><strong>UA:</strong> <span style="font-size:11px;color:#a1a1aa">${info.userAgent}</span></div>
    </div>
  `;
}

function buildMicConstraints(info: ReturnType<typeof detectPlatform>): MediaTrackConstraints {
  const profile = getExpectedConstraintProfile(info);
  if (profile.chromeStyle) {
    return {
      echoCancellation: { exact: false },
      noiseSuppression: { exact: false },
      autoGainControl: { exact: false },
    } as unknown as MediaTrackConstraints;
  }
  return {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    sampleRate: 48000,
  } as MediaTrackConstraints;
}

async function getSampleRate(): Promise<number> {
  const ctx = new AudioContext();
  const sr = ctx.sampleRate;
  await ctx.close();
  return sr;
}

async function getAudioContext(): Promise<AudioContext> {
  const ctx = new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume();
  return ctx;
}

function getEl(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function injectStyles(): void {
  const style = document.createElement('style');
  style.textContent = CSS + `
    body { background: #0a0a0a; color: #e4e4e7; font-family: monospace; margin: 0; padding: 20px; }
    h1 { color: #fff; font-size: 18px; }
    h2 { color: #a1a1aa; font-size: 14px; margin-top: 20px; }
    .container { max-width: 900px; margin: 0 auto; }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
    .platform-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 12px; }
    .matrix-table { border-collapse: collapse; font-size: 11px; margin: 8px 0; width: 100%; }
    .matrix-table th, .matrix-table td { border: 1px solid #333; padding: 4px 6px; text-align: left; }
    .matrix-table th { background: #1a1a1a; color: #a1a1aa; }
    .remediation-steps { display: flex; flex-direction: column; gap: 8px; }
    .remediation-step { background: #121212; border: 1px solid #333; border-radius: 6px; display: flex; gap: 10px; padding: 10px; }
    .remediation-icon { font-size: 16px; }
    .remediation-body { flex: 1; }
    .remediation-body p { color: #a1a1aa; font-size: 12px; margin: 2px 0; }
    .remediation-body a { color: #93c5fd; font-size: 11px; }
    .module-grid { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
    .module-btn { background: #1a1a1a; border: 1px solid #333; border-radius: 6px; color: #e4e4e7; cursor: pointer; font-size: 12px; padding: 6px 12px; }
    .module-btn:hover { background: #2a2a2a; }
  `;
  document.head.appendChild(style);
}

document.addEventListener('DOMContentLoaded', main);
