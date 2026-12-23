// user-config/cas — CONFIG-CAS-DOOR (GUARDIAN-POD-POOL-GATE-WIRE · #47535 r1f must ①: «a guardian-only lock around separate
// get / set is not an atomic CAS shared with the other config writers»).
// S: `eln config set` reads the config outside any lock (getUserConfig) and writes the whole file under `<config>.lock`; a guardian
//    pool write as get → set could overwrite a value another writer had just put there.
// C: every whole-file writer of the user config (saveUserConfig · nexus patchUserConfig) already serializes on ONE file lock,
//    `<config>.lock` (storage/file-lock). A compare-and-set inside THAT lock is atomic against all of them.
// A: casUserConfigPath — inside `<config>.lock`: read the file fresh → the dotted key must equal `expected` (deep) → set `next` →
//    the overwrite guard → tmp ⊕ fsync → rename → directory fsync. Mismatch = nothing written (the current value is returned). CLI:
//    `eln config set <path> <value> --expect <json>`.
// 세 얼굴: 관측 = the result line (current value on a mismatch) / 판단 근거 = the file under the shared lock / 수복과 인계 = a mismatch or a
//   guard refusal writes nothing · the caller decides (the guardian lever records it as a refused act).
// Known limit (stated, not hidden): a writer that read the config BEFORE this write and saves its stale whole copy afterwards
// (saveUserConfig's read is outside the lock) can still revert this value — the caller's read-back check reports that.
import { closeSync, chmodSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { poolSnapshot, stagePoolWrite, type GateCommit } from './pool-writer.js';
import { dirname } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { guardConfigWrite } from '../kit/config-overwrite-guard/index.js';

export interface CasResult { readonly ok: boolean; readonly wrote: boolean; readonly current: unknown; readonly line: string }

/** #47623 r1 ④: a real deep equality — key order never matters · an absent key ≠ null · arrays by position. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== typeof b || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) { const bb = b as unknown[]; return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i])); }
  const ao = a as Record<string, unknown>; const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao); const bk = Object.keys(bo);
  return ak.length === bk.length && ak.every(k => Object.prototype.hasOwnProperty.call(bo, k) && deepEqual(ao[k], bo[k]));
}
const same = deepEqual;

function getAt(o: unknown, keys: readonly string[]): unknown {
  let cur = o;
  for (const k of keys) { if (!cur || typeof cur !== 'object') return undefined; cur = (cur as Record<string, unknown>)[k]; }
  return cur;
}
function setAt(o: Record<string, unknown>, keys: readonly string[], v: unknown): void {
  let cur = o;
  for (const k of keys.slice(0, -1)) {
    const nx = cur[k];
    if (!nx || typeof nx !== 'object' || Array.isArray(nx)) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys[keys.length - 1]!] = v;
}

/** Atomic compare-and-set of one dotted key in the user config file, under the lock every whole-file writer holds. Never throws. */
export function casUserConfigPath(o: { readonly path: string; readonly key: string; readonly expected: unknown; readonly next: unknown;
  readonly gate?: GateCommit;
  readonly undoGateId?: string;
  /** test seam: the lock (default = the shared `<config>.lock`) */ readonly lock?: <T>(fn: () => T) => T;
  /** test seam: directory fsync after rename (default = openSync(dir, 'r') + fsyncSync) */ readonly fsyncDir?: (dir: string) => void }): CasResult {
  const keys = o.key.split('.').filter(Boolean);
  if (!keys.length || keys.some(k => k === '__proto__' || k === 'constructor' || k === 'prototype')) return { ok: false, wrote: false, current: undefined, line: `bad key ${o.key}` };
  const lock = o.lock ?? (<T,>(fn: () => T): T => withFileLockSync(`${o.path}.lock`, fn));
  const fsyncDir = o.fsyncDir ?? ((dir: string) => {
    const dfd = openSync(dir, 'r');
    try { fsyncSync(dfd); } finally { closeSync(dfd); }
  });
  try {
    return lock(() => {
      if (!existsSync(o.path)) return { ok: false, wrote: false, current: undefined, line: `${o.path} missing — nothing written` };
      let raw: Record<string, unknown>;
      try { raw = JSON.parse(readFileSync(o.path, 'utf8')) as Record<string, unknown>; } catch { return { ok: false, wrote: false, current: undefined, line: `${o.path} unreadable — nothing written` }; }
      const cur = getAt(raw, keys);
      if (!same(cur, o.expected)) return { ok: false, wrote: false, current: cur, line: `${o.key} is ${JSON.stringify(cur ?? null)} — not the expected ${JSON.stringify(o.expected ?? null)} · nothing written` };
      const pool = ['harness', 'podPool'];
      const previous = poolSnapshot(o.path, getAt(raw, pool));
      const writesPool = keys[0] === 'harness' && (keys.length === 1 || keys[1] === 'podPool');
      if ((o.gate && (!same(keys, pool) || !same(previous, o.gate.expected)))
        || (o.undoGateId !== undefined && (previous.row?.writer !== 'guardian' || previous.row.id !== o.undoGateId))) {
        return { ok: false, wrote: false, current: cur, line: 'pool writer changed — nothing written' };
      }
      setAt(raw, keys, o.next);
      const text = `${JSON.stringify(raw, null, 2)}\n`;
      guardConfigWrite(o.path, text, { what: `compare-and-set ${o.key}` });
      const tmp = `${o.path}.cas-${randomUUID()}.tmp`;
      try {
        const fd = openSync(tmp, 'wx', 0o600);
        try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
        const spec = getAt(raw, pool);
        // Even a same-value set supersedes the guardian. Unrelated dotted
        // updates carry the existing writer through the atomic replacement.
        if (typeof spec === 'string' && (writesPool || previous.row)) {
          stagePoolWrite(o.path, tmp, previous, writesPool
            ? { id: o.gate?.id ?? randomUUID(), writer: o.gate ? 'guardian' : 'other', spec, caps: o.gate?.caps ?? {} }
            : previous.row!);
        }
        renameSync(tmp, o.path);
      } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
      }
      try {
        fsyncDir(dirname(o.path));
      } catch (e) {
        try { chmodSync(o.path, 0o600); } catch { /* best-effort */ }
        return {
          ok: false,
          wrote: true,
          current: o.next,
          line: `config CAS: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)} — written but not finalized`,
        };
      }
      try { chmodSync(o.path, 0o600); } catch { /* best-effort */ }
      return { ok: true, wrote: true, current: o.next, line: `${o.key} ${JSON.stringify(cur ?? null)} → ${JSON.stringify(o.next)}` };
    });
  } catch (e) { return { ok: false, wrote: false, current: undefined, line: `config CAS: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)} — nothing written` }; }
}
