// A separate, local collection. It contains neither requests nor their identifiers.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drawingsFolder, GUEST_DRAWING_GRAPH } from '../exec-requests/guest-drawing.js';
import { ExecRequestStore } from '../exec-requests/store.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { guestRequest, isTakenDown } from './taken-down.js';

export const keptDrawingsFolder = (root: string): string => join(root, 'kept-drawings');
const MOST = 10; // not-policy: the host's requested maximum for this wall

/** Accept only the shape-only SVG emitted by guestDrawingKeep, not arbitrary SVG or metadata. */
function shapesOnly(svg: string): boolean {
  const outer = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 160 90" stroke-linecap="round" stroke-linejoin="round">(.*)<\/svg>$/u.exec(svg);
  if (!outer) return false;
  const path = /<path d="[MmLlHhVvCcSsQqTtAaZz0-9.,+\- eE]+" fill="(?:none|#[a-fA-F0-9]{6})"(?: stroke="#[a-fA-F0-9]{6}" stroke-width="[0-9.]+")?\/>/gu;
  const body = outer[1]!;
  return body.length > 0 && body.replace(path, '') === '';
}

/** Caller must obtain the guest's permission before making this local decision. */
export function keepDrawing(root: string, id: string, guestAgreed: boolean): 'kept' | 'already-kept' {
  if (!guestAgreed) throw new Error('Ask the guest before keeping a drawing.');
  const folder = keptDrawingsFolder(root);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return withFileLockSync(join(folder, '.lock'), () => {
    const w = new ExecRequestStore(root).get(id);
    if (!w || !guestRequest(w) || w.status !== 'done' || isTakenDown(root, id)) throw new Error('The drawing is not on the wall.');
    const seat = w.seats.find(s => s.graphId === GUEST_DRAWING_GRAPH && s.status === 'done');
    if (!seat || !/^[\w-]+$/u.test(seat.runId)) throw new Error('No completed drawing.');
    const svg = readFileSync(join(drawingsFolder(root), `${seat.runId}.svg`), 'utf8');
    if (!shapesOnly(svg)) throw new Error('The drawing is not a shape-only picture.');
    const name = `${createHash('sha256').update(svg).digest('hex')}.svg`;
    const files = readdirSync(folder).filter(f => f.endsWith('.svg'));
    if (files.includes(name)) return 'already-kept';
    if (files.length >= MOST) throw new Error('The wall already has ten drawings.');
    writeFileSync(join(folder, name), svg, { flag: 'wx', mode: 0o600 });
    return 'kept';
  }, { breakDeadHolder: true, staleMs: Infinity });
}
