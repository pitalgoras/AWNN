export interface MatrixEntry {
  browser: string;
  os: string;
  rawAudio: boolean | 'partial' | 'unknown';
  exactFalse: boolean;
  audioWorklet: boolean;
  workletLatency: string;
  workletSince: string;
  sampleRateControl: boolean;
  stereoCapture: boolean | 'partial';
  googFlags: boolean;
  advancedConstraints: boolean | 'unknown';
  notes: string;
}

export const BROWSER_MATRIX: MatrixEntry[] = [
  { browser: 'Chrome', os: 'Windows', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '66 (2018)', sampleRateControl: true, stereoCapture: true, googFlags: true, advancedConstraints: true, notes: '' },
  { browser: 'Chrome', os: 'macOS', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '66 (2018)', sampleRateControl: true, stereoCapture: true, googFlags: true, advancedConstraints: true, notes: '' },
  { browser: 'Chrome', os: 'Linux', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '66 (2018)', sampleRateControl: true, stereoCapture: true, googFlags: true, advancedConstraints: true, notes: 'Works with PipeWire via pipewire-pulse bridge' },
  { browser: 'Chrome', os: 'Android', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '5–10ms', workletSince: '66 (2018)', sampleRateControl: false, stereoCapture: false, googFlags: true, advancedConstraints: true, notes: '{exact:false} works; raw audio varies by device HAL' },
  { browser: 'Firefox', os: 'Windows', rawAudio: 'partial', exactFalse: false, audioWorklet: true, workletLatency: '2.7ms', workletSince: '76 (2020)', sampleRateControl: true, stereoCapture: true, googFlags: false, advancedConstraints: false, notes: 'May need about:config flags: media.getusermedia.audio.processing.*' },
  { browser: 'Firefox', os: 'macOS', rawAudio: true, exactFalse: false, audioWorklet: true, workletLatency: '2.7ms', workletSince: '76 (2020)', sampleRateControl: true, stereoCapture: true, googFlags: false, advancedConstraints: false, notes: '' },
  { browser: 'Firefox', os: 'Linux', rawAudio: false, exactFalse: false, audioWorklet: true, workletLatency: '2.7ms', workletSince: '76 (2020)', sampleRateControl: true, stereoCapture: true, googFlags: false, advancedConstraints: false, notes: 'pulse-rust → pipewire-pulse bridge. No native PW backend (cubeb#705, open since 2022). about:config flags or media.cubeb.backend=alsa (Tier-3) needed' },
  { browser: 'Safari', os: 'macOS', rawAudio: 'partial', exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '14.1 (Apr 2021)', sampleRateControl: false, stereoCapture: 'partial', googFlags: false, advancedConstraints: false, notes: 'echoCancellation:false works (fixed WebKit r252681, Nov 2019) but Safari 26 forces stereo when EC off. AVAudioEngine voice processing since macOS 10.15' },
  { browser: 'Safari', os: 'iOS', rawAudio: false, exactFalse: false, audioWorklet: true, workletLatency: '5–10ms', workletSince: '14.5 (Apr 2021)', sampleRateControl: false, stereoCapture: false, googFlags: false, advancedConstraints: false, notes: 'WKWebView enforces processing. Fixed 16kHz or 48kHz, mono only. echoCancellation:false ignored' },
  { browser: 'Edge', os: 'Windows', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '79 (2020)', sampleRateControl: true, stereoCapture: true, googFlags: true, advancedConstraints: true, notes: 'Chromium-based, same as Chrome' },
  { browser: 'Edge', os: 'macOS', rawAudio: true, exactFalse: true, audioWorklet: true, workletLatency: '2.7ms', workletSince: '79 (2020)', sampleRateControl: true, stereoCapture: true, googFlags: true, advancedConstraints: true, notes: 'Chromium-based, same as Chrome' },
];

export function renderMatrixTable(containerId: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  const statusIcon = (v: boolean | 'partial' | 'unknown'): string => {
    if (v === true) return '<span style="color:#86efac">✓</span>';
    if (v === false) return '<span style="color:#fca5a5">✗</span>';
    if (v === 'partial') return '<span style="color:#facc15">⚠</span>';
    return '<span style="color:#71717a">?</span>';
  };
  let html = '<table class="matrix-table"><tr>';
  html += '<th>Browser</th><th>OS</th><th>Raw audio</th><th>exact:false</th><th>Worklet</th><th>Since</th><th>Latency</th><th>SampleRate</th><th>Stereo</th><th>goog*</th><th>Notes</th>';
  html += '</tr>';
  for (const e of BROWSER_MATRIX) {
    html += `<tr>
      <td>${e.browser}</td>
      <td>${e.os}</td>
      <td>${statusIcon(e.rawAudio)}</td>
      <td>${statusIcon(e.exactFalse)}</td>
      <td>${statusIcon(e.audioWorklet)}</td>
      <td style="font-size:10px;color:#a1a1aa">${e.workletSince}</td>
      <td>${e.workletLatency}</td>
      <td>${statusIcon(e.sampleRateControl)}</td>
      <td>${statusIcon(e.stereoCapture)}</td>
      <td>${statusIcon(e.googFlags)}</td>
      <td style="font-size:11px;color:#a1a1aa">${e.notes}</td>
    </tr>`;
  }
  html += '</table>';
  el.innerHTML = html;
}
