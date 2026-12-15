export {
  computeRMS,
  peakAmplitude,
  shortTermEnergy,
  detectPeaks,
  crestFactor,
  normalizeCrossCorrelation,
  peakToNoiseRatio,
  generateNoise,
  biquadBP,
  biquadHP,
  detectTrailingEdge,
  findBestShift,
  validatePeriodicity,
  mulberry32,
} from '../../calibration-test/analysis';

export function computeFFT(signal: Float32Array): Float32Array {
  const n = Math.pow(2, Math.ceil(Math.log2(signal.length)));
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  re.set(signal);
  fft(re, im);
  const mag = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
  }
  return mag;
}

function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  if (n <= 1) return;
  const half = n >> 1;
  const reEven = new Float32Array(half);
  const imEven = new Float32Array(half);
  const reOdd = new Float32Array(half);
  const imOdd = new Float32Array(half);
  for (let i = 0; i < half; i++) {
    reEven[i] = re[i * 2];
    imEven[i] = im[i * 2];
    reOdd[i] = re[i * 2 + 1];
    imOdd[i] = im[i * 2 + 1];
  }
  fft(reEven, imEven);
  fft(reOdd, imOdd);
  for (let k = 0; k < half; k++) {
    const t = -2 * Math.PI * k / n;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const reT = reOdd[k] * cos - imOdd[k] * sin;
    const imT = reOdd[k] * sin + imOdd[k] * cos;
    re[k] = reEven[k] + reT;
    im[k] = imEven[k] + imT;
    re[k + half] = reEven[k] - reT;
    im[k + half] = imEven[k] - imT;
  }
}

export function computeSpectralFlatness(magnitude: Float32Array): number {
  const n = magnitude.length;
  let logSum = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.max(magnitude[i], 1e-10);
    logSum += Math.log(v);
    sum += v;
  }
  const geometricMean = Math.exp(logSum / n);
  const arithmeticMean = sum / n;
  return arithmeticMean > 0 ? geometricMean / arithmeticMean : 0;
}

export function computeNoiseFloor(signal: Float32Array, windowMs: number, sampleRate: number): Float32Array {
  const windowSize = Math.floor(windowMs / 1000 * sampleRate);
  const hopSize = windowSize >> 1;
  const out: number[] = [];
  for (let i = 0; i < signal.length - windowSize; i += hopSize) {
    let sumSq = 0;
    for (let j = 0; j < windowSize; j++) sumSq += signal[i + j] * signal[i + j];
    out.push(Math.sqrt(sumSq / windowSize));
  }
  return new Float32Array(out);
}
