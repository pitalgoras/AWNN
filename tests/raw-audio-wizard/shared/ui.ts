export interface TestResult {
  module: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'skip';
  detail: string;
  data?: Record<string, unknown>;
}

export function renderProgressBar(containerId: string, current: number, total: number): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  el.innerHTML = `<div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
    <span class="progress-text">${current}/${total} (${pct}%)</span>`;
}

export function renderResults(results: TestResult[], containerId: string): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  const statusColor = { pass: '#86efac', warn: '#facc15', fail: '#fca5a5', skip: '#71717a' };
  const statusIcon = { pass: '✓', warn: '⚠', fail: '✗', skip: '—' };
  let html = '<table class="result-table">';
  html += '<tr><th>Module</th><th>Status</th><th>Detail</th></tr>';
  for (const r of results) {
    html += `<tr>
      <td>${r.label}</td>
      <td style="color:${statusColor[r.status]}">${statusIcon[r.status]} ${r.status.toUpperCase()}</td>
      <td>${r.detail}</td>
    </tr>`;
  }
  html += '</table>';
  el.innerHTML = html;
}

export function renderModuleSection(moduleId: string, title: string, content: string): void {
  const el = document.getElementById(moduleId);
  if (!el) return;
  el.innerHTML = `<details class="module-section">
    <summary>${title}</summary>
    <div class="module-content">${content}</div>
  </details>`;
}

export function showToast(containerId: string, message: string, type: 'info' | 'err' | 'ok' = 'info'): void {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${type}`;
}

export const CSS = `
.progress-bar {
  background: #1a1a1a;
  border-radius: 4px;
  height: 20px;
  overflow: hidden;
  width: 100%;
}
.progress-fill {
  background: #3b82f6;
  height: 100%;
  transition: width 0.3s ease;
}
.progress-text {
  color: #a1a1aa;
  font-size: 12px;
  margin-left: 8px;
}
.result-table {
  border-collapse: collapse;
  font-size: 13px;
  margin: 8px 0;
  width: 100%;
}
.result-table th, .result-table td {
  border: 1px solid #333;
  padding: 6px 10px;
  text-align: left;
}
.result-table th {
  background: #1a1a1a;
  color: #a1a1aa;
}
.module-section {
  background: #121212;
  border: 1px solid #333;
  border-radius: 6px;
  margin: 8px 0;
  padding: 8px 12px;
}
.module-section summary {
  cursor: pointer;
  font-weight: bold;
}
.module-content {
  margin-top: 8px;
}
.toast {
  border-radius: 4px;
  font-size: 13px;
  margin: 8px 0;
  padding: 8px 12px;
}
.toast.info { background: #1e3a5f; color: #93c5fd; }
.toast.ok { background: #14532d; color: #86efac; }
.toast.err { background: #5c1a1a; color: #fca5a5; }
.btn {
  background: #3b82f6;
  border: none;
  border-radius: 6px;
  color: #fff;
  cursor: pointer;
  font-size: 14px;
  padding: 8px 16px;
}
.btn:hover { background: #2563eb; }
.btn:disabled { background: #4b5563; cursor: not-allowed; }
.btn-sm {
  font-size: 12px;
  padding: 4px 10px;
}
`;
