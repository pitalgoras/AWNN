import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeMic, identifySetup, openMicrophone, realDefault, type DeviceLike } from '../src/setup';

const dev = (kind: string, label: string, deviceId: string, groupId = ''): DeviceLike => ({ kind: `audio${kind}`, label, deviceId, groupId });

/** As reported by the A14 on 2026-12-16. IDs stand for Chromium's fixed numbers. */
const phone = (...names: string[]) => [dev('input', 'Default', 'default'), ...names.map((n) => dev('input', n, `id-${n}`)), dev('output', 'Default', 'default')];
const a14 = phone('Headset earpiece', 'Bluetooth headset', 'Speakerphone');
/** As reported by the development computer (Linux). */
const linux = [dev('input', 'Default', 'default', 'g0'), dev('input', 'Built-in Audio Analogue Stereo', 'mic1', 'g1'), dev('output', 'Default', 'default', 'default'), dev('output', 'Built-in Audio Analogue Stereo', 'out1', 'g1')];
const windows = (defaultMic: string, defaultOut: string) => [
  dev('input', `Default - ${defaultMic}`, 'default', `g-${defaultMic}`), dev('input', 'USB mic', 'usb', 'g-USB mic'), dev('input', 'Laptop mic', 'lap', 'g-Laptop mic'),
  dev('output', `Default - ${defaultOut}`, 'default', `g-${defaultOut}`), dev('output', 'Earbuds', 'ear', 'g-Earbuds'), dev('output', 'Speakers', 'spk', 'g-Speakers'),
];

describe('which device is behind "default"', () => {
  it('follows Chromium\'s order on Android', () => {
    expect(realDefault(a14, 'audioinput')?.label).toBe('Bluetooth headset');
    expect(realDefault(phone('Headset earpiece', 'Speakerphone'), 'audioinput')?.label).toBe('Speakerphone');
    expect(realDefault(phone('Bluetooth headset', 'Wired headset', 'Speakerphone'), 'audioinput')?.label).toBe('Wired headset');
  });
  it('takes the only one, or the one in the same group, or the one named in the label', () => {
    expect(realDefault(linux, 'audioinput')?.deviceId).toBe('mic1');
    expect(realDefault(windows('USB mic', 'Earbuds'), 'audiooutput')?.deviceId).toBe('ear');
    expect(realDefault(windows('USB mic', 'Earbuds').map((d) => ({ ...d, groupId: '' })), 'audioinput')?.deviceId).toBe('usb');
  });
  it('does not guess', () => {
    expect(realDefault([...linux, dev('input', 'Other', 'mic2', 'g2')], 'audioinput')).toBeNull();
  });
});

describe('identifySetup', () => {
  const key = (d: DeviceLike[], processing = false, opened?: string) => identifySetup(d, processing, opened).key;

  it('is the same for the same devices, whatever the order, group IDs or way of opening', () => {
    expect(key([...a14].reverse())).toBe(key(a14));
    expect(key(windows('USB mic', 'Earbuds').map((d) => ({ ...d, groupId: `${d.groupId}-next-visit` })))).toBe(key(windows('USB mic', 'Earbuds')));
    expect(key(a14, false, 'default')).toBe(key(a14, false, 'id-Bluetooth headset'));
  });
  it('changes with the microphone, the output and the processing', () => {
    const w = windows('USB mic', 'Earbuds');
    const keys = [key(w), key(windows('Laptop mic', 'Earbuds')), key(windows('USB mic', 'Speakers')), key(w, true)];
    expect(new Set(keys).size).toBe(keys.length);
    expect(key(w, false, 'lap')).toBe(keys[1]); // opened by name, or by being the default
    expect(key(phone('Headset earpiece', 'Speakerphone'))).not.toBe(key(a14));
  });
  it('tells the phone\'s microphone with Bluetooth earbuds from the same microphone without', () => {
    expect(key(a14, false, 'id-Speakerphone')).not.toBe(key(phone('Headset earpiece', 'Speakerphone'), false, 'id-Speakerphone'));
    expect(key(phone('Speakerphone', 'Bluetooth headset', 'Headset earpiece'), false, 'id-Speakerphone')).toBe(key(a14, false, 'id-Speakerphone')); // Android changes the order
  });
  it('ignores devices that are only plugged in, when it knows which ones are used', () => {
    expect(key([...windows('USB mic', 'Earbuds'), dev('output', 'Monitor', 'hdmi', 'g9')])).toBe(key(windows('USB mic', 'Earbuds')));
  });
  it('takes any change for another setup when the browser does not tell which output is used', () => {
    const two = [...linux, dev('output', 'Earbuds', 'bt', 'g5')];
    expect(key([...two, dev('output', 'Monitor', 'hdmi', 'g9')])).not.toBe(key(two));
  });
  it('names the setup and says when the ID is only a type', () => {
    expect(identifySetup(a14, false)).toMatchObject({ name: 'Bluetooth microphone: earbuds, headset or other', typeOnly: true });
    expect(identifySetup(linux, false)).toMatchObject({ name: 'Built-in Audio Analogue Stereo', typeOnly: false });
    expect(identifySetup(windows('USB mic', 'Earbuds'), false).name).toBe('USB mic + Earbuds');
  });
});

