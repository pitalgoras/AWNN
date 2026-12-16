import React, { useEffect, useState } from 'react';
import { useStore } from '../store/useStore';

/** Says that the microphone is getting ready, or why a recording left no clip. */
export const RecordingNotice: React.FC = () => {
  const notice = useStore(s => s.recordingNotice);
  const isRecording = useStore(s => s.isRecording);
  const preparing = useStore(s => s.micPreparing);
  const [showPreparing, setShowPreparing] = useState(false);
  const setNotice = useStore(s => s.setRecordingNotice);

  useEffect(() => {
    if (!notice) return;
    if (isRecording) { setNotice(null); return; }
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice, isRecording, setNotice]);

  // Usually it is ready at once: only say so when there is something to wait for.
  useEffect(() => {
    if (!preparing) { setShowPreparing(false); return; }
    const timer = setTimeout(() => setShowPreparing(true), 400);
    return () => clearTimeout(timer);
  }, [preparing]);

  const text = showPreparing ? 'Getting the microphone ready…' : notice;
  if (!text) return null;
  return (
    <div className="fixed top-24 left-0 right-0 z-[9998] flex justify-center px-2 pointer-events-none">
      <button
        role="status"
        onClick={() => setNotice(null)}
        className="pointer-events-auto rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm text-zinc-100 shadow-lg"
      >
        {text}
      </button>
    </div>
  );
};
