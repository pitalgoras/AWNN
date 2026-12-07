/**
 * Whether an AudioContext must be resumed before it makes sound. Besides
 * 'suspended', WebKit (every iOS browser) has 'interrupted': after a call, when
 * another app takes the audio, or when the page was in the background.
 */
export function needsResume(ctx: BaseAudioContext): boolean {
  return ctx.state !== 'running' && ctx.state !== 'closed';
}

/**
 * Resume without ever blocking or throwing: WebKit can reject resume() during an
 * interruption, or leave its promise pending.
 */
export async function resumeContext(ctx: AudioContext): Promise<void> {
  if (!needsResume(ctx)) return;
  await Promise.race([
    ctx.resume().catch((err) => console.warn('AudioContext resume failed:', err)),
    new Promise<void>((resolve) => setTimeout(resolve, 1000)),
  ]);
}

/**
 * Bring the audio back after iOS stops it: opening the microphone, a call, another
 * app or the background can all interrupt the context while the song is playing.
 * Any tap also resumes it, since iOS only allows the first start inside one.
 */
export function keepContextAwake(ctx: AudioContext, isPlaying: () => boolean): void {
  const wake = () => { if (needsResume(ctx)) void resumeContext(ctx); };
  const wakeIfPlaying = () => { if (isPlaying() && document.visibilityState === 'visible') wake(); };
  ctx.addEventListener('statechange', wakeIfPlaying);
  document.addEventListener('visibilitychange', wakeIfPlaying);
  for (const type of ['touchend', 'click', 'keydown']) document.addEventListener(type, wake, { capture: true, passive: true });
}

/**
 * iOS 16.4+: without this, the ring/silent switch mutes Web Audio. The app plays
 * and records at once, so it asks for that kind of session from the start.
 */
export function requestAudioSession(): void {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (!session) return;
  try { session.type = 'play-and-record'; } catch (err) { console.warn('audioSession not set:', err); }
}

/**
 * A context only for decoding or creating buffers. Unlike an AudioContext it needs
 * no tap and does not count towards iOS's small limit of open contexts.
 */
export function createDecodeContext(): OfflineAudioContext {
  const main = (window as Window & { __audioContext?: AudioContext }).__audioContext;
  return new OfflineAudioContext(1, 1, main?.sampleRate ?? 44100);
}
