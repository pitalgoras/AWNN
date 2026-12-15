interface Chunk {
  data: Float32Array;
  frame: number;
}

export interface ChunkDiagnostic {
  index: number;
  frame: number;
  endFrame: number;
  length: number;
  disposition:
    | 'excluded-too-old'
    | 'included-head-full'
    | 'included-head-partial'
    | 'included-recording';
  offset?: number;
}

export interface FlushResult {
  audioData: Float32Array;
  rollingOffset: number;
  diagnostics: ChunkDiagnostic[];
}

export interface RecordingBufferConfig {
  sampleRate: number;
  rollingBufferDuration?: number;
  accumulatorSize?: number;
}

export class RecordingBuffer {
  private rollingBuffer: Chunk[] = [];
  private accBuffer: Float32Array;
  private accPos = 0;
  private accStartFrame = 0;
  private rollingBufferDuration: number;
  private sampleRate: number;
  private isRecording = false;
  private recordingStartFrame = 0;
  private headLength = 1.0;
  private startRequested = false;

  constructor(config: RecordingBufferConfig) {
    this.sampleRate = config.sampleRate;
    this.rollingBufferDuration = config.rollingBufferDuration ?? 2.0;
    this.accBuffer = new Float32Array(config.accumulatorSize ?? 4096);
  }

  get bufferLength(): number {
    return this.rollingBuffer.length;
  }

  get buffer(): readonly Chunk[] {
    return this.rollingBuffer;
  }

  /** Request recording to start at the next pushAudio() call */
  requestStart(headLength: number): void {
    this.headLength = headLength;
    this.startRequested = true;
  }

  /** Immediate start (used by tests with pushChunkDirect) */
  beginRecordingAt(frame: number, headLength: number): void {
    this.isRecording = true;
    this.recordingStartFrame = frame;
    this.headLength = headLength;
  }

  stopRecording(): FlushResult {
    this.pushAccumulator();
    const result = this.flush();
    this.isRecording = false;
    return result;
  }

  pushAudio(samples: Float32Array, currentFrame: number): void {
    // Deferred start: begin recording at currentFrame when the first
    // audio quantum arrives after requestStart().
    if (this.startRequested && !this.isRecording) {
      this.isRecording = true;
      this.recordingStartFrame = currentFrame;
      // Flush any partial pre-recording data so it carries its
      // pre-recording frame tag into the rolling buffer.
      this.pushAccumulator();
      this.startRequested = false;
    }

    if (this.accPos === 0) {
      this.accStartFrame = currentFrame;
    }

    const remaining = this.accBuffer.length - this.accPos;
    let srcOffset = 0;
    if (samples.length > remaining) {
      this.accBuffer.set(samples.subarray(0, remaining), this.accPos);
      this.accPos = this.accBuffer.length;
      this.pushAccumulator();
      srcOffset = remaining;
    }

    if (srcOffset < samples.length) {
      if (this.accPos === 0) {
        this.accStartFrame = currentFrame + srcOffset;
      }
      const tailLen = samples.length - srcOffset;
      this.accBuffer.set(samples.subarray(srcOffset), this.accPos);
      this.accPos += tailLen;
      if (this.accPos >= this.accBuffer.length) {
        this.pushAccumulator();
      }
    }

    if (!this.isRecording || currentFrame < this.recordingStartFrame) {
      const maxFrames = this.rollingBufferDuration * this.sampleRate;
      while (this.rollingBuffer.length > 0) {
        if (currentFrame - this.rollingBuffer[0].frame > maxFrames) {
          this.rollingBuffer.shift();
        } else {
          break;
        }
      }
    }
  }

  pushChunkDirect(data: Float32Array, frame: number): void {
    this.rollingBuffer.push({ data, frame });
  }

  private pushAccumulator(): void {
    if (this.accPos === 0) return;
    this.rollingBuffer.push({
      data: this.accBuffer.slice(0, this.accPos),
      frame: this.accStartFrame,
    });
    this.accPos = 0;
  }

  private flush(): FlushResult {
    const allChunks: Float32Array[] = [];
    const diagnostics: ChunkDiagnostic[] = [];
    let rollingOffset = 0;
    const recordStartFrame = this.recordingStartFrame;
    const headCutoffFrame =
      recordStartFrame - Math.floor(this.headLength * this.sampleRate);

    for (let i = 0; i < this.rollingBuffer.length; i++) {
      const chunk = this.rollingBuffer[i];
      const chunkEndFrame = chunk.frame + chunk.data.length;

      if (chunkEndFrame <= headCutoffFrame) {
        diagnostics.push({
          index: i,
          frame: chunk.frame,
          endFrame: chunkEndFrame,
          length: chunk.data.length,
          disposition: 'excluded-too-old',
        });
        continue;
      }

      if (chunk.frame < recordStartFrame) {
        if (chunk.frame < headCutoffFrame) {
          const offset = headCutoffFrame - chunk.frame;
          if (offset > 0 && offset < chunk.data.length) {
            const sub = chunk.data.subarray(offset);
            allChunks.push(sub);
            rollingOffset += chunk.data.length - offset;
            diagnostics.push({
              index: i,
              frame: chunk.frame,
              endFrame: chunkEndFrame,
              length: sub.length,
              disposition: 'included-head-partial',
              offset,
            });
          } else {
            diagnostics.push({
              index: i,
              frame: chunk.frame,
              endFrame: chunkEndFrame,
              length: chunk.data.length,
              disposition: 'excluded-too-old',
            });
          }
        } else {
          allChunks.push(chunk.data);
          rollingOffset += chunk.data.length;
          diagnostics.push({
            index: i,
            frame: chunk.frame,
            endFrame: chunkEndFrame,
            length: chunk.data.length,
            disposition: 'included-head-full',
          });
        }
      } else {
        allChunks.push(chunk.data);
        diagnostics.push({
          index: i,
          frame: chunk.frame,
          endFrame: chunkEndFrame,
          length: chunk.data.length,
          disposition: 'included-recording',
        });
      }
    }

    let totalLength = 0;
    allChunks.forEach((c) => (totalLength += c.length));
    const result = new Float32Array(totalLength);
    let offset = 0;
    allChunks.forEach((c) => {
      result.set(c, offset);
      offset += c.length;
    });

    this.rollingBuffer = [];

    return {
      audioData: result,
      rollingOffset,
      diagnostics,
    };
  }
}
