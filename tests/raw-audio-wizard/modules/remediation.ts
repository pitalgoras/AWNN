import type { TestResult } from '../shared/ui';
import type { PlatformInfo } from './detector';

export interface RemediationStep {
  action: string;
  detail: string;
  priority: 'high' | 'medium' | 'low';
  url?: string;
}

function toTwoLetter(info: PlatformInfo): string {
  const browserMap: Record<string, string> = { chrome: 'C', firefox: 'F', safari: 'S', edge: 'E', unknown: '?' };
  const osMap: Record<string, string> = { windows: 'W', macos: 'M', linux: 'L', ios: 'I', android: 'A', unknown: '?' };
  return `${browserMap[info.browser] ?? '?'}${osMap[info.os] ?? '?'}`;
}

function aboutConfigSteps(): RemediationStep[] {
  return [
    { action: 'Open Firefox about:config', detail: 'Type about:config in the address bar and accept the risk.', priority: 'high' },
    { action: 'Disable AEC', detail: 'Set media.getusermedia.audio.processing.aec.enabled to false. (Older: media.getusermedia.aec_enabled — Firefox 76+, 2020)', priority: 'high' },
    { action: 'Disable AGC', detail: 'Set media.getusermedia.audio.processing.agc.enabled to false. (Older: media.getusermedia.agc_enabled)', priority: 'high' },
    { action: 'Disable noise suppression', detail: 'Set media.getusermedia.audio.processing.noise.enabled to false. (Older: media.getusermedia.noise_enabled)', priority: 'high' },
    { action: 'Disable HPF', detail: 'Set media.getusermedia.audio.processing.hpf.enabled to false. (Older: media.getusermedia.hpf_enabled)', priority: 'high' },
    { action: 'Restart Firefox', detail: 'Close and reopen Firefox for changes to take effect.', priority: 'high' },
  ];
}

function cubebSteps(): RemediationStep[] {
  return [
    { action: 'Switch cubeb backend to ALSA', detail: 'In about:config, set media.cubeb.backend to "alsa". Bypasses pipewire-pulse bridge. Note: ALSA backend is Tier-3 (legacy, unmaintained). May break multi-device routing.', priority: 'medium' },
    { action: 'Restart Firefox', detail: 'Close and reopen Firefox for changes to take effect.', priority: 'medium' },
    { action: 'Note: no native PipeWire cubeb backend', detail: 'mozilla/cubeb#705 has been open since Apr 2022. media.cubeb.backends=pulse,pipewire,alsa does NOT work (confirmed Mozilla Connect 2025-2026). ALSA bypass is the only backend-level option.', priority: 'low', url: 'https://github.com/mozilla/cubeb/issues/705' },
    { action: 'Note: reverts on update', detail: 'Firefox updates may reset about:config settings. Re-check after major updates.', priority: 'low' },
  ];
}

function chromeFlagsSteps(): RemediationStep[] {
  return [
    { action: 'Open Chrome flags', detail: 'Type chrome://flags in the address bar.', priority: 'medium', url: 'chrome://flags/#chrome-webrtc-echo-cancellation' },
    { action: 'Disable Chrome WebRTC echo cancellation', detail: 'Search for "WebRTC echo cancellation" and set to Disabled.', priority: 'medium' },
    { action: 'Restart Chrome', detail: 'Click Relaunch at the bottom.', priority: 'medium' },
  ];
}

function pipewireSteps(): RemediationStep[] {
  return [
    { action: 'Check if libpipewire-module-echo-cancel is loaded', detail: 'Run: pw-cli list-objects Module | grep echo-cancel. If present, remove it from your PipeWire config.', priority: 'medium' },
    { action: 'Check pipewire-pulse config', detail: 'Look for echo-cancel module in /etc/pipewire/ or ~/.config/pipewire/pipewire.conf.d/', priority: 'low' },
  ];
}

