// Situation: a work envelope must carry the same contract to every body.
// Complication: lost conditions, secrets, and ambiguous replies hide unfinished work.
// Question: how can the contract and its evidence remain visible and safe?
// Answer: validate and hash all fields, then judge each condition from the last matching receipt.
import { createHash } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { Edit } from '../../worker/self-check.js';

export interface WorkEnvelope {
  readonly schema: 'grid-envelope@1'; readonly kind: string; readonly do: string;
  readonly done: readonly { readonly id: string; readonly text: string; readonly scene?: string; /** What the captain runs to see it: test files, scenes, «kept», «neighbours», «own» (./measure.ts) */ readonly show?: readonly string[] }[];
  readonly inputs: readonly { readonly at: string; readonly sha256: string }[];
  readonly write: readonly string[]; readonly skills: readonly { readonly name: string; readonly version: string; readonly sha256: string }[];
  readonly brain: string; readonly limits: { readonly minutes: number; readonly gb: number; readonly tries: number };
  /** An open pull request this piece repairs: the body starts from its head and its commits go back to its branch. */
  readonly from?: { readonly pr: number; readonly branch: string; readonly head: string };
  readonly result: string; readonly never: readonly string[]; readonly ask: string;
}
const SHOW = /^(?:kept|neighbours|own|[\w-]+\/[\w-]+|(?!.*\.\.)[\w@()[\]./-]+\.test\.[jt]sx?)$/u;
export const GRID_BODIES = ['subagent', 'child-harness', 'mission', 'hand-tab'] as const;
export type GridBody = typeof GRID_BODIES[number];
export type GridReceipt = { envelope: string; lines: { id: string; state: 'proven' | 'not-measured' | 'not-done'; by?: string; /** The line of the product without which it is red: how a repair of a test alone is shown (./measure.ts) */ cut?: Edit }[]; complete: boolean };

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
export function envelopeId(e: WorkEnvelope): string { return createHash('sha256').update(canonical(e)).digest('hex'); }

