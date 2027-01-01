// «… 그려 줘»: a picture for a big screen, drawn by the person's own AI as plain shapes and seen while it is painted. No picture service.
// The AI's first word says whether it may stand on a wall; only its shapes are taken, each checked and in the colours of one series.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { svgToShape } from '../design/canvas-ops.js';
import type { DesignPath } from '../design/free-canvas.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { standsIn, WHO } from './guest-book.js';
import { nothingElse, oneInEnglish, upTo } from './one-task.js';

export const GUEST_DRAWING_GRAPH = 'guest-drawing';
export const DRAWING_WAITS = '그림 한 장';
export const DRAWING_STEP = '그리고 있어요';
export const NOT_DRAWN = '이 그림은 그리지 않았습니다. 다른 것을 말해 주세요.';
export const NOTHING_TO_DRAW = '무엇을 그릴지 함께 말해 주세요. 예: 우주를 나는 고래 그려 줘';
const WISH = new RegExp(String.raw`(?:\S.*그려\s*(?:주세요|주십시오|줄래요|줄래|줘요|줘|봐)${WHO}|(?:please\s+)?draw\s+(?:me\s+)?.*)[\s.!~?]*$`, 'isu');
/** A drawing that has to be right is work for the planner, not for a picture on the wall. */
const PLAN = /차트|그래프|다이어그램|도표|흐름도|순서도|조직도|구조도|설계도|평면도|배선도|화면|로고|아이콘|chart|graph|diagram|wireframe|logo|icon/iu;
const DRAWN = /그려\s*(?:주|줘|줄|봐)/gu, POLITE = /^\W*(?:(?:please|can|could|would|will|you|hey|hi|hello|now|just)\b[\s,]*)*draw\b/iu;
/** One picture and nothing else: with a second task beside it the planner has to keep both. */
const one = (text: string): boolean => /[가-힣]/u.test(text) ? nothingElse(upTo(text, DRAWN)) : POLITE.test(text) && oneInEnglish(text);
export const drawingWish = (text: string): boolean => (WISH.test(text.trim()) && !PLAN.test(text) && one(text.trim())) || text.trim() === DRAWING_WAITS;

const SERIES = ['#F7EED7', '#EAD9B5', '#E7AD70', '#D3A47A', '#C77C67', '#A9B99B', '#789A83', '#526F64', '#5E9C88', '#3F7770', '#66564C', '#3F5752', '#24364B', '#345060'] as const;
const SHAPES_MOST = 90, TELLS_MOST = 24_000, SUBJECT_MOST = 60; // not-policy: twice what a picture of this kind needs, and one line under it
const rgb = (hex: string): number[] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
/** All pictures of an evening hang side by side: a colour outside the series becomes its nearest one. */
function ofSeries(colour: string | undefined): string | undefined {
  if (!colour || colour === 'none') return colour;
  const full = colour.length < 6 ? `#${[...colour.slice(1, 4)].map((c) => c + c).join('')}` : colour.slice(0, 7), want = rgb(full);
  const far = (hex: string): number => rgb(hex).reduce((sum, v, i) => sum + (v - want[i]!) ** 2, 0);
  return SERIES.reduce((best, hex) => far(hex) < far(best) ? hex : best);
}

export interface Drawing { readonly verdict: 'yes' | 'no' | 'empty' | null; /** What was asked for, in the guest's own words; empty until it is known. */ readonly subject: string; readonly picture: string | null; readonly shapes: number }
/** What the AI has written so far. Whole shapes only: one that is still being written waits. */
export function readDrawing(ask: string, written: string): Drawing {
  const text = written.slice(0, TELLS_MOST), [first = '', second = ''] = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const verdict = first === 'yes' || first === 'no' || first === 'empty' ? first : null, whole = text.split('\n').filter((l) => l.trim()).length > 2;
  const none: Drawing = { verdict, subject: '', picture: null, shapes: 0 };
  // The words under the picture are the guest's, or there are none and no picture.
  if (verdict !== 'yes' || !whole || !standsIn(ask, second) || [...second].length > SUBJECT_MOST) return none;
  const paths: DesignPath[] = [];
  for (const [tag] of text.matchAll(/<(?:path|circle|ellipse|rect|polygon)\b[^<>]*\/>/gu)) {
    if (paths.length >= SHAPES_MOST) break;
    try { for (const p of svgToShape(`<svg viewBox="0 0 160 90">${tag}</svg>`).paths) paths.push({ ...p, ...(p.fill ? { fill: ofSeries(p.fill)! } : {}), ...(p.stroke ? { stroke: ofSeries(p.stroke)! } : {}) }); } catch { /* one odd shape is left out, the picture goes on */ }
  }
  const drawn = paths.map((p) => `<path d="${p.d}" fill="${p.fill ?? 'none'}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.strokeWidth ?? 1}"` : ''}/>`).join('');
  return { verdict, subject: second, shapes: paths.length, picture: paths.length ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" stroke-linecap="round" stroke-linejoin="round">${drawn}</svg>` : null };
}

const FEWEST = 6; // not-policy: a ground and something on it; fewer is a broken answer
export const drawingsFolder = (root: string): string => join(root, 'drawings');
/** The step after the drawing: keep the picture as a file of its own, or say why there is none. */
export const guestDrawingKeep: InProcessHandler = (ctx) => {
  const input = (ctx.graphInput ?? ctx.input) as { ask?: unknown } | null, ask = typeof input?.ask === 'string' ? input.ask : '';
  const got = readDrawing(ask, typeof ctx.outputs.draw === 'string' ? ctx.outputs.draw : '');
  if (got.verdict === 'empty') return { ok: true, outcome: 'done', result: { summary: NOTHING_TO_DRAW } };
  if (got.verdict === 'no' || (got.verdict === 'yes' && !got.subject)) return { ok: true, outcome: 'done', result: { summary: NOT_DRAWN } };
  if (!got.picture || got.shapes < FEWEST) return { ok: false, outcome: 'fail', error: '그림이 끝까지 오지 않았습니다. 한 번 더 말해 주세요.' };
  const folder = drawingsFolder(ctx.stateRoot ?? effectiveInstanceRoot());
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, `${ctx.runId.replace(/[^\w-]/gu, '')}.svg`), got.picture, { mode: 0o600 });
  return { ok: true, outcome: 'done', result: { summary: got.subject, shapes: got.shapes } };
};
