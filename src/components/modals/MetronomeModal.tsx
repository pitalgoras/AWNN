import React from 'react';
import { useStore } from '../../store/useStore';
import { cn } from '../../lib/utils';
import { ModalShell, ModalRow, ModalHeading, ModalLabel } from './ModalShell';
import { ConfirmModal } from './ConfirmModal';
import { ToggleRow } from '../settings/ToggleRow';

interface Props { show: boolean; onClose: () => void }

export const MetronomeModal: React.FC<Props> = ({ show, onClose }) => {
  const bpm = useStore(s => s.bpm);
  const timeSignature = useStore(s => s.timeSignature);
  const tracks = useStore(s => s.tracks);
  const setTimeSignature = useStore(s => s.setTimeSignature);
  const setBpm = useStore(s => s.setBpm);
  const isRecording = useStore(s => s.isRecording || s.micPreparing);
  const metronomeEnabled = useStore(s => s.metronomeEnabled);
  const barLinesEnabled = useStore(s => s.barLinesEnabled);
  const hasClips = (tracks || []).some(t => t.id !== 'metronome' && t.phrases.length > 0);

  // With clips in the song, changes wait here until the dialog is closed, and are asked about
  // once, not at every step. (Past: the tempo changed without a question; another signature
  // did nothing, because its question was never shown.)
  const [draft, setDraft] = React.useState<{ bpm?: number; signature?: [number, number] }>({});
  const [asking, setAsking] = React.useState(false);
  const shownBpm = draft.bpm ?? bpm;
  const shownSignature = draft.signature ?? timeSignature ?? [4, 4];
  const currentSig = (timeSignature ?? [4, 4]).join('/');
  const shownSig = shownSignature.join('/');

  const changeBpm = (value: number) => {
    const next = Math.max(40, Math.min(250, value));
    if (hasClips) setDraft(d => ({ ...d, bpm: next })); else setBpm(next);
  };
  const changeSignature = (value: [number, number]) => {
    if (hasClips) setDraft(d => ({ ...d, signature: value })); else setTimeSignature(value);
  };

  const finish = () => { setDraft({}); setAsking(false); onClose(); };
  const close = () => { if (shownBpm !== bpm || shownSig !== currentSig) setAsking(true); else finish(); };
  const apply = () => {
    if (shownBpm !== bpm) setBpm(shownBpm);
    if (shownSig !== currentSig) setTimeSignature(shownSignature);
    finish();
  };
  const describe = (tempo: number, sig: string) =>
    [shownBpm !== bpm && `${tempo} BPM`, shownSig !== currentSig && sig].filter(Boolean).join(', ');

  if (show && asking) return (
    <ConfirmModal show title="Change the tempo?" onClose={() => setAsking(false)}
      message="The grid and the metronome change. Recorded clips are not stretched, so they may no longer fit the beat."
      actions={[
        { label: `Change to ${describe(shownBpm, shownSig)}`, onClick: apply, variant: 'primary' },
        { label: `Keep ${describe(bpm, currentSig)}`, onClick: finish },
      ]} />
  );

  return (
    <ModalShell show={show} onClose={close} title="Tempo and Time Signature">
      {isRecording && <p role="status" className="text-sm text-amber-400">Stop recording to change the tempo or time signature.</p>}
      {/* BPM */}
        <div className={cn(isRecording && 'opacity-40 pointer-events-none')}>
          <ModalHeading>BPM</ModalHeading>
          <div className="flex items-center min-h-[44px]">
            <div className="text-4xl font-bold text-zinc-100 tabular-nums leading-none flex-1">{shownBpm}
              {shownBpm !== bpm && <span className="ml-2 text-xs font-normal text-zinc-500">now {bpm}</span>}
            </div>
            <div className="flex gap-1 shrink-0">
              <button onClick={() => changeBpm(shownBpm - 1)}
                className="w-10 h-10 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-lg font-bold flex items-center justify-center transition-colors"
              >−</button>
              <button onClick={() => changeBpm(shownBpm + 1)}
                className="w-10 h-10 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-lg font-bold flex items-center justify-center transition-colors"
              >+</button>
            </div>
          </div>
          <div className="mt-3">
            <input type="range" min="40" max="250" step="1" value={shownBpm}
              onChange={(e) => changeBpm(Number(e.target.value))}
              className="w-full h-2 bg-zinc-800 rounded-full appearance-none cursor-pointer accent-blue-500"
            />
            <div className="flex justify-between text-[10px] text-zinc-500 font-mono mt-0.5">
              <span>40</span>
              <span>250</span>
            </div>
          </div>
        </div>

        {/* Time Signature */}
        <div className={cn(isRecording && 'opacity-40 pointer-events-none')}>
          <ModalHeading>Time Signature</ModalHeading>
          <div className="grid grid-cols-3 gap-2">
            {['4/4', '3/4', '2/4', '6/8', '12/8'].map((sig) => {
              const isActive = shownSig === sig;
              return (
                <button key={sig}
                  onClick={() => { const parts = sig.split('/'); changeSignature([Number(parts[0]), Number(parts[1])]); }}
                  className={cn("py-3 rounded-xl text-sm font-mono transition-all border",
                    isActive
                      ? "bg-blue-500/10 border-blue-500/50 text-blue-400 shadow-[0_0_15px_rgba(59,130,246,0.1)]"
                      : "bg-zinc-800/50 border-zinc-700 text-zinc-500 hover:border-zinc-500 hover:text-zinc-300"
                  )}
                >{sig}</button>
              );
            })}
          </div>
        </div>

      {/* Toggles */}
      <div className="space-y-4">
        <ModalRow>
          <ModalLabel>Grid Bar lines</ModalLabel>
          <button onClick={() => useStore.getState().cycleBarLines()}
            className={cn(
              "px-4 py-1.5 rounded-lg text-xs font-bold transition-all",
              metronomeEnabled ? "bg-zinc-700 text-zinc-300" : "bg-zinc-800 text-zinc-500 hover:bg-zinc-700"
            )}
          >
            {barLinesEnabled === 'bars-beats' ? 'Bars + Beats' : barLinesEnabled === 'bars-only' ? 'Bars Only' : 'None'}
          </button>
        </ModalRow>
        <ToggleRow label="Metronome" enabled={metronomeEnabled} onToggle={() => useStore.getState().setMetronomeEnabled(!metronomeEnabled)} />
      </div>
    </ModalShell>
  );
};
