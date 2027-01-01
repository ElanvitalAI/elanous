// OPS-VALUES-LEDGER-DOORS — door side: THE write door (setOpsValue / unsetOpsValue — `eln ops-value set|unset`) · whole-file and
// expiry-transition validation under one IMMEDIATE lock · `sync` · `show` rows. Split from live.ts for review size (r1e · no
// behaviour change); live.ts re-exports both halves.
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { isSecretOrPermissionKey, requiresMoneyApproval, boundedMoney, usedValue, applyOverlay, checkValue, expiryPoints, getPath, parseValueText, markKept, rowLive, ruleFor, splitKey, standing, type OpsRegistry, type OpsValue, type OpsValueRow, phaseBudgetRule } from './index.js';
import { WorldWriteRejected } from '../../nexus/world/guard.js';
import type { DesiredRow } from '../op-phase/index.js';
import { buildCache, invalidateOpsValues, loadOpsRegistry, opsRegistryPath, policiesDir, readersDir, repoRoot, resolveOpsValues, snapshotState, writeCacheFile, type Resolved } from './reader.js';
import { CHECK_POOL_OPS_KEY, gateHostsMovedForShare, isEligibleGateHost, SHARE_OPS_KEY } from '../resource-facts/check-pool.js';
import { OpsValueStore, phaseHandBudgetKey } from './store.js';

function syncCheckPoolRow(store: OpsValueStore, reg: OpsRegistry, sharePct: number, by: string, why: string, until: string | null, now: Date, ref: string | null): void {
  if (!ruleFor(reg, CHECK_POOL_OPS_KEY)) return;
  let moved: string[] = [];
  if (sharePct > 0) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resourceFacts } = require('../resource-facts/facts.js') as typeof import('../resource-facts/facts.js');
      const gateHosts = resourceFacts({ fresh: true, now }).hosts.filter(isEligibleGateHost);
      moved = gateHostsMovedForShare(gateHosts, sharePct);
    } catch { /* no resource facts available yet */ }
  }
  const after = moved.length ? moved.join(',') : 'none';
  const prevRow = store.get(CHECK_POOL_OPS_KEY);
  const live = !!prevRow && rowLive(prevRow, now.getTime());
  const before = live ? prevRow.value : 'none';
  const prevUntil = prevRow?.until ?? null;
  if (!prevRow || !live || before !== after || prevUntil !== until) {
    store.set(CHECK_POOL_OPS_KEY, after, by, `${SHARE_OPS_KEY}=${sharePct}: ${why}`, until, now.toISOString(), { before, after, ref });
  }
}

// ── the write door ───────────────────────────────────────────────────────────────────────────────────────────────────────
type WholeFileCheck = (doc: unknown) => void;
/** Per-file whole-policy check (cross-key rules the reader enforces · e.g. min_hands ≤ max_hands) — loaded before the write
 *  transaction so validation and the write run synchronously under one lock. Throws on an invalid document. */
