import { afterEach, describe, expect, it, vi } from 'vitest';
import WebAudioPlayer from './webaudio';

const fakeContext = (decode: () => Promise<unknown>) => ({
  state: 'suspended',
  sampleRate: 48000,
  currentTime: 0,
  destination: {},
  createGain: () => ({ gain: { value: 1 }, connect: () => {}, disconnect: () => {} }),
  createBuffer: (_channels: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) }),
  decodeAudioData: decode,
}) as unknown as AudioContext;

describe('WebAudioPlayer loading', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reports ready with silence when the browser cannot decode the audio', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const player = new WebAudioPlayer(fakeContext(() => Promise.reject(new Error('Decoding failed'))));
    const ready = new Promise<void>((resolve) => player.addEventListener('loadedmetadata', resolve, { once: true }));
    player.src = 'data:audio/wav;base64,AAAA';
    await ready;
    expect(player.duration).toBeCloseTo(1 / 48000);
    expect(player.getChannelData()?.[0]).toHaveLength(1);
    expect(error).toHaveBeenCalledOnce();
  });
});
