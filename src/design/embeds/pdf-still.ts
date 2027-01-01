// DESIGN-BOARD-LIVE-CARDS — what stands for a PDF where its page cannot be drawn (a saved picture, a web link, an older version): a cover with its
// name and the page that is meant. The service has no page drawing in the customer's app; the page itself is drawn on top by the board (PdfCardPage.tsx).
import { fontStack, letterWidth } from '../free-canvas.js';

const INK = '#1d2751', QUIET = '#5c6585', LINE = '#e3e6ee', SOFT = '#f1f3f8'; // DESIGN.md colours
const EDGE = 20, NAME = 20, HIGH = 28, LINES = 4; // not-policy: as the heading of a Markdown card
const esc = (s: string): string => s.replace(/[^\t\n\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

/** `pages` null: it could not be counted. */
export function pdfStill(name: string, page: number, pages: number | null, w: number, h: number): string {
  const face = { weight: 700, family: 'Pretendard' }, lines = [''];
  let x = 0;
  for (const c of name) {
    const wide = letterWidth(c, face) * NAME;
    if (x + wide > w - EDGE * 2) { if (lines.length === LINES) { lines[LINES - 1] = `${lines[LINES - 1]!.slice(0, -1)}…`; break; } lines.push(''); x = 0; }
    lines[lines.length - 1] += c; x += wide;
  }
  const text = (words: string, y: number, size: number, colour: string, weight: number): string => `<text x="${EDGE}" y="${y}" font-family="${esc(fontStack('Pretendard'))}" font-size="${size}" font-weight="${weight}" fill="${colour}">${esc(words)}</text>`;
  const top = EDGE + 34; // not-policy: below the small word PDF
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="8" fill="#ffffff" stroke="${LINE}"/>`
    + `<rect x="${EDGE}" y="${EDGE}" width="44" height="22" rx="4" fill="${SOFT}"/><text x="${EDGE + 22}" y="${EDGE + 15}" text-anchor="middle" font-family="${esc(fontStack('Pretendard'))}" font-size="12" font-weight="700" fill="${QUIET}">PDF</text>`
    + lines.map((line, i) => text(line.trim(), top + (i + 1) * HIGH - 8, NAME, INK, 700)).join('')
    + text(pages === null ? `${page}` : `${Math.min(page, pages)} / ${pages}`, top + lines.length * HIGH + 18, 14, QUIET, 400) + '</svg>';
}
