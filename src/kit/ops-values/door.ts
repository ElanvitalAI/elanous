// OPS-VALUES-LEDGER-DOORS — door side: THE write door (setOpsValue / unsetOpsValue — `eln ops-value set|unset`) · whole-file and
// expiry-transition validation under one IMMEDIATE lock · `sync` · `show` rows. Split from live.ts for review size (r1e · no
// behaviour change); live.ts re-exports both halves.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { applyOverlay, checkValue, expiryPoints, getPath, parseValueText, rowLive, ruleFor, splitKey, type OpsRegistry, type OpsValue, type OpsValueRow } from './index.js';
import { buildCache, invalidateOpsValues, loadOpsRegistry, opsRegistryPath, policiesDir, readersDir, repoRoot, resolveOpsValues, snapshotState, writeCacheFile, type Resolved } from './reader.js';
import { OpsValueStore } from './store.js';

// ── the write door ───────────────────────────────────────────────────────────────────────────────────────────────────────
type WholeFileCheck = (doc: unknown) => void;
/** Per-file whole-policy check (cross-key rules the reader enforces · e.g. min_hands ≤ max_hands) — loaded before the write
 *  transaction so validation and the write run synchronously under one lock. Throws on an invalid document. */
async function wholeFileCheck(file: string): Promise<WholeFileCheck> {
  if (file === 'burst-actuators.yaml') { const m = await import('../hand-pool-scale/index.js'); return doc => { m.parseHandPoolScalePolicy(doc); }; }
  if (file === 'llm/mix.yaml') { const m = await import('../resource-facts/llm-mix.js'); return doc => { const r = m.parseMix(doc, file); if (r.errors.length) throw new Error(r.errors.join(' · ')); }; }
  if (file === 'llm/hands.yaml') { const p = await import('../resource-facts/llm-pack.js'); return doc => { p.activePoolOf({ accounts: {}, uses: {}, hands: doc as Record<string, unknown> }); }; }
  return () => {};
}

