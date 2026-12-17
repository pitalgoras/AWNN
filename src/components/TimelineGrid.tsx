import React from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store/useStore';
import { cn } from '../lib/utils';

/**
 * Bar and beat lines with their numbers. Drawn inside the timeline's scrolling content, so
 * the browser moves them with the waveforms and the playhead in the same frame.
 * (Past: an overlay above the timeline, moved by script after each scroll event: one frame
 * or more behind, so the playhead seemed to jump against the bars while the view followed it.)
 */
export const TimelineGrid: React.FC = () => {
  const { bpm, timeSignature, zoom, duration, barLinesEnabled } = useStore();
  const scrollLeftRef = React.useRef(0);
  const [host, setHost] = React.useState<HTMLElement | null>(null);
  const [renderTick, setRenderTick] = React.useState(0);

  React.useEffect(() => {
    let container: HTMLElement | null = null;
    let rafId = 0;

    // Only decides which bars exist; their place on screen needs no script.
    const handleScroll = () => {
      if (!container) return;
      scrollLeftRef.current = container.scrollLeft;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => setRenderTick(t => t + 1));
    };

    /** The timeline's scrolling content; the player builds it anew at times. */
    const attach = () => {
      const found = document.querySelector<HTMLElement>('.multitrack-scroll-container');
      if (found === container) return;
      container?.removeEventListener('scroll', handleScroll);
      container = found;
      setHost((found?.firstElementChild as HTMLElement | null) ?? null);
      container?.addEventListener('scroll', handleScroll, { passive: true });
      handleScroll();
    };
    attach();

    const observer = new MutationObserver(attach);
    const rootContainer = document.querySelector('.multitrack-container');
    if (rootContainer) observer.observe(rootContainer, { childList: true });

    return () => {
      cancelAnimationFrame(rafId);
      container?.removeEventListener('scroll', handleScroll);
      observer.disconnect();
    };
  }, [zoom]);

  const beatsPerSecond = (bpm || 120) / 60;
  const secondsPerBeat = 1 / beatsPerSecond;
  const beatsPerBar = timeSignature?.[0] || 4;
  const secondsPerBar = secondsPerBeat * beatsPerBar;
  const pixelsPerBar = secondsPerBar * zoom;
  const pixelsPerBeat = secondsPerBeat * zoom;
  const totalBars = Math.ceil((Math.max(duration, 0) + 600) / secondsPerBar) + 1;

  // Virtualization: only the bars near what is shown. A screen's width either side, so that
  // the view jumping to follow the playhead never shows a gap before the next update.
  const sl = scrollLeftRef.current;
  const viewportWidth = window.innerWidth;
  const startBar = Math.max(0, Math.floor((sl - viewportWidth) / pixelsPerBar) - 1);
  const endBar = Math.min(totalBars, Math.ceil((sl + 2 * viewportWidth) / pixelsPerBar) + 1);
  const visibleBars = Array.from({ length: Math.max(0, endBar - startBar) }, (_, i) => startBar + i);

  // Force re-render for virtualization when tick changes
  void renderTick;

  if (barLinesEnabled === 'none' || !host) return null;

  // Inside the content: as wide as the timeline, so it never makes the scrolling area larger.
  return createPortal(
    <div className="absolute top-0 left-0 w-full h-full pointer-events-none overflow-hidden" style={{ zIndex: 20 }}>
      {visibleBars.map((i) => {
        const left = i * pixelsPerBar;
        const isPre = i === 0;
        const barNumber = i;

        return (
          <React.Fragment key={i}>
            <div
              className={cn(
                "absolute top-0 bottom-0 border-l",
                isPre ? "border-zinc-700/50" : "border-zinc-500"
              )}
              style={{ left: `${left}px` }}
            >
              <div className="absolute top-1 left-1 text-[10px] text-white font-bold font-mono select-none drop-shadow-md">
                {isPre ? "PRE" : `${barNumber}.1`}
              </div>
            </div>

            {barLinesEnabled === 'bars-beats' && Array.from({ length: beatsPerBar - 1 }).map((_, j) => (
              <div
                key={`${i}-${j}`}
                className="absolute top-0 bottom-0 border-l border-zinc-600/50"
                style={{ left: `${left + (j + 1) * pixelsPerBeat}px` }}
              >
                <div className="absolute top-1 left-1 text-[9px] text-zinc-200 font-semibold font-mono select-none drop-shadow-sm">
                  {isPre ? `PRE.${j + 2}` : `${barNumber}.${j + 2}`}
                </div>
              </div>
            ))}
          </React.Fragment>
        );
      })}
    </div>,
    host,
  );
};