async function wholeFileCheck(file: string): Promise<WholeFileCheck> {
  if (file === 'burst-actuators.yaml') {
    const m = await import('../hand-pool-scale/index.js'); const b = await import('../../loops/op-pulse-burst-actuate.js'); const { stringify } = await import('yaml');
    return doc => { m.parseHandPoolScalePolicy(doc); b.parseBurstActuatorPolicy(stringify(doc)); };
  }
  if (file === 'llm/mix.yaml') { const m = await import('../resource-facts/llm-mix.js'); return doc => { const r = m.parseMix(doc, file); if (r.errors.length) throw new Error(r.errors.join(' · ')); }; }
  if (file === 'llm/hands.yaml') { const p = await import('../resource-facts/llm-pack.js'); return doc => { p.activePoolOf({ accounts: {}, uses: {}, hands: doc as Record<string, unknown> }); }; }
  // CAPACITY-OPS-VALUES: each capacity file's own strict parser (or its cross-key rule) — a value that would break the reader is refused
  if (file === 'stage-slots.yaml') { const m = await import('../stage-slots/policy.js'); return doc => { m.parseStageSlotsPolicy(doc); }; }
  if (file === 'hand-spawn.yaml') { const m = await import('../hand-spawn/policy.js'); return doc => { m.parseHandSpawnPolicy(doc); }; }
  if (file === 'land-checks-remote.yaml') {
    const { stringify } = await import('yaml');
    const c = await import('../resource-facts/capacity.js'); const l = await import('../../land-graph/land-checks-remote.js');
    return doc => { const t = stringify(doc); c.parseCapacityPolicy(t); l.parseLandChecksPolicy(t); };
  }
  // CAPACITY-OPS-VALUES PR 2 — text parsers get the re-serialised document
  const text = async (): Promise<(d: unknown) => string> => { const { stringify } = await import('yaml'); return d => stringify(d); };
  if (file === 'loop-tick-budget.yaml') {
    const m = await import('../loop-tick-budget/index.js'); const t = await text();
    return doc => { for (const agent of Object.keys((doc as { agents?: object } | null)?.agents ?? {})) m.parseTickBudgetPolicy(t(doc), agent); };
  }
  if (file === 'review-host-caps.yaml') {
    const c = await import('../review-host-caps/index.js'); const r = await import('../../agent-substrate/review-placement.js');
    return doc => { c.parseReviewHostCapsPolicy(doc); r.parseReviewPlacementPolicy(doc); };
  }
  if (file === 'pregate-host-spread.yaml') { const m = await import('../resource-facts/host-spread.js'); const t = await text(); return doc => { m.parseHostSpreadPolicy(t(doc)); }; }
  if (file === 'gate-pool-elastic.yaml') { const m = await import('../../res-graphs/gate-pool-elastic.js'); const t = await text(); return doc => { m.parseGatePoolElasticPolicy(t(doc)); }; }
  if (file === 'fleet-conductor.yaml') { const m = await import('../fleet-conductor/index.js'); const t = await text(); return doc => { m.parseFleetConductorPolicyText(t(doc)); }; }
  // FLEET-CANARY-OBSERVE-ONLY: 12-21 a gate turned off under required 1 made canaryPolicy throw and killed the fleet read node for 2.4h
  if (file === 'brain-door.yaml') { const m = await import('../brain-door/policy.js'); const t = await text(); return doc => { const r = m.parseBrainDoorPolicy(t(doc)); if (r.errors.length) throw new Error(r.errors.join(' · ')); }; }
  if (file === 'fleet-canary.yaml') { const m = await import('../pr-steward/fleet-canary.js'); const t = await text(); return doc => { m.canaryPolicy(t(doc)); }; }
  if (file === 'ready-pool.yaml') { const m = await import('../../res-graphs/ready-pool.js'); const t = await text(); return doc => { m.parseReadyPoolPolicy(t(doc)); }; }
  if (file === 'tick-spawn.yaml') return doc => {
    const d = (doc ?? {}) as Record<string, unknown>;
    if (typeof d.max_children === 'number' && typeof d.max_children_ceiling === 'number' && d.max_children_ceiling < d.max_children) throw new Error(`max_children_ceiling ${d.max_children_ceiling} < max_children ${d.max_children}`);
  };
  if (file === 'guardian-spot-workers.yaml') {
    const { parseSpotBidPolicy } = await import('../../res-graphs/spot-workers.js');
    return doc => { parseSpotBidPolicy(doc); };
  }
  if (file === 'guardian-spot-workers/fleet.yaml') return doc => {
    const f = ((doc ?? {}) as { fleet?: { min_workers?: unknown; max_workers?: unknown } }).fleet ?? {};
    if (typeof f.min_workers === 'number' && typeof f.max_workers === 'number' && f.max_workers < f.min_workers) throw new Error(`fleet.max_workers ${f.max_workers} < fleet.min_workers ${f.min_workers}`);
  };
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

export interface WriteIn { readonly expected?: number; readonly key: string; readonly value: string | OpsValue; readonly by: string; readonly why: string; readonly untilMs?: number | null; readonly ref?: string | null; readonly restorePrevious?: boolean; /** it may end at --until: nobody is asked before, and it does not wait for an answer */ readonly ends?: boolean }

/** OPS-VALUE-AUDIT-WHY: the crown / decision id a write cites — `--ref` first, else the first `crown-…` / `dec-…` / `decision-…` id in the reason. */
export function auditRefOf(why: string, ref?: string | null): string | null {
  const r = ref?.trim();
  if (r) return r;
  return /\b((?:crown|decision|dec)-[A-Za-z0-9][\w.:-]*)/u.exec(why)?.[1] ?? null;
}
export interface WriteOut { readonly ok: boolean; readonly warning?: string; readonly forbidden?: boolean; readonly error?: string; readonly rev?: number; readonly prev?: OpsValue | null; readonly yamlDefault?: unknown; readonly value?: OpsValue }
export interface DoorDeps {
  readonly stateRoot?: string; readonly root?: string; readonly now?: Date; readonly commitRepo?: string;
  readonly expectedRev?: number;
  readonly expectedKeyRev?: number;
  /** Persist dependent state before the set becomes visible. Throw to roll back the ledger transaction. */
  readonly beforeSetCommit?: (rev: number) => void;
}

function yamlDoc(root: string, file: string): unknown {
  return parse(readFileSync(join(policiesDir(root), file), 'utf8'));
}

/** `eln ops-value set` — validate (registered · not deferred · writer · why · range · sum · path · whole file now and after every
 *  expiry) and write under one IMMEDIATE lock. Every refusal is a `rejected` audit row. */
export async function setOpsValue(w: WriteIn, deps: DoorDeps = {}): Promise<WriteOut> { return writeDoor('set', w, deps); }

/** `eln ops-value unset` — back to the YAML default, under the same checks (the remaining values must still parse · audited). */
export async function unsetOpsValue(key: string, by: string, why: string, deps: DoorDeps = {}, ref?: string | null): Promise<WriteOut> {
  return writeDoor('unset', { key, value: '', by, why, ref }, deps);
}

/** Only an approved phase can open the signed hand-budget path. Use the decided (possibly clamped) expiry. */
export async function setPhaseHandBudget(row: DesiredRow, stateRoot: string, mode: 'renew' | 'shorten' = 'renew'): Promise<WriteOut & { committed?: DesiredRow }> {
  const { appendRow } = await import('../op-phase/live.js');
  const value = row.budgets.hands_usd_day;
  if (value === undefined || row.decision !== 'approved') throw new Error('missing approved hand budget');
  const key = phaseHandBudgetKey();
  let committed = row;
  const out = await writeDoor('set', { key, value, by: row.by, why: row.why, untilMs: row.until === null ? null : Date.parse(row.until) },
    { stateRoot }, () => { committed = appendRow(stateRoot, row, mode); });
  return out.ok ? { ...out, committed } : out;
}

/** The value a stop by the train manager replaced, with its end time · null = the live value is not its stop (or nothing stood before it). */
export function valueBeforeStop(store: OpsValueStore, key: string, now: Date): { value: OpsValue; until: string | null } | null {
  const row = store.get(key);
  if (!row || row.by !== 'TRAIN-MANAGER' || row.value !== 0 || !rowLive(row, now.getTime())) return null;
  const [stop, prior] = store.history(key, 200).filter(e => e.type !== 'rejected');   // not-policy: refused tries between the two writes
  return stop?.seq === row.rev && prior?.type === 'set' && prior.value !== null ? { value: prior.value, until: prior.until } : null;
}
/** SYSTEM-LANDING-BACK: the train manager may stop the system's landings, and take its own stop back: the same value to the same end time. */
function stopOrPutBack(store: OpsValueStore, w: WriteIn, now: Date): boolean {
  if (String(w.value).trim() === '0') return true;
  const was = valueBeforeStop(store, w.key, now);
  return !!was && String(w.value).trim() === String(was.value) && (w.untilMs ? new Date(w.untilMs).toISOString() : null) === was.until;
}

async function writeDoor(op: 'set' | 'unset', w: WriteIn, deps: DoorDeps, appendPhase?: () => void): Promise<WriteOut> {
  const root = deps.root ?? repoRoot(); const stateRoot = deps.stateRoot ?? elanousStateRoot(); const now = deps.now ?? new Date();
  const { reg, error } = loadOpsRegistry(opsRegistryPath(root));
  if (!reg) return { ok: false, error: `ops-values registry: ${error}` };
  const by = w.by.trim().toUpperCase(); const why = (w.why ?? '').trim(); const ref = auditRefOf(why, w.ref);
  const sp = splitKey(w.key);
  const registered = ruleFor(reg, w.key);
  const file = appendPhase ? sp?.file : registered?.file;
  const check = file ? await wholeFileCheck(file) : () => {};
  let doc: unknown; let docError: string | null = null;
  if (file) { try { doc = yamlDoc(root, file); } catch (e) { docError = `graphs/policies/${file} unreadable: ${String(e).slice(0, 120)}`; } }
  const store = OpsValueStore.open(stateRoot)!;
  try {
    const out = store.atomic((): WriteOut => {
      const refuse = (e: string, v: unknown): WriteOut => { store.reject(w.key, v, by || '-', why || '-', `${op}: ${e}`, now.toISOString(), { ref }); return { ok: false, error: e }; };
      if (appendPhase && docError) return refuse(docError, w.value);
      const rule = appendPhase && sp ? phaseBudgetRule(reg, w.key, getPath(doc, sp.path)) : registered;
      if (isSecretOrPermissionKey(w.key) || (rule && isSecretOrPermissionKey(rule.pattern))) {
        return { ...refuse(`${w.key} is a secret or permission value and cannot be changed by an organ`, w.value), forbidden: true };
      }
      if (!appendPhase && reg.deferred[w.key] !== undefined) return refuse(`${w.key} is not ledger-adjustable yet (${reg.deferred[w.key]}) — its YAML stays canonical`, w.value);
      if (!rule || !sp) return refuse(`${w.key} is not a registered operating value (graphs/policies/ops-values.yaml keys) — a rule change is a PR`, w.value);
      // CROWN-OWNED: a value the CEO owns (money, or the switch that deletes fixed machines) moves on the CEO's words only. Going back to the
      // default of one that is not money, by unset or by value, is open to any writer.
      // A switch marked `on_needs_ceo` is the same for turning it on only.
      const money = requiresMoneyApproval(rule);
      const turnsOn = rule.onNeedsCeo === true && op === 'set' && String(w.value).trim().toLowerCase() !== 'false';
      const isOwnOrganKey = Boolean(rule.owner && by === rule.owner.toUpperCase());
      if (money || turnsOn || rule.owner === 'CROWN' && op === 'set' && String(w.value).trim() !== String(getPath(doc, sp.path))) {
        if (w.key !== rule.pattern) return refuse('Use the canonical key', w.value);
        // Money approval must occupy a whole signature line, not a quote embedded in commentary.
        const quote = (money
          ? /^[\t ]*CEO[\t ]*(?:«([^»\n]+)»|“([^”\n]+)”|"([^"\n]+)")[\t ]*\r?$/imu
          : /\bCEO\b[^«“"\n]*(?:«([^»\n]+)»|“([^”\n]+)”|"([^"\n]+)")/iu).exec(why);
        if (!['CROWN', 'DIRECTOR'].includes(by) || !quote?.slice(1).some(text => text?.trim()))
          return { ...refuse((money ? 'Money requires CROWN or DIRECTOR and a CEO quote on a separate signature line in --why (CEO «…»)' : w.key + ' requires CROWN or DIRECTOR and a CEO quote in --why (CEO «…»)'), w.value), forbidden: true };
      } else if (!reg.writers.includes(by) && !isOwnOrganKey
        && !(by === 'RECOVERY' && w.key === 'land-train.yaml#train.max_cars' && (op === 'unset' || w.value === 1))
        // READS-AFTER-LANDING · GREEN-KEEPS: it may only make these rules stricter.
        && !(by === 'TRAIN-MANAGER' && ['land-train.yaml#freshness.reads_after_landing', 'land-train.yaml#freshness.receipt_keep_h', 'land-train.yaml#freshness.big_green_lands'].includes(w.key) && op === 'set' && String(w.value).trim() === '0')
        && !(by === 'TRAIN-MANAGER' && w.key === 'land-train.yaml#urgent_first.on' && op === 'set' && String(w.value).trim() === '0')
        && !(by === 'TRAIN-MANAGER' && w.key === SHARE_OPS_KEY && op === 'set' && stopOrPutBack(store, w, now))) return refuse(`--by ${by || '(none)'} may not write operating values (writers: ${reg.writers.join(' · ')})`, w.value);
      if (!why) return refuse('--why is required (the CEO line or the reason)', w.value);
      if (money) {
        const rev = store.rev();
        const state = snapshotState(stateRoot, rev);
        if (state !== `matches rev ${rev}`) return refuse(`Money snapshot ${state}; run eln ops-value sync`, w.value);
      }
      if (docError) return refuse(docError, w.value);
      const rows = markKept(reg, store.current()), live = rows.filter(r => r.key !== w.key);
      const current = rows.find(r => r.key === w.key) ?? null;
      if (deps.expectedKeyRev !== undefined && (current?.rev ?? 0) !== deps.expectedKeyRev)
        return refuse(`${w.key} changed since observation`, w.value);
      if (by === 'RECOVERY' && current && current.by !== by && rowLive(current, now.getTime()))
        return refuse('Another operator owns this override', w.value);
      if (deps.expectedRev !== undefined && current?.rev !== deps.expectedRev) return refuse('operating value changed during write', w.value);
      const prevRow = current; const prev = prevRow?.value ?? null;
      let effective = current;
      while (effective && !rowLive(effective, now.getTime())) effective = effective.previous ?? null;
      const yamlNow = (rule && sp ? getPath(doc, sp.path) ?? null : null) as OpsValue | null;
      const stands = effective ? standing(effective, now.getTime()) : null;
      const before = boundedMoney(rule, stands ?? yamlNow) as OpsValue | null;
      if (op === 'unset') {
        if (prev === null) return refuse(`${w.key} has no ledger value (already the YAML default)`, null);
        const bad = transitionError(reg, rule.file, doc, live, now.getTime(), check);
        if (bad) return refuse(bad, null);
        const rev = store.unset(w.key, by, why, now.toISOString(), { before, after: boundedMoney(rule, yamlNow) as OpsValue | null, ref })!;
        if (w.key === SHARE_OPS_KEY) syncCheckPoolRow(store, reg, Number(yamlNow ?? 0), by, why, null, now, ref);
        return { ok: true, rev, prev };
      }
      if (w.untilMs !== undefined && w.untilMs !== null && (!Number.isFinite(w.untilMs) || !Number.isFinite(new Date(w.untilMs).getTime())))
        return refuse('--until is not a valid time', w.value);
      if (w.untilMs !== undefined && w.untilMs !== null && w.untilMs <= now.getTime()) return refuse('--until is in the past', w.value);
      let value: OpsValue;
      try { value = typeof w.value === 'string' ? parseValueText(rule, w.value) : w.value; } catch (e) { return refuse(e instanceof Error ? e.message : String(e), w.value); }
      if (w.key === 'guardian-spot-workers.yaml#failed_hold.host') {
        if (typeof value !== 'string' || !/^spot-[a-z0-9][a-z0-9-]{0,57}$/.test(value)) return refuse('hold requires a plain spot host name', value);
        if (!w.untilMs || w.untilMs - now.getTime() > 60 * 60_000) return refuse('hold requires an expiry within one hour', value);
      }
      const yamlDefault = getPath(doc, sp.path);
      if (w.expected !== undefined && w.expected !== (stands ?? yamlDefault))
        return refuse('operating value changed during request', value);
      const bad = checkValue(rule, w.key, value, yamlDefault);
      if (bad) return refuse(bad, value);
      if (w.key === 'rail-install.yaml#pass_by_commits') {
        const maxUntilMs = now.getTime() + 24 * 60 * 60 * 1000;
        if (!w.untilMs || !Number.isFinite(w.untilMs) || w.untilMs > maxUntilMs)
          return refuse('--until is required and must be within 24 hours', value);
        const entries = String(value).trim().split(/\s+/u).filter(Boolean);
        for (const entry of entries) {
          if (!/^[a-f\d]{12,40}(?::[a-f\d]{12,40})?$/iu.test(entry)) return refuse('expected bad or bad:repair commit IDs (12–40 hex)', value);
          for (const sha of entry.split(':')) {
            const r = spawnSync('git', ['-C', deps.commitRepo ?? root, 'cat-file', '-e', `${sha}^{commit}`], { timeout: 10_000, stdio: 'ignore' });
            if (r.status !== 0) return refuse(`commit ${sha} is not readable`, value);
          }
        }
      }
      const until = w.untilMs ? new Date(w.untilMs).toISOString() : null;
      if (w.ends && !until) return refuse('--ends requires --until', value);
      if (w.restorePrevious && !until) return refuse('restorePrevious requires an expiry', value);
      const previous = w.restorePrevious ? current : null;
      const candidate: OpsValueRow = { key: w.key, value, rev: 0, by, why, until, setAt: now.toISOString(), previous, ends: !!w.ends };
      const validation = appendPhase ? { ...reg, keys: [...reg.keys, rule] } : reg;
      const badT = transitionError(validation, rule.file, doc, [...live, candidate], now.getTime(), check);
      if (badT) return refuse(badT, value);
      if (appendPhase) {
        if (typeof value !== 'number') return refuse('invalid phase budget', value);
        let rev: number;
        try { rev = store.setPhaseBudget(w.key, value, by, why, until, now.toISOString()); }
        catch (e) {
          if (e instanceof WorldWriteRejected) return refuse(e.message, value);
          throw e;
        }
        // A failed JSONL append aborts the surrounding SQLite transaction.
        appendPhase();
        deps.beforeSetCommit?.(rev);
        return { ok: true, rev, prev, yamlDefault, value };
      }
      const rev = store.set(w.key, value, by, why, until, now.toISOString(), { before, after: value, ref, previous, ends: w.ends });
      if (w.key === SHARE_OPS_KEY && typeof value === 'number') syncCheckPoolRow(store, reg, value, by, why, until, now, ref);
      deps.beforeSetCommit?.(rev);
      return { ok: true, rev, prev, yamlDefault, value };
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
  const read = resolveOpsValues(stateRoot), resolved = reg ? { ...read, rows: markKept(reg, read.rows) } : read;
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
      let live = led;
      while (live && !rowLive(live, now.getTime())) live = live.previous ?? null;
      rows.push({ key, owner: rule.owner, yamlDefault: def, ledger: led, effective: live ? usedValue(rule, standing(live, now.getTime())) : boundedMoney(rule, def), source: led ? (live ? 'ledger' : 'expired') : 'yaml' });
    }
    for (const key of Object.keys(reg.deferred).sort()) {
      const sp = splitKey(key)!; const def = defOf(sp.file, sp.path);
      const led = resolved.rows.find(r => r.key === key && r.signature);
      const rule = led && phaseBudgetRule(reg, key, def);
      if (led && rule && !checkValue(rule, key, led.value, def)) {
        const live = rowLive(led, now.getTime());
        rows.push({ key, yamlDefault: def, ledger: led, effective: live ? led.value : def, source: live ? 'ledger' : 'expired' });
      } else rows.push({ key, yamlDefault: def, ledger: null, effective: def, source: 'deferred' });
    }
  }
  const readers: Record<string, Record<string, { rev: number; at: string }>> = {};
  try {
    for (const f of readdirSync(readersDir(stateRoot))) if (f.endsWith('.json')) { try { readers[f.slice(0, -5)] = JSON.parse(readFileSync(join(readersDir(stateRoot), f), 'utf8')); } catch { /* */ } }
  } catch { /* none yet */ }
  return { rows, resolved, snapshot: snapshotState(stateRoot, resolved.rev), readers, error };
}

export function readHistory(key: string | undefined, limit: number) {
  const store = OpsValueStore.open(elanousStateRoot(), { readonly: true });
  try { return store?.history(key, limit) ?? []; }
  finally { store?.close(); }
}