// The token shapes are shared with the repository's friction-ledger secret scan.
const server = /\bssh\s+\S+|\b[\w.-]+@[a-z][\w.-]*|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|(?<![\w/.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|internal|local|edu|gov)\b/iu;
export function parseEnvelope(raw: unknown): { ok: true; envelope: WorkEnvelope } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const fail = (path: string, reason: string) => { errors.push(`${path}: ${reason}`); };
  const obj = (value: unknown, path: string, keys: string[]): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { fail(path, 'expected object'); return {}; }
    const o = value as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!keys.includes(k)) fail(`${path}.${k}`, 'unknown field');
    return o;
  };
  const text = (value: unknown, path: string, hash = false) => {
    if (typeof value !== 'string' || !value.trim()) { fail(path, 'expected nonempty text'); return; }
    if (!hash && redactSecretText(value) !== value) fail(path, 'contains a secret');
    if (server.test(value)) fail(path, 'contains a server or address');
    if (hash && !/^[0-9a-f]{64}$/u.test(value)) fail(path, 'expected sha256 hex');
  };
  const pathText = (value: unknown, path: string) => {
    text(value, path);
    if (typeof value === 'string' && (/^(?:\/|[a-z]:|\\)/iu.test(value) || value.includes('\\') || value.split('/').some(p => !p || p === '.' || p === '..'))) fail(path, 'expected repository path');
  };
  const array = (v: unknown, path: string, visit: (x: unknown, p: string) => void, required = false) => {
    if (!Array.isArray(v)) { fail(path, 'expected array'); return; }
    if (required && !v.length) fail(path, 'must not be empty');
    v.forEach((x, i) => visit(x, `${path}[${i}]`));
  };
  const e = obj(raw, 'envelope', ['schema', 'kind', 'do', 'done', 'inputs', 'write', 'skills', 'brain', 'limits', 'from', 'result', 'never', 'ask']);
  for (const k of ['schema', 'kind', 'do', 'brain', 'result', 'ask']) text(e[k], k);
  if (e.schema !== 'grid-envelope@1') fail('schema', 'unsupported schema');
  const ids = new Set<string>();
  array(e.done, 'done', (v, p) => {
    const d = obj(v, p, ['id', 'text', 'scene', 'show']); text(d.id, `${p}.id`); text(d.text, `${p}.text`);
    if (d.scene !== undefined) text(d.scene, `${p}.scene`);
    if (d.show !== undefined) array(d.show, `${p}.show`, (x, at) => { if (typeof x !== 'string' || !SHOW.test(x)) fail(at, 'expected a test file, a scene, kept, neighbours or own'); });
    if (typeof d.id === 'string') { if (ids.has(d.id)) fail(`${p}.id`, `duplicate ${d.id}`); ids.add(d.id); }
  }, true);
  array(e.inputs, 'inputs', (v, p) => { const x = obj(v, p, ['at', 'sha256']); pathText(x.at, `${p}.at`); text(x.sha256, `${p}.sha256`, true); });
  array(e.write, 'write', pathText);
  array(e.skills, 'skills', (v, p) => { const x = obj(v, p, ['name', 'version', 'sha256']); text(x.name, `${p}.name`); text(x.version, `${p}.version`); text(x.sha256, `${p}.sha256`, true); });
  array(e.never, 'never', text);
  const limits = obj(e.limits, 'limits', ['minutes', 'gb', 'tries']);
  for (const k of ['minutes', 'gb', 'tries']) if (typeof limits[k] !== 'number' || !Number.isFinite(limits[k]) || (limits[k] as number) <= 0) fail(`limits.${k}`, 'expected positive number');
  if (e.from !== undefined) {
    const f = obj(e.from, 'from', ['pr', 'branch', 'head']);
    if (!Number.isInteger(f.pr) || (f.pr as number) <= 0) fail('from.pr', 'expected a pull request number');
    if (typeof f.branch !== 'string' || !/^[\w./-]+$/u.test(f.branch) || f.branch.includes('..')) fail('from.branch', 'expected a branch name');
    if (typeof f.head !== 'string' || !/^[0-9a-f]{40}$/u.test(f.head)) fail('from.head', 'expected a commit');
  }
  return errors.length ? { ok: false, errors } : { ok: true, envelope: raw as WorkEnvelope };
}
export function toBody(e: WorkEnvelope, body: GridBody): { text: string; files: readonly string[] } {
  const id = envelopeId(e);
  const instructions: Record<GridBody, string> = {
    subagent: 'A subagent commits in its own folder and does not push.',
    'child-harness': 'A child harness commits in its own folder and does not push.',
    mission: 'A mission commits and pushes nothing.',
    'hand-tab': "A hand tab is a person's window and commits and pushes nothing.",
  };
  const text = [JSON.stringify(e, null, 2), ...e.done.map(d => `${d.id}: ${d.text}${d.scene ? ` (${d.scene})` : ''}`),
    ...e.skills.map(s => `${s.name}@${s.version} ${s.sha256}`), instructions[body], 'When all of it is true on this commit already, change nothing and answer each line with: proven already, and what you saw.',
    'A condition whose test or scene you had to change yourself, because it held something out of date, is shown only with one line more under its line in the block: '
      + '<condition> cut {"file":"<product file>","was":"<exact text, once in that file>","now":"<what stands there without it>"}. The cut takes out the rule the condition is about; it leaves code that still runs, and a check that stood in the test or scene before you came goes red by it. Try it, then put the file back. Never leave out a case or a check. When there is no such line, say so: a person reads it then.', 'Answer with this block, at the end of your last answer and also at the end of the message of your last commit:', `GRID_RECEIPT ${id}`,
    ...e.done.map(d => `${d.id} proven <what shows it> | ${d.id} not-measured <why> | ${d.id} not-done <why>`), 'GRID_END'].join('\n');
  return { text, files: e.write };
}
function readCut(raw: string | undefined): Edit | null {
  try { const c = JSON.parse(raw ?? 'null') as Edit | null; return c && [c.file, c.was, c.now].every(x => typeof x === 'string') && !!c.was.trim() && c.was !== c.now ? { file: c.file, was: c.was, now: c.now } : null; } catch { return null; }
}
export function readReceipt(e: WorkEnvelope, reply: string): GridReceipt {
  const id = envelopeId(e), lines = reply.split(/\r?\n/u); let block: string[] = [];
  for (let i = 0; i < lines.length; i++) if (lines[i]?.trim() === `GRID_RECEIPT ${id}`) {
    const start = i + 1; let end = start;
    while (end < lines.length && lines[end]?.trim() !== 'GRID_END' && !lines[end]?.trim().startsWith('GRID_RECEIPT ')) end++;
    if (lines[end]?.trim() === 'GRID_END') block = lines.slice(start, end);
  }
  const results: GridReceipt['lines'] = e.done.map(d => {
    const found = block.map(line => /^(\S+)\s+(proven|not-measured|not-done)(?:\s+(.*\S))?\s*$/u.exec(line.trim())).filter(m => m?.[1] === d.id).at(-1);
    if (!found) return { id: d.id, state: 'not-done' };
    // The template of toBody, quoted back, proves nothing.
    const state = found[2] === 'proven' && (!found[3] || found[3].startsWith('<')) ? 'not-measured' : found[2] as GridReceipt['lines'][number]['state'];
    const cut = readCut(block.map(l => l.trim()).filter(l => l.startsWith(`${d.id} cut {`)).at(-1)?.slice(d.id.length + 5));
    return { id: d.id, state, ...(found[3] ? { by: found[3] } : {}), ...(cut ? { cut } : {}) };
  });
  return { envelope: id, lines: results, complete: results.every(l => l.state === 'proven') };
}