function iosWorkaround(): RemediationStep[] {
  return [
    { action: 'iOS does not support raw audio', detail: 'All iOS browsers use WKWebView which enforces audio processing. Raw audio is not possible on iOS.', priority: 'high' },
    { action: 'Use a macOS/Windows device', detail: 'For raw audio dependent tests, use Chrome or Firefox on macOS/Windows/Linux instead.', priority: 'medium' },
  ];
}

export function generateRemediation(info: PlatformInfo, results: TestResult[]): RemediationStep[] {
  const code = toTwoLetter(info);
  const steps: RemediationStep[] = [];
  const fails = results.filter(r => r.status === 'fail');
  const warns = results.filter(r => r.status === 'warn');

  if (info.os === 'ios') {
    steps.push(...iosWorkaround());
  }

  if (fails.some(r => r.module === 'constraint') || fails.some(r => r.module === 'signal') || fails.some(r => r.module === 'aec')) {
    if (info.browser === 'firefox') {
      steps.push(...aboutConfigSteps());
      if (info.os === 'linux') {
        steps.push(...cubebSteps());
        steps.push(...pipewireSteps());
      }
      steps.push({ action: 'Alternative: use Chrome/Chromium', detail: 'Chrome has better raw audio support on all platforms. Consider using it for recording/calibration.', priority: 'medium' });
    } else if (info.browser === 'chrome') {
      steps.push(...chromeFlagsSteps());
      steps.push(...pipewireSteps());
      steps.push({ action: 'Check OS audio settings', detail: 'Some OS-level audio processing (e.g., noise suppression in Windows/macOS) applies before the browser. Disable in system sound settings.', priority: 'low' });
    } else if (info.browser === 'safari') {
      if (info.os === 'ios') {
        steps.push({ action: 'iOS Safari does not support raw audio', detail: 'All iOS browsers use WKWebView which enforces AEC/AGC/NS at the OS level. echoCancellation:false is always ignored. iOS 14.5+ supports AudioWorklet but processing cannot be disabled.', priority: 'high' });
        steps.push({ action: 'Use macOS/Windows device instead', detail: 'For raw audio dependent tests, use Chrome or Firefox on macOS/Windows/Linux.', priority: 'medium' });
      } else {
        steps.push({ action: 'Safari macOS raw audio is partial', detail: 'echoCancellation:false works (fixed WebKit r252681, Nov 2019) but Safari 26 (2025-2026) has a quirk: setting echoCancellation:false forces stereo and ignores channelCount:1. AVAudioEngine voice processing since macOS 10.15 cannot be disabled from browser.', priority: 'medium' });
        steps.push({ action: 'Consider Chrome or Firefox', detail: 'For full raw audio control on macOS, use Chrome (works) or Firefox (works with about:config).', priority: 'medium' });
      }
    }
  }

  if (fails.some(r => r.module === 'latency') || warns.some(r => r.module === 'latency')) {
    steps.push({ action: 'Latency may improve with raw audio', detail: 'Audio processing adds buffering. Disabling AEC/AGC/etc may reduce round-trip latency.', priority: 'low' });
  }

  if (steps.length === 0) {
    steps.push({ action: 'No issues detected', detail: 'Your browser and system appear to support raw audio correctly.', priority: 'low' });
  }

  return steps;
}

export function renderRemediationSteps(steps: RemediationStep[], containerId: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  let html = '<div class="remediation-steps">';
  for (const s of steps) {
    const icon = s.priority === 'high' ? '🔴' : s.priority === 'medium' ? '🟡' : '🟢';
    html += `<div class="remediation-step">
      <span class="remediation-icon">${icon}</span>
      <div class="remediation-body">
        <strong>${s.action}</strong>
        <p>${s.detail}</p>
        ${s.url ? `<a href="${s.url}" target="_blank">${s.url}</a>` : ''}
      </div>
    </div>`;
  }
  html += '</div>';
  el.innerHTML = html;
}