describe('describeMic', () => {
  const name = (label: string, list: DeviceLike[]) => describeMic(list.find((d) => d.label === label)!, list);
  it('explains Android\'s names, which describe a call and not a microphone', () => {
    expect(name('Headset earpiece', a14).name).toMatch(/^Phone's own microphone/);
    expect(name('Speakerphone', a14).name).toMatch(/^Phone's own microphone/);
    expect(name('Headset earpiece', a14).name).not.toBe(name('Speakerphone', a14).name);
    expect(name('Bluetooth headset', a14).name).toMatch(/earbuds, headset or other/);
    expect(name('Bluetooth headset', a14).detail).toContain('"Bluetooth headset"');
  });
  it('leaves real device names alone', () => {
    expect(name('USB mic', windows('USB mic', 'Earbuds'))).toEqual({ name: 'USB mic', detail: '' });
    expect(describeMic(dev('input', 'Bluetooth headset', 'x'), [dev('input', 'Bluetooth headset', 'x'), dev('input', 'Laptop mic', 'y')]).name).toBe('Bluetooth headset');
  });
});

describe('openMicrophone', () => {
  afterEach(() => vi.unstubAllGlobals());
  const browser = (devices: DeviceLike[], userAgent: string, refuse: (c: MediaTrackConstraints) => string | null = () => null) => {
    const asked: MediaTrackConstraints[] = [];
    vi.stubGlobal('navigator', {
      userAgent,
      mediaDevices: {
        enumerateDevices: async () => devices,
        getUserMedia: async ({ audio }: { audio: MediaTrackConstraints }) => {
          asked.push(audio);
          const no = refuse(audio);
          if (no) throw Object.assign(new Error(no), { name: no });
          return { getAudioTracks: () => [{ getSettings: () => ({ deviceId: (audio.deviceId as { exact: string } | undefined)?.exact ?? 'default' }) }] };
        },
      },
    });
    return asked;
  };

  it('opens the device behind the default by its own ID', async () => {
    const asked = browser(a14, 'Chrome/158');
    const { setup } = await openMicrophone({ processing: false, sampleRate: 48000 });
    expect(asked).toEqual([{ deviceId: { exact: 'id-Bluetooth headset' }, echoCancellation: { exact: false }, noiseSuppression: { exact: false }, autoGainControl: { exact: false } }]);
    expect(setup.micId).toBe('id-Bluetooth headset');
  });
  it('falls back when the device has gone or the sample rate is refused', async () => {
    const asked = browser(linux, 'Firefox/150', (c) => (c.deviceId || c.sampleRate ? 'OverconstrainedError' : null));
    await openMicrophone({ processing: false, sampleRate: 48000 });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  });
  it('does not ask again after a refusal, nor replace a microphone that was asked for', async () => {
    const asked = browser(linux, 'Chrome/158', () => 'NotAllowedError');
    await expect(openMicrophone({ processing: false })).rejects.toThrow('NotAllowedError');
    expect(asked).toHaveLength(1);
    browser(linux, 'Chrome/158', () => 'NotFoundError');
    await expect(openMicrophone({ processing: false, deviceId: 'gone' })).rejects.toThrow('NotFoundError');
  });
});
