export interface PlatformInfo {
  browser: 'chrome' | 'firefox' | 'safari' | 'edge' | 'unknown';
  os: 'windows' | 'macos' | 'linux' | 'ios' | 'android' | 'unknown';
  isMobile: boolean;
  audioWorkletSupported: boolean;
  supportedConstraints: Record<string, boolean>;
  userAgent: string;
}

export function detectPlatform(): PlatformInfo {
  const ua = navigator.userAgent;
  let browser: PlatformInfo['browser'] = 'unknown';
  if (/Chrome/.test(ua) && !/Edg/.test(ua) && !/OPR/.test(ua)) browser = 'chrome';
  else if (/Firefox/.test(ua)) browser = 'firefox';
  else if (/Edg/.test(ua)) browser = 'edge';
  else if (/Safari/.test(ua) || /AppleWebKit/.test(ua)) browser = 'safari';

  let os: PlatformInfo['os'] = 'unknown';
  if (/Windows/.test(ua)) os = 'windows';
  else if (/Mac OS/.test(ua) && !/like Mac/.test(ua)) os = 'macos';
  else if (/Linux/.test(ua) && !/Android/.test(ua)) os = 'linux';
  else if (/Android/.test(ua)) os = 'android';
  else if (/like Mac OS/.test(ua) && /Mobile/.test(ua)) os = 'ios';

  const isMobile = /Mobile|Android|iPhone|iPad|iPod/.test(ua);
  const audioWorkletSupported = typeof AudioContext !== 'undefined' && !!AudioContext.prototype.audioWorklet;
  const supportedConstraints = navigator.mediaDevices?.getSupportedConstraints() ?? {};

  return { browser, os, isMobile, audioWorkletSupported, supportedConstraints, userAgent: ua };
}

export function getTwoLetterCode(info: PlatformInfo): string {
  const browserMap = { chrome: 'C', firefox: 'F', safari: 'S', edge: 'E', unknown: '?' };
  const osMap = { windows: 'W', macos: 'M', linux: 'L', ios: 'I', android: 'A', unknown: '?' };
  return `${browserMap[info.browser]}${osMap[info.os]}`;
}

export function getAudioBackendInference(info: PlatformInfo): string {
  if (info.browser === 'firefox' && info.os === 'linux') {
    return 'pulse-rust (Firefox default Linux backend) via pipewire-pulse bridge';
  }
  if (info.browser === 'chrome' && info.os === 'linux') {
    return 'PulseAudio / PipeWire (via Chrome ADM)';
  }
  if (info.os === 'macos' || info.os === 'ios') {
    return 'CoreAudio / AudioUnit';
  }
  if (info.os === 'windows') {
    return 'WASAPI';
  }
  if (info.os === 'android') {
    return 'AAudio / OpenSL';
  }
  return 'unknown';
}

export function getExpectedConstraintProfile(info: PlatformInfo): { chromeStyle: boolean; needsSampleRate: boolean; supportsExact: boolean; supportsGoog: boolean } {
  const isChrome = info.browser === 'chrome' || info.browser === 'edge';
  return {
    chromeStyle: isChrome,
    needsSampleRate: !isChrome,
    supportsExact: isChrome || info.browser === 'safari',
    supportsGoog: isChrome,
  };
}
