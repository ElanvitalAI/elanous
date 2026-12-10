// ELS-LOOP-AGENT-CHAT · AGENT-POLICY-OVERLAY (OP 11-27 22:xx — «an approved 정책: change must NOT write the install-path
// agent.yaml (lost on the next eln update) · 대표 policies «YAML 로 관리»»). The live layer of a loop agent's numbers:
//   <state>/loop-agents/<id>/agent.overlay.yaml   — `policies:` only, numbers only (same idea as the llm-accounts overlay)
// merged on top of the SHIPPED graphs/loop-agents/<id>/agent.yaml wherever an agent.yaml is loaded (lintAgentDir), linted
// as the merged whole. The shipped file stays exactly as released, so `eln loop agent <id> overlay diff` is what OP turns
// into a repo PR, and removing a key from the overlay is the undo.
//
// 세 얼굴: 관측 = the overlay file ⊕ `eln loop agent <id> policy|lint|overlay show|diff` mark the layer «[overlay]» /
//          판단 근거 = only keys the shipped `policies:` block already holds as numbers; the merged agent.yaml must lint /
//          수복과 인계 = a broken overlay (bad yaml · unknown key · merged lint refused) is IGNORED with a warning — the agent
//          runs on the shipped file, never on a half-applied overlay.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Document, parseDocument } from 'yaml';

export const OVERLAY_FILE = 'agent.overlay.yaml';
const NUM_RE = /^-?\d+(\.\d+)?$/u;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/u;

/** <state>/loop-agents/<id>/agent.overlay.yaml */
export const agentOverlayPath = (stateRoot: string, id: string): string => join(stateRoot, 'loop-agents', id, OVERLAY_FILE);
/** The live overlay of the agent whose package dir is `dir` (the state root of this instance — tests run in a tmp one). */
export function liveOverlayPathFor(dir: string): string {
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return agentOverlayPath(effectiveInstanceRoot(), basename(dir));
}

// ── agent.yaml `policies:` lines (a line edit — comments and layout stay) ─────────────────────────────────────────────
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** The `policies:` line of `key` (top-level block only). */
export function policyLine(text: string, key: string): { index: number; line: string; value: string; indent: string; gap: string; tail: string } | null {
  const lines = text.split('\n');
  const start = lines.findIndex(l => /^policies:\s*(#.*)?$/u.test(l));
  if (start < 0) return null;
  const re = new RegExp(`^(\\s+)${esc(key)}:(\\s*)([^#]*?)(\\s*#.*)?$`, 'u');
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\S/u.test(l) && !l.startsWith('#')) break;
    const m = re.exec(l);
    if (m) return { index: i, line: l, value: m[3]!.trim(), indent: m[1]!, gap: m[2] || ' ', tail: m[4] ?? '' };
  }
  return null;
}
/** Every key of the top-level `policies:` block. */
export function policyKeys(text: string): string[] {
  const lines = text.split('\n'); const start = lines.findIndex(l => /^policies:\s*(#.*)?$/u.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\S/u.test(l) && !l.startsWith('#')) break;
    const m = /^ {2}([A-Za-z][A-Za-z0-9_]*):/u.exec(l);
    if (m) out.push(m[1]!);
  }
  return out;
}
/** The agent.yaml text with `policies.<key>` set to `value` (null = no such numeric key). */
export function setPolicy(text: string, key: string, value: number): { text: string; before: string; after: string; was: number } | null {
  const pl = policyLine(text, key);
  if (!pl || !NUM_RE.test(pl.value)) return null;
  const after = `${pl.indent}${key}:${pl.gap}${value}${pl.tail}`;
  const lines = text.split('\n'); lines[pl.index] = after;
  return { text: lines.join('\n'), before: pl.line, after, was: Number(pl.value) };
}
/** The shipped numeric value of `key` (null = not a numeric policy of this agent.yaml). */
export const shippedPolicy = (text: string, key: string): number | null => { const pl = policyLine(text, key); return pl && NUM_RE.test(pl.value) ? Number(pl.value) : null; };

// ── the overlay file ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface AgentOverlay { readonly present: boolean; readonly policies: Readonly<Record<string, number>>; readonly errors: readonly string[] }

/** Read an overlay: `policies:` with number values only (anything else = an error → the whole overlay is ignored). */
export function readAgentOverlay(path: string): AgentOverlay {
  if (!existsSync(path)) return { present: false, policies: {}, errors: [] };
  let doc;
  try { doc = parseDocument(readFileSync(path, 'utf8')); } catch (e) { return { present: true, policies: {}, errors: [`unreadable — ${e instanceof Error ? e.message : String(e)}`] }; }
  if (doc.errors.length) return { present: true, policies: {}, errors: [`bad yaml — ${doc.errors[0]!.message}`] };
  const j = (doc.toJS() ?? {}) as Record<string, unknown>;
  const errors: string[] = []; const policies: Record<string, number> = {};
  for (const k of Object.keys(j)) if (k !== 'policies') errors.push(`only policies: may be overlaid (found ${k}:)`);
  const p = j.policies ?? {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) errors.push('policies: must be a mapping');
  else for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (!KEY_RE.test(k)) errors.push(`policies.${k}: bad key`);
    else if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`policies.${k}: must be a number (got ${JSON.stringify(v)})`);
    else policies[k] = v;
  }
  return { present: true, policies, errors };
}

/** The shipped agent.yaml text with the overlay's policies applied (errors = keys the shipped file has no number for). */
export function mergeOverlayText(shipped: string, policies: Readonly<Record<string, number>>): { text: string; keys: string[]; errors: string[] } {
  let text = shipped; const keys: string[] = []; const errors: string[] = [];
  for (const [k, v] of Object.entries(policies)) {
    const s = setPolicy(text, k, v);
    if (!s) { errors.push(`policies.${k}: not a numeric policy of the shipped agent.yaml`); continue; }
    text = s.text; keys.push(k);
  }
  return { text, keys, errors };
}

/** Overlay text with `policies.<key>` = value (undefined = remove the key) — comments of the file stay. */
export function overlayTextWith(path: string, key: string, value: number | undefined, header = ''): string {
  const cur = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const doc = cur.trim() ? parseDocument(cur) : new Document({});
  if (!cur.trim() && header) doc.commentBefore = header;
  if (value === undefined) doc.deleteIn(['policies', key]);
  else doc.setIn(['policies', key], value);
  return doc.toString();
}

/** Atomic write (tmp ⊕ rename) · an overlay left with no policies is removed (the shipped file alone is in force). */
export function writeAgentOverlay(path: string, text: string): void {
  const j = (parseDocument(text).toJS() ?? {}) as { policies?: Record<string, unknown> | null };
  if (!j.policies || !Object.keys(j.policies).length) { rmSync(path, { force: true }); return; }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text); renameSync(tmp, path);
}
