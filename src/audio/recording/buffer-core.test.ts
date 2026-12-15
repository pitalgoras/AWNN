import { describe, it, expect } from 'vitest';
import { RecordingBuffer } from './buffer-core';

const sampleRate = 44100;
const headLength = 0.5;
const headCutoffFrames = Math.floor(headLength * sampleRate); // 22050

function makeSamples(length: number, value = 0.5): Float32Array {
  return new Float32Array(length).fill(value);
}

describe('RecordingBuffer', () => {
  describe('flush with direct chunk injection', () => {
    it('returns empty when buffer is empty', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const result = buf.stopRecording();
      expect(result.audioData.length).toBe(0);
      expect(result.diagnostics).toHaveLength(0);
    });

    it('includes chunks in the definitive recording region', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      buf.beginRecordingAt(recordingStartFrame, headLength);

      const chunk1 = makeSamples(1000, 0.1);
      buf.pushChunkDirect(chunk1, recordingStartFrame + 100);

      const result = buf.stopRecording();
      expect(result.audioData.length).toBe(1000);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0].disposition).toBe('included-recording');
    });

    it('includes chunks in the head region', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      buf.beginRecordingAt(recordingStartFrame, headLength);

      const chunk = makeSamples(1000, 0.1);
      buf.pushChunkDirect(chunk, recordingStartFrame - 500);

      const result = buf.stopRecording();
      expect(result.audioData.length).toBe(1000);
      expect(result.diagnostics[0].disposition).toBe('included-head-full');
    });

    it('partially includes chunks that straddle headCutoffFrame', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      buf.beginRecordingAt(recordingStartFrame, headLength);

      // This chunk starts before headCutoffFrame and ends inside it
      const headCutoffFrame = recordingStartFrame - headCutoffFrames; // 473348
      const chunkStart = headCutoffFrame - 500;
      const chunkData = makeSamples(1000, 0.1);
      buf.pushChunkDirect(chunkData, chunkStart);

      const result = buf.stopRecording();
      expect(result.audioData.length).toBe(500); // trimmed
      expect(result.diagnostics[0].disposition).toBe('included-head-partial');
      expect(result.diagnostics[0].offset).toBe(500);
    });

    it('excludes chunks entirely before headCutoffFrame', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      buf.beginRecordingAt(recordingStartFrame, headLength);

      const headCutoffFrame = recordingStartFrame - headCutoffFrames;
      const chunk = makeSamples(1000, 0.1);
      buf.pushChunkDirect(chunk, headCutoffFrame - 2000);

      const result = buf.stopRecording();
      expect(result.audioData.length).toBe(0);
      expect(result.diagnostics[0].disposition).toBe('excluded-too-old');
    });
  });

  describe('session 1 reproduction', () => {
    it('reproduces the bug: 18 chunks all before headCutoffFrame', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      const headCutoffFrame =
        recordingStartFrame - Math.floor(headLength * sampleRate); // 473348

      // 18 chunks of ~4096 samples, all with endFrame <= headCutoffFrame
      // The last chunk's endFrame is exactly at headCutoffFrame
      const chunkSize = 4096;
      const startFrame = headCutoffFrame - 18 * chunkSize; // 399620

      buf.beginRecordingAt(recordingStartFrame, headLength);
      for (let i = 0; i < 18; i++) {
        buf.pushChunkDirect(makeSamples(chunkSize, 0.1), startFrame + i * chunkSize);
      }

      const result = buf.stopRecording();

      // This reproduces the bug: totalLength = 0 despite having 18 chunks
      expect(result.audioData.length).toBe(0);
      expect(result.diagnostics).toHaveLength(18);
      expect(
        result.diagnostics.every((d) => d.disposition === 'excluded-too-old'),
      ).toBe(true);
    });

    it('includes recording-period chunks even with old pre-roll data', () => {
      const buf = new RecordingBuffer({ sampleRate });
      const recordingStartFrame = 495398;
      const headCutoffFrame =
        recordingStartFrame - Math.floor(headLength * sampleRate);

      const chunkSize = 4096;
      const oldStart = headCutoffFrame - 10 * chunkSize;

      buf.beginRecordingAt(recordingStartFrame, headLength);

      // 10 old chunks (before headCutoffFrame)
      for (let i = 0; i < 10; i++) {
        buf.pushChunkDirect(makeSamples(chunkSize, 0.1), oldStart + i * chunkSize);
      }

      // 8 recording-period chunks (after recordingStartFrame)
      for (let i = 0; i < 8; i++) {
        buf.pushChunkDirect(
          makeSamples(chunkSize, 0.1),
          recordingStartFrame + 100 + i * chunkSize,
        );
      }

      const result = buf.stopRecording();

      // The 10 old chunks are excluded, but 8 recording chunks should be included
      expect(result.audioData.length).toBe(8 * chunkSize);
      const recordingChunks = result.diagnostics.filter(
        (d) => d.disposition === 'included-recording',
      );
      expect(recordingChunks).toHaveLength(8);
    });
  });

  describe('accumulation pipeline with deferred start', () => {
    it('accumulates and flushes through pushAudio', () => {
      const buf = new RecordingBuffer({ sampleRate, accumulatorSize: 4096 });
      const recordingStartFrame = 100000;
      const processSize = 128;

      // Simulate pre-recording: push 100 process blocks
      for (let i = 0; i < 100; i++) {
        buf.pushAudio(makeSamples(processSize, 0.1), i * processSize);
      }

      // Request start — recording begins at the next pushAudio call
      buf.requestStart(headLength);

      // Simulate recording: push 200 process blocks (3.2s at 128/44100)
      // The first push triggers deferred start at frame recordingStartFrame
      for (let i = 0; i < 200; i++) {
        const frame = recordingStartFrame + i * processSize;
        buf.pushAudio(makeSamples(processSize, 0.1), frame);
      }

      const result = buf.stopRecording();

      // Should have recording data
      expect(result.audioData.length).toBeGreaterThan(0);
      expect(
        result.diagnostics.some((d) => d.disposition === 'included-recording'),
      ).toBe(true);
    });

    it('handles headLength=0 (no head)', () => {
      const buf = new RecordingBuffer({ sampleRate, accumulatorSize: 4096 });
      const recordingStartFrame = 100000;

      // Pre-recording data
      for (let i = 0; i < 50; i++) {
        buf.pushAudio(makeSamples(128, 0.1), i * 128);
      }

      buf.requestStart(0);

      // Recording data — first push triggers deferred start
      for (let i = 0; i < 100; i++) {
        buf.pushAudio(makeSamples(128, 0.1), recordingStartFrame + i * 128);
      }

      const result = buf.stopRecording();

      // With headLength=0, headCutoffFrame = recordingStartFrame
      // Pre-recording chunks have endFrame <= recordingStartFrame → excluded
      // Recording chunks are included
      expect(result.audioData.length).toBeGreaterThan(0);
      const excluded = result.diagnostics.filter(
        (d) => d.disposition === 'excluded-too-old',
      );
      expect(excluded.length).toBeGreaterThan(0);
    });

    it('deferred start flushes stale accumulator before recording', () => {
      const buf = new RecordingBuffer({ sampleRate, accumulatorSize: 4096 });
      const recordingStartFrame = 100000;

      // Push partial pre-recording data (fill accumulator ~halfway)
      for (let i = 0; i < 16; i++) {
        buf.pushAudio(makeSamples(128, 0.1), i * 128);
      }
      // Accumulator now has ~2048 samples with accStartFrame = 0

      buf.requestStart(headLength);
      // Deferred start will call pushAccumulator(), flushing the ~2048 samples
      // with the stale accStartFrame (0) into the rolling buffer.
      // Then fresh accumulation begins at recordingStartFrame.

      // Push more data during recording
      for (let i = 0; i < 50; i++) {
        buf.pushAudio(
          makeSamples(128, 0.2),
          recordingStartFrame + i * 128,
        );
      }

      const result = buf.stopRecording();

      // The stale accumulator data was flushed as a pre-recording chunk,
      // which gets excluded as too old. Recording chunks have fresh frames.
      expect(result.audioData.length).toBeGreaterThan(0);
      const recordingChunks = result.diagnostics.filter(
        (d) => d.disposition === 'included-recording',
      );
      expect(recordingChunks.length).toBeGreaterThan(0);
    });
  });

  describe('trimmer', () => {
    it('keeps only rollingBufferDuration seconds before recording', () => {
      const buf = new RecordingBuffer({
        sampleRate: 44100,
        rollingBufferDuration: 0.5,
      });
      const framesInWindow = Math.floor(0.5 * 44100);

      // Push data over 1 second worth of frames
      for (let i = 0; i < 400; i++) {
        buf.pushAudio(makeSamples(128, 0.1), i * 128);
      }

      // Buffer should be trimmed to ~0.5s
      expect(buf.bufferLength).toBeGreaterThan(0);
      const totalFrames = buf.buffer.reduce(
        (sum, c) => sum + c.data.length,
        0,
      );
      expect(totalFrames).toBeLessThanOrEqual(framesInWindow + 4096);
    });
  });
});
