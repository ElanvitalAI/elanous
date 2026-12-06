// DESKTOP-STAGE-ON-PANES — captures a visual PNG screenshot of the rendered 3-pane desktop stage DOM.
import { writeFileSync } from 'node:fs';
import { renderSvgToPngIsolated } from '../../../capture/svg-png-isolated.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pctNum(styleVal: string | undefined, fallback: number): number {
  if (!styleVal) return fallback;
  const m = /([\d.]+)%/.exec(styleVal);
  return m ? Number(m[1]) : fallback;
}

export function renderDesktopStageDomSvg(doc: Document, width = 1280, height = 800): string {
  const organ = doc.querySelector('[data-stage-organ-frame]');
  const goal = organ?.getAttribute('data-goal') ?? 'No active goal';
  const organState = organ?.getAttribute('data-organ-state') ?? 'live';
  const membersText = organ?.querySelector('[data-stage-organ-members]')?.textContent?.trim() ?? '';
  const meter = doc.querySelector('[data-stage-progress-meter]');
  const progressText = meter?.querySelector('[data-elanous-copilot-progress]')?.textContent?.trim() ?? '';
  const doneCount = Number(meter?.getAttribute('data-progress-done') ?? '0');
  const totalCount = Number(meter?.getAttribute('data-progress-total') ?? '0');

  const needsCard = doc.querySelector('[data-stage-needs-you]');
  const needsWhy = needsCard?.querySelector('p')?.textContent?.trim() ?? '';

  const shelfChips = [...doc.querySelectorAll('[data-stage-artifact-chip]')].map((el) => ({
    path: el.getAttribute('data-stage-artifact-chip') ?? '',
    body: el.getAttribute('data-artifact-body') ?? '',
    text: el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  }));

  const headerH = 52;
  const needsH = needsCard ? 46 : 0;
  const shelfH = shelfChips.length > 0 ? 48 : 0;
  const gridX = 16;
  const gridY = 16 + headerH + needsH;
  const gridW = width - 32;
  const gridH = height - gridY - shelfH - 16;

  const organBorder = organState === 'done' ? '#10b981' : organState === 'needs-you' ? '#f59e0b' : '#3b82f6';
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter,system-ui,-apple-system,sans-serif">`,
    `<defs><marker id="shot-arrow" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0,1 L9,5 L0,9 Z" fill="#60a5fa"/></marker></defs>`,
    `<rect width="${width}" height="${height}" fill="#0b101b"/>`,
    `<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="10" fill="#111827" stroke="${organBorder}" stroke-width="2.5"/>`,
    // Organ header bar
    `<rect x="14" y="14" width="${width - 28}" height="${headerH - 4}" rx="8" fill="#172033"/>`,
    `<rect x="26" y="26" width="54" height="22" rx="4" fill="#1e3a8a" stroke="#60a5fa" stroke-width="1"/>`,
    `<text x="53" y="41" text-anchor="middle" fill="#dbeafe" font-size="11" font-weight="600">Organ</text>`,
    `<text x="92" y="41" fill="#f8fafc" font-size="13" font-weight="600">${esc(goal.slice(0, 62))}</text>`,
    `<text x="720" y="41" fill="#94a3b8" font-size="11">${esc(membersText)}</text>`,
    // Progress / done-when meter
    `<text x="${width - 260}" y="35" fill="#e2e8f0" font-size="11" font-weight="600">${esc(progressText)}</text>`,
    `<rect x="${width - 260}" y="42" width="220" height="7" rx="3.5" fill="#1f2937"/>`,
    `<rect x="${width - 260}" y="42" width="${Math.round(220 * (totalCount ? doneCount / totalCount : 0))}" height="7" rx="3.5" fill="#10b981"/>`,
  ];

  if (needsCard) {
    parts.push(
      `<rect x="20" y="${16 + headerH}" width="${width - 40}" height="${needsH - 6}" rx="6" fill="#451a03" stroke="#f59e0b" stroke-width="1.2"/>`,
      `<text x="34" y="${16 + headerH + 24}" fill="#fde68a" font-size="12" font-weight="600">Needs you: ${esc(needsWhy.slice(0, 95))}</text>`,
    );
  }

  // Panes
  const panes = [...doc.querySelectorAll('[data-terminal-pane]')];
  for (const pane of panes) {
    const style = (pane as HTMLElement).style;
    const px = gridX + (pctNum(style.left, 0) / 100) * gridW + 4;
    const py = gridY + (pctNum(style.top, 0) / 100) * gridH + 4;
    const pw = Math.max(80, (pctNum(style.width, 33.3) / 100) * gridW - 8);
    const ph = Math.max(80, (pctNum(style.height, 100) / 100) * gridH - 8);

    const launcher = pane.getAttribute('data-terminal-launcher') ?? 'none';
    const badge = pane.querySelector('[data-stage-member-badge]');
    const role = badge?.getAttribute('data-stage-role') ?? '';
    const brain = badge?.getAttribute('data-stage-brain') ?? '';
    const state = badge?.getAttribute('data-stage-state') ?? 'idle';
    const speech = pane.querySelector('[data-stage-speech-bubble]');
    const speechText = speech?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    const termText = pane.querySelector('[data-fake-terminal]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    const stateColor = state === 'done' ? '#10b981' : state === 'needs-you' ? '#f59e0b' : state === 'failed' ? '#ef4444' : '#3b82f6';
    parts.push(
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="${ph.toFixed(1)}" rx="6" fill="#0f172a" stroke="${stateColor}" stroke-width="1.5"/>`,
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="32" rx="6" fill="#1e293b"/>`,
      `<circle cx="${(px + 14).toFixed(1)}" cy="${(py + 16).toFixed(1)}" r="4.5" fill="${stateColor}"/>`,
      `<text x="${(px + 25).toFixed(1)}" y="${(py + 20).toFixed(1)}" fill="#f8fafc" font-size="12" font-weight="600">${esc(launcher)}</text>`,
      `<text x="${(px + 82).toFixed(1)}" y="${(py + 20).toFixed(1)}" fill="#cbd5e1" font-size="10.5">${esc([role, brain, state].filter(Boolean).join(' · '))}</text>`,
    );
    if (speechText) {
      parts.push(
        `<rect x="${(px + 8).toFixed(1)}" y="${(py + 38).toFixed(1)}" width="${(pw - 16).toFixed(1)}" height="28" rx="4" fill="#172554" stroke="#3b82f6" stroke-width="1"/>`,
        `<text x="${(px + 16).toFixed(1)}" y="${(py + 56).toFixed(1)}" fill="#dbeafe" font-size="10.5">${esc(speechText.slice(0, 48))}</text>`,
      );
    }
    if (termText) {
      parts.push(
        `<text x="${(px + 12).toFixed(1)}" y="${(py + 92).toFixed(1)}" fill="#94a3b8" font-family="monospace" font-size="11">${esc(termText.slice(0, 46))}</text>`,
      );
    }
  }

  // Handoff arrows from rendered SVG layer
  const arrows = [...doc.querySelectorAll('[data-stage-handoff-arrow]')];
  for (const arrow of arrows) {
    const d = arrow.getAttribute('d') ?? '';
    const m = /^M\s+([\d.]+)\s+([\d.]+)\s+Q\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)$/.exec(d);
    if (!m) continue;
    const x1 = gridX + (Number(m[1]) / 100) * gridW;
    const y1 = gridY + (Number(m[2]) / 100) * gridH;
    const cx = gridX + (Number(m[3]) / 100) * gridW;
    const cy = gridY + (Number(m[4]) / 100) * gridH;
    const x2 = gridX + (Number(m[5]) / 100) * gridW;
    const y2 = gridY + (Number(m[6]) / 100) * gridH;
    const labelKey = arrow.getAttribute('data-stage-handoff-arrow') ?? '';
    const labelText = doc.querySelector(`[data-stage-handoff-label="${labelKey}"]`)?.textContent?.trim() ?? labelKey;
    const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    parts.push(
      `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="#60a5fa" stroke-width="2.5" marker-end="url(#shot-arrow)"/>`,
      `<rect x="${(mx - 76).toFixed(1)}" y="${(my - 11).toFixed(1)}" width="152" height="22" rx="11" fill="#0f172a" stroke="#60a5fa" stroke-width="1.2"/>`,
      `<text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle" fill="#e0f2fe" font-size="10.5" font-weight="600">${esc(labelText.slice(0, 28))}</text>`,
    );
  }

  // Results shelf artifact chips
  if (shelfChips.length > 0) {
    const sy = gridY + gridH + 6;
    parts.push(
      `<rect x="14" y="${sy}" width="${width - 28}" height="${shelfH - 8}" rx="6" fill="#172033"/>`,
      `<text x="26" y="${sy + 24}" fill="#94a3b8" font-size="11" font-weight="600">Results shelf</text>`,
    );
    let cx = 114;
    for (const chip of shelfChips) {
      const chipText = `${chip.body}: ${chip.path}`;
      const cw = Math.min(260, Math.max(120, chipText.length * 7 + 20));
      parts.push(
        `<rect x="${cx}" y="${sy + 7}" width="${cw}" height="24" rx="12" fill="#0f172a" stroke="#475569" stroke-width="1"/>`,
        `<text x="${cx + 10}" y="${sy + 23}" fill="#e2e8f0" font-size="11">${esc(chipText.slice(0, 34))}</text>`,
      );
      cx += cw + 10;
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

export async function captureDesktopStagePng(doc: Document, outPath: string): Promise<{ png: Buffer; svg: string }> {
  const svg = renderDesktopStageDomSvg(doc);
  const png = await renderSvgToPngIsolated(svg);
  if (!png) throw new Error(`PNG rasterization failed for ${outPath}`);
  writeFileSync(outPath, png);
  return { png, svg };
}
