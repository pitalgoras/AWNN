import React from 'react';
import { X } from 'lucide-react';
import { useStore } from '../store/useStore';
import { placeWithDelay } from '../audio/recording/latencyComp';
import { ConfirmModal } from './modals/ConfirmModal';

interface Props { onOpenCalibration: () => void }

/** After a take with a setup never calibrated: says so, until closed. After calibrating: offers to place that take again. */
export const CalibrationNotice: React.FC<Props> = ({ onOpenCalibration }) => {
  const setupName = useStore(s => s.uncalibratedNotice);
  const close = useStore(s => s.setUncalibratedNotice);
  const busy = useStore(s => s.isRecording || s.micPreparing);
  const question = useStore(s => s.takeToPlace);
  const answer = useStore(s => s.answerTakeToPlace);
  const extraMs = useStore(s => s.extraLatencyMs);
  const track = useStore(s => s.tracks.find(t => t.id === s.takeToPlace?.trackId));
  const take = track?.phrases.find(p => p.id === question?.phraseId);

  if (question && track && take?.latency) {
    const place = placeWithDelay(take, question.delayMs, extraMs) ?? take.startPosition;
    const shiftMs = Math.round((place - take.startPosition) * 1000);
    const moved = Math.abs(take.startPosition - (take.originalStartPosition ?? take.startPosition)) > 0.0005;
    return (
      <ConfirmModal show title="Move your last take?" onClose={() => answer(false)}
        message={`${take.name ?? 'The take'} on ${track.name} was placed with ${take.latency.measured ? 'a delay of' : 'a guessed delay of'} ${Math.round(take.latency.delayMs)} ms. Measured now: ${Math.round(question.delayMs)} ms.${moved ? ' You have moved this take yourself since; that move would be undone.' : ''}`}
        actions={[
          { label: shiftMs === 0 ? 'Put it where it was sung' : `Move it ${Math.abs(shiftMs)} ms ${shiftMs < 0 ? 'earlier' : 'later'}`, onClick: () => answer(true), variant: 'primary' },
          { label: 'Leave it', onClick: () => answer(false) },
        ]} />
    );
  }

  if (setupName === null || busy) return null;
  return (
    <div className="fixed top-24 left-0 right-0 z-[99] flex justify-center px-2 pointer-events-none">
      <div role="alert" className="pointer-events-auto max-w-sm rounded-lg border border-amber-600 bg-zinc-900 p-3 text-sm text-zinc-200 shadow-lg">
        <div className="flex items-start gap-2">
          <p className="flex-1">The recording delay of <b>{setupName || 'this audio device'}</b> was never measured. This take may be early or late.</p>
          <button onClick={() => close(null)} title="Close" className="p-1.5 -m-1 rounded text-zinc-400 hover:text-white"><X size={16} /></button>
        </div>
        <button onClick={() => { close(null); onOpenCalibration(); }} className="mt-2 w-full rounded-lg bg-amber-600 py-2.5 font-semibold text-white hover:bg-amber-500">Calibrate</button>
      </div>
    </div>
  );
};
