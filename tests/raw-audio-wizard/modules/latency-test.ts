import type { TestResult } from '../shared/ui';
import { normalizeCrossCorrelation } from '../shared/analysis';

export interface LatencyTestResult {
  roundTripMs: number;
  baseLatencyMs: number;
  outputLatencyMs: number;
  jitterMs: number;
}

function computeStdDev(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const sqDiffs = values.map(v => (v - mean) ** 2);
  return Math.sqrt(sqDiffs.reduce((a, b) => a + b, 0) / values.length);
}

export async function testLatency(
  record: (ms: number) => Promise<Float32Array>,
  playTone: (freq: number, dur: number, amp: number) => Promise<void>,
  ctx: AudioContext,
  sampleRate: number,
): Promise<TestResult> {
  try {
    const latencies: number[] = [];

    for (let trial = 0; trial < 3; trial++) {
      const toneFreq = 800 + trial * 200;
      const toneDur = 100;

      const recordPromise = record(1500);
      await playTone(toneFreq, toneDur, 0.4);
      const recorded = await recordPromise;

      const patternLen = Math.floor(sampleRate * toneDur / 1000);
      const pattern = new Float32Array(patternLen);
      for (let i = 0; i < patternLen; i++) {
        pattern[i] = Math.sin(2 * Math.PI * toneFreq * i / sampleRate) * 0.4;
      }

      const corr = normalizeCrossCorrelation(recorded, pattern, recorded.length - patternLen, 0);
      const peakVal = Math.max(...corr.values);
      const peakIdx = corr.values.indexOf(peakVal);
      const latencySamples = peakIdx;
      const latencyMs = (latencySamples / sampleRate) * 1000;
      latencies.push(latencyMs);
    }

    const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;
    const jitter = computeStdDev(latencies);
    const baseLatencyMs = (ctx.baseLatency || 0) * 1000;
    const outputLatencyMs = (ctx.outputLatency as number || 0) * 1000;

    let status: TestResult['status'] = 'pass';
    let detail = `Round-trip: ${avgLatency.toFixed(1)}ms ±${jitter.toFixed(1)}ms`;
    detail += `. baseLatency: ${baseLatencyMs}ms`;
    if (outputLatencyMs > 0) detail += `. outputLatency: ${outputLatencyMs}ms`;

    if (jitter > 15) {
      status = 'warn';
      detail += '. High jitter — audio backend may be unstable.';
    }
    if (avgLatency > 100) {
      status = 'warn';
      detail += '. High latency — consider switching audio backend.';
    }

    return { module: 'latency', label: 'Latency', status, detail, data: { latencies, avgLatency, jitter, baseLatencyMs, outputLatencyMs } };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { module: 'latency', label: 'Latency', status: 'fail', detail: `Test failed: ${msg}` };
  }
}
