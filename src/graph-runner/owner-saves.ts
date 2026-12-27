// OWNER-SAVES — which graph files the owner of this PC saved in our own window. The save door writes the line (the place of the file and the
// hash of its text), the runner reads it. Neither the text nor the name of a folder says so: a plugin's graph, a file that was received and a
// file somebody changed outside the window have no line that fits.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { peerEditRunGate } from '../nexus/api/graph-peer-edit.js';

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');
const lineOf = (place: string): string => join(elanousStateRoot(), 'graph-owner-saves', `${hash(place)}.json`);

/** Called by a save door, after the file is written, for the owner only (never for a peer who may edit). A line that cannot be written closes, it does not break the save. */
export function recordOwnerSave(file: string, text: string): void {
  try {
    const place = realpathSync(file), line = lineOf(place), temp = `${line}.${process.pid}.tmp`;
    mkdirSync(dirname(line), { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify({ place, sha256: hash(text), at: new Date().toISOString() }), { mode: 0o600 });
    renameSync(temp, line);
  } catch (error) { debug.log('graph.owner-saves', 'not-recorded', { file, error: String(error).slice(0, 200) }, { level: 'warn' }); }
}

/** The owner saved exactly this text at exactly this place. */
export function savedByOwner(file: string, text: string): boolean {
  let place: string;
  try { place = realpathSync(file); } catch { return false; }
  let line: string;
  try { line = readFileSync(lineOf(place), 'utf8'); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' && savedBeforeTheLines(place, text); }
  try { const row = JSON.parse(line) as { place?: unknown; sha256?: unknown }; return row.place === place && row.sha256 === hash(text); } catch { return false; }
}

/** A graph saved before there were lines: the same door kept every version it wrote beside «my graphs», and its last one is this text. */
function savedBeforeTheLines(place: string, text: string): boolean {
  try {
    const mine = realpathSync(join(elanousStateRoot(), 'graphs')), id = basename(place, '.yaml');
    if (place !== `${mine}${sep}${id}.yaml` || !peerEditRunGate(mine, id).ok) return false;
    const last = readdirSync(join(mine, '.versions', id)).filter(name => name.endsWith('.yaml')).sort().at(-1);
    return last !== undefined && readFileSync(join(mine, '.versions', id, last), 'utf8') === text;
  } catch { return false; }
}