/** The policy `file` is valid with `rows` now AND after each of their expiries · null = valid. */
function transitionError(reg: OpsRegistry, file: string, doc: unknown, rows: readonly OpsValueRow[], nowMs: number, check: WholeFileCheck): string | null {
  for (const t of [nowMs, ...expiryPoints(rows, file, nowMs)]) {
    try { check(applyOverlay(reg, file, doc, rows, t).doc); } catch (e) {
      const when = t === nowMs ? 'now' : `after the expiry at ${new Date(t - 1).toISOString()}`;
      return `${file} would not parse ${when}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return null;
}

export interface WriteIn { readonly key: string; readonly value: string | OpsValue; readonly by: string; readonly why: string; readonly untilMs?: number | null }
export interface WriteOut { readonly ok: boolean; readonly error?: string; readonly rev?: number; readonly prev?: OpsValue | null; readonly yamlDefault?: unknown; readonly value?: OpsValue }
export interface DoorDeps { readonly stateRoot?: string; readonly root?: string; readonly now?: Date }

function yamlDoc(root: string, file: string): unknown {
  return parse(readFileSync(join(policiesDir(root), file), 'utf8'));
}

/** `eln ops-value set` — validate (registered · not deferred · writer · why · range · sum · path · whole file now and after every
 *  expiry) and write under one IMMEDIATE lock. Every refusal is a `rejected` audit row. */
export async function setOpsValue(w: WriteIn, deps: DoorDeps = {}): Promise<WriteOut> { return writeDoor('set', w, deps); }

/** `eln ops-value unset` — back to the YAML default, under the same checks (the remaining values must still parse · audited). */
export async function unsetOpsValue(key: string, by: string, why: string, deps: DoorDeps = {}): Promise<WriteOut> {
  return writeDoor('unset', { key, value: '', by, why }, deps);
}

async function writeDoor(op: 'set' | 'unset', w: WriteIn, deps: DoorDeps): Promise<WriteOut> {
  const root = deps.root ?? repoRoot(); const stateRoot = deps.stateRoot ?? elanousStateRoot(); const now = deps.now ?? new Date();
  const { reg, error } = loadOpsRegistry(opsRegistryPath(root));
  if (!reg) return { ok: false, error: `ops-values registry: ${error}` };
  const by = w.by.trim().toUpperCase(); const why = w.why.trim();
  const rule = ruleFor(reg, w.key); const sp = splitKey(w.key);
  const check = rule ? await wholeFileCheck(rule.file) : () => {};
  let doc: unknown; let docError: string | null = null;
  if (rule) { try { doc = yamlDoc(root, rule.file); } catch (e) { docError = `graphs/policies/${rule.file} unreadable: ${String(e).slice(0, 120)}`; } }
  const store = OpsValueStore.open(stateRoot)!;
  try {
    const out = store.atomic((): WriteOut => {
      const refuse = (e: string, v: unknown): WriteOut => { store.reject(w.key, v, by || '-', why || '-', `${op}: ${e}`, now.toISOString()); return { ok: false, error: e }; };
      if (reg.deferred[w.key] !== undefined) return refuse(`${w.key} is not ledger-adjustable yet (${reg.deferred[w.key]}) — its YAML stays canonical`, w.value);
      if (!rule || !sp) return refuse(`${w.key} is not a registered operating value (graphs/policies/ops-values.yaml keys) — a rule change is a PR`, w.value);
      if (!reg.writers.includes(by)) return refuse(`--by ${by || '(none)'} may not write operating values (writers: ${reg.writers.join(' · ')})`, w.value);
      if (!why) return refuse('--why is required (the CEO line or the reason)', w.value);
      if (docError) return refuse(docError, w.value);
      const live = store.current().filter(r => r.key !== w.key && rowLive(r, now.getTime()));
      const prev = store.get(w.key)?.value ?? null;
      if (op === 'unset') {
        if (prev === null) return refuse(`${w.key} has no ledger value (already the YAML default)`, null);
        const bad = transitionError(reg, rule.file, doc, live, now.getTime(), check);
        if (bad) return refuse(bad, null);
        return { ok: true, rev: store.unset(w.key, by, why, now.toISOString())!, prev };
      }
      if (w.untilMs !== undefined && w.untilMs !== null && w.untilMs <= now.getTime()) return refuse('--until is in the past', w.value);
      let value: OpsValue;
      try { value = typeof w.value === 'string' ? parseValueText(rule, w.value) : w.value; } catch (e) { return refuse(e instanceof Error ? e.message : String(e), w.value); }
      const yamlDefault = getPath(doc, sp.path);
      const bad = checkValue(rule, w.key, value, yamlDefault);
      if (bad) return refuse(bad, value);
      const until = w.untilMs ? new Date(w.untilMs).toISOString() : null;
      const candidate: OpsValueRow = { key: w.key, value, rev: 0, by, why, until, setAt: now.toISOString() };
      const badT = transitionError(reg, rule.file, doc, [...live, candidate], now.getTime(), check);
      if (badT) return refuse(badT, value);
      return { ok: true, rev: store.set(w.key, value, by, why, until, now.toISOString()), prev, yamlDefault, value };
    });
    if (out.ok) { try { writeCacheFile(stateRoot, buildCache(store.current(), store.rev(), now)); } catch { /* derived: `show` reports it · `sync` rebuilds */ } }
    invalidateOpsValues();
    return out;
  } finally { store.close(); }
}

/** `eln ops-value sync` — rebuild the derived snapshot from the ledger. */
export function syncSnapshot(deps: DoorDeps = {}): { rev: number; values: number } {
  const stateRoot = deps.stateRoot ?? elanousStateRoot();
  invalidateOpsValues();
  const r = resolveOpsValues(stateRoot);
  writeCacheFile(stateRoot, buildCache(r.rows, r.rev, deps.now ?? new Date()));
  return { rev: r.rev, values: r.rows.length };
}

/** `eln ops-value show` rows: every exact registered key ⊕ every key with a ledger value ⊕ the deferred keys. */
export interface ShowRow { readonly key: string; readonly owner?: string; readonly yamlDefault: unknown; readonly ledger: OpsValueRow | null; readonly effective: unknown; readonly source: 'ledger' | 'yaml' | 'expired' | 'deferred' }
export function showRows(deps: DoorDeps = {}): { rows: ShowRow[]; resolved: Resolved; snapshot: string; readers: Record<string, Record<string, { rev: number; at: string }>>; error: string | null } {
  const root = deps.root ?? repoRoot(); const stateRoot = deps.stateRoot ?? elanousStateRoot(); const now = deps.now ?? new Date();
  const { reg, error } = loadOpsRegistry(opsRegistryPath(root));
  const resolved = resolveOpsValues(stateRoot);
  const rows: ShowRow[] = [];
  if (reg) {
    const docs = new Map<string, unknown>();
    const defOf = (file: string, path: readonly string[]): unknown => {
      if (!docs.has(file)) { try { docs.set(file, yamlDoc(root, file)); } catch { docs.set(file, undefined); } }
      return getPath(docs.get(file), path);
    };
    const keys = new Set<string>([...reg.keys.filter(k => !k.path.includes('*')).map(k => k.pattern), ...resolved.rows.map(r => r.key)]);
    for (const key of [...keys].sort()) {
      const rule = ruleFor(reg, key); const sp = splitKey(key);
      if (!rule || !sp) continue;
      const def = defOf(rule.file, sp.path);
      const led = resolved.rows.find(r => r.key === key) ?? null;
      const live = !!led && rowLive(led, now.getTime());
      rows.push({ key, owner: rule.owner, yamlDefault: def, ledger: led, effective: live ? led!.value : def, source: led ? (live ? 'ledger' : 'expired') : 'yaml' });
    }
    for (const key of Object.keys(reg.deferred).sort()) {
      const sp = splitKey(key)!; const def = defOf(sp.file, sp.path);
      rows.push({ key, yamlDefault: def, ledger: null, effective: def, source: 'deferred' });
    }
  }
  const readers: Record<string, Record<string, { rev: number; at: string }>> = {};
  try {
    for (const f of readdirSync(readersDir(stateRoot))) if (f.endsWith('.json')) { try { readers[f.slice(0, -5)] = JSON.parse(readFileSync(join(readersDir(stateRoot), f), 'utf8')); } catch { /* */ } }
  } catch { /* none yet */ }
  return { rows, resolved, snapshot: snapshotState(stateRoot, resolved.rev), readers, error };
}
