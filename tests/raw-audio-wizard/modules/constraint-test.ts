import type { PlatformInfo } from './detector';
import type { TestResult } from '../shared/ui';

export interface ConstraintTestResult {
  actual: MediaTrackSettings;
  requested: Record<string, unknown>;
  mismatches: string[];
  exactThrew: boolean;
  googRejected: boolean;
  sampleRateMatched: boolean;
}

function getDefaultConstraints(info: PlatformInfo): Record<string, unknown> {
  const isChrome = info.browser === 'chrome';
  if (isChrome) {
    return {
      echoCancellation: { exact: false },
      noiseSuppression: { exact: false },
      autoGainControl: { exact: false },
    };
  }
  return {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
}

async function tryGetUserMedia(constraints: MediaTrackConstraints): Promise<MediaStream | null> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: constraints });
  } catch {
    return null;
  }
}

export async function testExactConstraint(info: PlatformInfo): Promise<TestResult> {
  if (info.browser === 'firefox') {
    const stream = await tryGetUserMedia({ echoCancellation: { exact: false } as unknown as MediaTrackConstraints });
    if (!stream) {
      return { module: 'constraint', label: 'exact: false support', status: 'warn', detail: 'Firefox throws OverconstrainedError with { exact: false } — expected, using ideal constraints instead' };
    }
    stream.getTracks().forEach(t => t.stop());
    return { module: 'constraint', label: 'exact: false support', status: 'pass', detail: 'Firefox accepted { exact: false } — unexpected but OK' };
  }
  const stream = await tryGetUserMedia({ echoCancellation: { exact: false } as unknown as MediaTrackConstraints });
  if (!stream) {
    return { module: 'constraint', label: 'exact: false support', status: 'fail', detail: 'Browser does not support { exact: false } constraints' };
  }
  stream.getTracks().forEach(t => t.stop());
  return { module: 'constraint', label: 'exact: false support', status: 'pass', detail: '{ exact: false } works' };
}

export async function testIdealConstraints(info: PlatformInfo): Promise<TestResult> {
  const constraints = getDefaultConstraints(info);
  const stream = await tryGetUserMedia(constraints as MediaTrackConstraints);
  if (!stream) {
    return { module: 'constraint', label: 'Ideal constraints', status: 'fail', detail: `getUserMedia failed with: ${JSON.stringify(constraints)}` };
  }
  const track = stream.getAudioTracks()[0];
  const settings = track.getSettings();
  stream.getTracks().forEach(t => t.stop());

  const mismatches: string[] = [];
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const) {
    if (settings[key] === true) mismatches.push(`${key} is true despite requesting false`);
  }

  if (mismatches.length > 0) {
    return { module: 'constraint', label: 'Ideal constraints honored', status: 'fail', detail: `Mismatches: ${mismatches.join('; ')}. getSettings: ${JSON.stringify(settings)}`, data: { settings, mismatches } };
  }
  return { module: 'constraint', label: 'Ideal constraints honored', status: 'pass', detail: `All constraints honored. getSettings: ${JSON.stringify(settings)}`, data: { settings } };
}

export async function testAdvancedConstraints(): Promise<TestResult> {
  const stream = await tryGetUserMedia({
    audio: {
      channelCount: 1,
      advanced: [
        { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      ],
    } as unknown as MediaTrackConstraints,
  });
  if (!stream) {
    return { module: 'constraint', label: 'advanced[] constraints', status: 'warn', detail: 'advanced[] constraints not accepted — may not be supported by this browser' };
  }
  const track = stream.getAudioTracks()[0];
  const settings = track.getSettings();
  stream.getTracks().forEach(t => t.stop());

  if (settings.echoCancellation === false) {
    return { module: 'constraint', label: 'advanced[] constraints', status: 'pass', detail: `Advanced constraints accepted. getSettings: ${JSON.stringify(settings)}` };
  }
  return { module: 'constraint', label: 'advanced[] constraints', status: 'warn', detail: `Advanced constraints accepted but settings show processing: ${JSON.stringify(settings)}` };
}

export async function testGoogFlags(info: PlatformInfo): Promise<TestResult> {
  if (info.browser !== 'chrome') {
    return { module: 'constraint', label: 'goog* flags', status: 'skip', detail: 'Only applicable to Chrome/Chromium' };
  }
  const stream = await tryGetUserMedia({
    googEchoCancellation: false,
    googAutoGainControl: false,
    googNoiseSuppression: false,
    googHighpassFilter: false,
    googTypingNoiseDetection: false,
  } as unknown as MediaTrackConstraints);
  if (!stream) {
    return { module: 'constraint', label: 'goog* flags', status: 'warn', detail: 'goog* flags rejected — may not be available in this Chrome version' };
  }
  stream.getTracks().forEach(t => t.stop());
  return { module: 'constraint', label: 'goog* flags', status: 'pass', detail: 'goog* flags accepted' };
}

export async function runAllConstraintTests(info: PlatformInfo): Promise<TestResult[]> {
  return Promise.all([
    testExactConstraint(info),
    testIdealConstraints(info),
    testAdvancedConstraints(),
    testGoogFlags(info),
  ]);
}
