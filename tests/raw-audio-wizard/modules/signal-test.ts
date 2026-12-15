import type { TestResult } from '../shared/ui';
import { computeRMS, computeFFT, computeSpectralFlatness } from '../shared/analysis';

export interface SignalTestResult {
  frequencyResponse: number[];
  spectralFlatness: number;
  noiseFloorRms: number;
  noiseFloorVariation: number;
  gainStability: number;
  hasHighpassFilter: boolean;
  hasNoiseSuppression: boolean;
  hasAGC: boolean;
}

export async function testSignalQuality(
  record: (ms: number) => Promise<Float32Array>,
  sampleRate: number,
): Promise<TestResult> {
  try {
    const recorded = await record(2000);
    const halfLen = recorded.length >> 1;
    const firstHalf = recorded.subarray(0, halfLen);
    const secondHalf = recorded.subarray(halfLen);

    const mag = computeFFT(recorded);
    const sf = computeSpectralFlatness(mag);
    const rms1 = computeRMS(firstHalf);
    const rms2 = computeRMS(secondHalf);
    const gainStability = rms1 > 0 ? Math.abs(rms2 - rms1) / rms1 : 0;

    const freqRes = sampleRate / mag.length;
    const lowBins = Math.floor(200 / freqRes);
    const highBins = Math.floor(8000 / freqRes);
    const lowSum = mag.subarray(0, lowBins).reduce((a, b) => a + b, 0);
    const midSum = mag.subarray(lowBins, highBins).reduce((a, b) => a + b, 0);
    const highSum = mag.subarray(highBins).reduce((a, b) => a + b, 0);

    const hasHPF = lowSum < midSum * 0.1;
    const hasNS = highSum < midSum * 0.3;

    const issues: string[] = [];
    if (hasHPF) issues.push('High-pass filter detected (sub-200Hz attenuated)');
    if (hasNS) issues.push('Noise suppression detected (8kHz+ rolled off)');
    if (gainStability > 0.15) issues.push(`AGC possible (gain varies by ${(gainStability * 100).toFixed(0)}%)`);

    if (issues.length > 0) {
      return {
        module: 'signal',
        label: 'Signal quality',
        status: 'fail',
        detail: issues.join('; '),
        data: { spectralFlatness: sf, gainStability, hasHPF, hasNS },
      };
    }
    return {
      module: 'signal',
      label: 'Signal quality',
      status: 'pass',
      detail: `No processing artifacts detected. SF: ${sf.toFixed(3)}, Gain stability: ${(gainStability * 100).toFixed(1)}%`,
      data: { spectralFlatness: sf, gainStability, hasHPF, hasNS },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { module: 'signal', label: 'Signal quality', status: 'fail', detail: `Test failed: ${msg}` };
  }
}
