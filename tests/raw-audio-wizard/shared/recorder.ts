export class WizardRecorder {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;

  async init(workletModuleUrl: string): Promise<void> {
    this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    await this.ctx.audioWorklet.addModule(workletModuleUrl);
  }

  async acquireMic(constraints: MediaTrackConstraints): Promise<MediaTrackSettings> {
    if (!this.ctx) throw new Error('Not initialized');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
    const track = this.stream.getAudioTracks()[0];
    const settings = track.getSettings();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.workletNode = new AudioWorkletNode(this.ctx, 'wizard-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
    });
    this.source.connect(this.workletNode);
    return settings;
  }

  async record(durationMs: number): Promise<Float32Array> {
    if (!this.workletNode || !this.ctx) throw new Error('Not initialized');
    return new Promise((resolve, reject) => {
      const chunks: Float32Array[] = [];
      const sampleRate = this.ctx!.sampleRate;
      const totalSamples = Math.floor(sampleRate * durationMs / 1000);

      this.workletNode!.port.onmessage = (ev: MessageEvent) => {
        if (ev.data.type === 'record-data') {
          chunks.push(new Float32Array(ev.data.buffer));
          const accumulated = chunks.reduce((sum, c) => sum + c.length, 0);
          if (accumulated >= totalSamples) {
            const result = new Float32Array(totalSamples);
            let offset = 0;
            for (const chunk of chunks) {
              const len = Math.min(chunk.length, totalSamples - offset);
              result.set(chunk.subarray(0, len), offset);
              offset += len;
              if (offset >= totalSamples) break;
            }
            resolve(result);
          }
        } else if (ev.data.type === 'record-error') {
          reject(new Error(ev.data.message));
        }
      };
      this.workletNode!.port.postMessage({ type: 'start-record', durationMs, sampleRate });
    });
  }

  async playTone(frequency: number, durationMs: number, amplitude = 0.3): Promise<void> {
    if (!this.ctx) throw new Error('Not initialized');
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * durationMs / 1000);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.sin(2 * Math.PI * frequency * i / sampleRate) * amplitude;
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    source.start();
    return new Promise(r => { source.onended = () => r(); });
  }

  close(): void {
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.workletNode) {
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.ctx) {
      this.ctx.close();
      this.ctx = null;
    }
  }
}
