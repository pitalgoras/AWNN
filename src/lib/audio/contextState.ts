/**
 * Whether an AudioContext must be resumed before it makes sound. Besides
 * 'suspended', WebKit (every iOS browser) has 'interrupted': after a call, when
 * another app takes the audio, or when the page was in the background.
 */
export function needsResume(ctx: BaseAudioContext): boolean {
  return ctx.state !== 'running' && ctx.state !== 'closed';
}
