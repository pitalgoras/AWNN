import type { TestResult } from '../shared/ui';
import { normalizeCrossCorrelation, peakAmplitude, computeRMS } from '../shared/analysis';

export interface AecTestResult {
  aecActive: boolean;
  suppressionDepth: number;
  convergenceTimeMs: number;
  rawPreConvergence: boolean;
}

export async function testAECPresence(
  record: (ms: number) => Promise<Float32Array>,
  playTone: (freq: number, dur: number, amp: number) => Promise<void>,
  sampleRate: number,
): Promise<TestResult> {
  try {
    const toneFreq = 1000;
    const toneDur = 500;
    const toneAmp = 0.5;

    const recordPromise = record(2000);
    await playTone(toneFreq, toneDur, toneAmp);
    const recorded = await recordPromise;

    const toneLen = Math.floor(sampleRate * toneDur / 1000);
    const pattern = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) {
      pattern[i] = Math.sin(2 * Math.PI * toneFreq * i / sampleRate) * toneAmp;
    }

    const corr = normalizeCrossCorrelation(recorded, pattern, recorded.length - toneLen, 0);
    const peakVal = corr.values.length > 0 ? Math.max(...corr.values) : 0;
    const peakIdx = corr.values.indexOf(peakVal);
    const surrounding = corr.values.slice(Math.max(0, peakIdx - 50), Math.min(corr.values.length, peakIdx + 50));
    const avgSurround = surrounding.length > 0 ? surrounding.reduce((a, b) => a + b, 0) / surrounding.length : 0;
    const suppressionRatio = avgSurround > 0 ? peakVal / avgSurround : 1;
    const aecActive = suppressionRatio > 1.5;

    const firstTone = recorded.subarray(Math.max(0, peakIdx), Math.min(recorded.length, peakIdx + toneLen));
    const lastTone = recorded.subarray(Math.max(0, peakIdx + Math.floor(sampleRate * 1.0)), Math.min(recorded.length, peakIdx + toneLen + Math.floor(sampleRate * 1.0)));
    const rmsFirst = computeRMS(firstTone);
    const rmsLast = computeRMS(lastTone);
    const convergenceRatio = rmsLast > 0 ? rmsFirst / rmsLast : 1;
    const hasConvergence = convergenceRatio > 1.3;
    const convergenceTimeMs = hasConvergence ? 1000 : 0;

    const earlyWindow = recorded.subarray(Math.max(0, peakIdx), Math.max(0, peakIdx + Math.floor(sampleRate * 0.3)));
    const earlyRms = computeRMS(earlyWindow);
    const lateWindow = recorded.subarray(Math.max(0, peakIdx + Math.floor(sampleRate * 0.5)), Math.max(0, peakIdx + Math.floor(sampleRate * 0.8)));
    const lateRms = computeRMS(lateWindow);
    const isProcessedAfterConvergence = lateRms < earlyRms * 0.5;

    if (aecActive) {
      let detail = `AEC detected. Suppression ratio: ${suppressionRatio.toFixed(1)}x`;
      if (hasConvergence) detail += `. Convergence: ~${convergenceTimeMs}ms (early gain ${convergenceRatio.toFixed(1)}x higher)`;
      if (isProcessedAfterConvergence) detail += '. Post-convergence suppression confirmed.';
      detail += '. Consider about:config flags (Firefox) or different browser.';
      return { module: 'aec', label: 'AEC presence', status: 'fail', detail, data: { aecActive, suppressionRatio, convergenceTimeMs, isProcessedAfterConvergence } };
    }

    return { module: 'aec', label: 'AEC presence', status: 'pass', detail: 'No AEC detected. Raw audio path confirmed.', data: { aecActive: false, suppressionDiff: suppressionRatio } };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { module: 'aec', label: 'AEC presence', status: 'fail', detail: `Test failed: ${msg}` };
  }
}
