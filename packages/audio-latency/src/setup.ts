/**
 * Opens the microphone and recognises the audio setup: which microphone, which output,
 * and whether the browser processes the sound. Same setup, same delay, so this is what
 * a measured delay is filed under. Browser-reported latency is no part of it.
 *
 * How unique the IDs are (Chromium's source, 2026-12): one per device on computers. On
 * Android phones one per TYPE: every Bluetooth headset has the same ID and the name
 * "Bluetooth headset". Group IDs change with every page load, so they only help to
 * compare devices within one list.
 */
export interface DeviceLike { kind: string; deviceId: string; groupId: string; label: string }

export interface AudioSetup {
  /** Stays the same between visits, until the site's data is cleared. */
  key: string;
  /** For people. */
  name: string;
  /** The microphone's real ID, if the browser tells. */
  micId: string | null;
  /** The browser names only a type of device (Android): two different headsets look the same. */
  typeOnly: boolean;
}

/** Chromium's fixed names on Android phones, in the order in which its default picks them. */
const ANDROID_DEFAULT_ORDER = ['Wired headset', 'USB audio', 'Bluetooth headset', 'Speakerphone'];
const ANDROID_NAMES = [...ANDROID_DEFAULT_ORDER, 'Headset earpiece'];

/**
 * What those names mean. They describe a way of routing the sound, not a microphone:
 * "Headset earpiece" has nothing to do with a headset (on a Samsung A14 it is the
 * phone's own microphone, with the sound still in the Bluetooth earbuds).
 */
const ANDROID_MEANING: Record<string, { name: string; detail: string }> = {
  'Headset earpiece': { name: "Phone's own microphone (as in a call held to the ear)", detail: 'Usually the one at the bottom edge.' },
  Speakerphone: { name: "Phone's own microphone (as in a hands-free call)", detail: 'May be another of the phone\'s microphones than in the call position.' },
  'Bluetooth headset': { name: 'Bluetooth microphone: earbuds, headset or other', detail: 'Chrome does not say which kind or model. Earbuds normally have one microphone on at a time, in one of the two.' },
  'Wired headset': { name: 'Wired headphones or headset', detail: 'If they have no microphone, Android uses one of the phone\'s.' },
  'USB audio': { name: 'USB device: interface, headset or microphone', detail: 'Chrome does not say which.' },
};

/** A microphone in words people can use. Says what is known, and the options where it is not. */
export function describeMic(mic: DeviceLike, all: DeviceLike[]): { name: string; detail: string } {
  const real = all.filter((d) => d.kind === 'audioinput' && !isPlaceholder(d.deviceId));
  if (isAndroidList(real) && ANDROID_MEANING[mic.label]) {
    const m = ANDROID_MEANING[mic.label];
    return { name: m.name, detail: `${m.detail} Chrome calls it "${mic.label}".` };
  }
  return { name: mic.label || 'Unnamed microphone', detail: '' };
}

const isPlaceholder = (id: string) => id === '' || id === 'default' || id === 'communications';
const isAndroidList = (real: DeviceLike[]) => real.length > 0 && real.every((d) => ANDROID_NAMES.includes(d.label));

/** The device behind the browser's "default", or null if the browser does not tell. */
export function realDefault(devices: DeviceLike[], kind: 'audioinput' | 'audiooutput'): DeviceLike | null {
  const all = devices.filter((d) => d.kind === kind);
  const real = all.filter((d) => !isPlaceholder(d.deviceId));
  if (real.length <= 1) return real[0] ?? null;
  if (isAndroidList(real)) {
    for (const name of ANDROID_DEFAULT_ORDER) { const d = real.find((r) => r.label === name); if (d) return d; }
  }
  const placeholder = all.find((d) => d.deviceId === 'default');
  if (!placeholder) return null;
  const only = (found: DeviceLike[]) => (found.length === 1 ? found[0] : null);
  return only(real.filter((d) => d.groupId !== '' && d.groupId === placeholder.groupId))
    ?? only(real.filter((d) => d.label !== '' && placeholder.label.endsWith(` - ${d.label}`))); // "Default - Speakers (…)"
}

export function identifySetup(devices: DeviceLike[], processing: boolean, openedId?: string): AudioSetup {
  const inputs = devices.filter((d) => d.kind === 'audioinput' && !isPlaceholder(d.deviceId));
  const outputs = devices.filter((d) => d.kind === 'audiooutput' && !isPlaceholder(d.deviceId));
  const mic = inputs.find((d) => d.deviceId === openedId) ?? realDefault(devices, 'audioinput');
  const output = realDefault(devices, 'audiooutput');
  // Where the browser does not tell which one is in use, any change in the list counts as another setup.
  const all = (list: DeviceLike[]) => `any of ${list.map((d) => d.deviceId).sort().join(',')}`;
  // Android names no output at all. What it offers as microphones is the only trace of it: the same
  // phone microphone had 509 ms with Bluetooth earbuds and 376 ms with a Bluetooth speaker.
  const typeOnly = isAndroidList(inputs);
  const out = typeOnly ? `with ${inputs.map((d) => d.deviceId).sort().join(',')}` : output?.deviceId ?? (outputs.length ? all(outputs) : 'with microphone');
  const names = [mic ? describeMic(mic, devices).name : 'Microphone', output?.label].filter((n, i, a): n is string => !!n && a.indexOf(n) === i);
  return {
    key: [mic?.deviceId ?? all(inputs), out, processing ? 'processed' : 'raw'].join('|'),
    name: names.join(' + '),
    micId: mic?.deviceId ?? null,
    typeOnly,
  };
}

/** The setup in use now, without opening anything. Null until the microphone was allowed once. */
export async function currentSetup(processing: boolean, openedId?: string): Promise<AudioSetup | null> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  if (!devices.some((d) => d.kind === 'audioinput' && d.label && d.deviceId)) return null;
  return identifySetup(devices, processing, openedId);
}

export interface OpenOptions {
  processing: boolean;
  sampleRate?: number;
  /** A microphone to use. Otherwise the device behind the default is opened by its own ID. */
  deviceId?: string;
  /** Leave the choice to the browser, for comparison. */
  asDefault?: boolean;
}

export async function openMicrophone({ processing, sampleRate, deviceId, asDefault }: OpenOptions): Promise<{ stream: MediaStream; setup: AudioSetup }> {
  const media = navigator.mediaDevices;
  const id = deviceId ?? (asDefault ? undefined : realDefault(await media.enumerateDevices(), 'audioinput')?.deviceId);
  const device: MediaTrackConstraints = id ? { deviceId: { exact: id } } : {};
  // Chromium honours "exact"; other browsers refuse it here, and want the context's sample rate.
  const chromium = /Chrome/.test(navigator.userAgent);
  const off = chromium ? { exact: false } : false;
  const sound: MediaTrackConstraints = processing
    ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : { echoCancellation: off, noiseSuppression: off, autoGainControl: off, ...(chromium || !sampleRate ? {} : { sampleRate }) };
  let stream: MediaStream;
  try {
    stream = await media.getUserMedia({ audio: { ...device, ...sound } });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    // Refused by the person, or a microphone that was asked for by name: say so.
    if (name === 'NotAllowedError' || name === 'SecurityError' || deviceId) throw e;
    // The device has just gone, or the sample rate is refused: whatever is there now.
    stream = await media.getUserMedia({ audio: processing ? true : { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  }
  const opened = stream.getAudioTracks()[0]?.getSettings().deviceId;
  return { stream, setup: identifySetup(await media.enumerateDevices(), processing, opened) };
}
