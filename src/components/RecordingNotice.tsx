import React, { useEffect } from 'react';
import { useStore } from '../store/useStore';

/** Says why a recording left no clip. Goes away by itself, or when tapped. */
export const RecordingNotice: React.FC = () => {
  const notice = useStore(s => s.recordingNotice);
  const isRecording = useStore(s => s.isRecording);
  const setNotice = useStore(s => s.setRecordingNotice);

  useEffect(() => {
    if (!notice) return;
    if (isRecording) { setNotice(null); return; }
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice, isRecording, setNotice]);

  if (!notice) return null;
  return (
    <div className="fixed top-24 left-0 right-0 z-[9998] flex justify-center px-2 pointer-events-none">
      <button
        role="status"
        onClick={() => setNotice(null)}
        className="pointer-events-auto rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-3 text-sm text-zinc-100 shadow-lg"
      >
        {notice}
      </button>
    </div>
  );
};
