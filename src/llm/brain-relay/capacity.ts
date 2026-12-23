// HQ-RELAY-SESSIONS-OPS-VALUE · one rolling window shared by the serving relay and GUARDIAN pulse.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { ruleFor, rowLive } from '../../kit/ops-values/index.js';
import { loadOpsRegistry, resolveOpsValues, setOpsValue, unsetOpsValue } from '../../kit/ops-values/live.js';
import { livePacing, llmMixPath } from '../../kit/resource-facts/llm-mix.js';
import type { RelayAdmission } from './admission.js';
import { liveRelayPolicy, loadRelayPolicy, type RelayPolicy } from './policy.js';

export const MINUTE_MS = 60_000;
type Minute = { at: number; backends: ReturnType<RelayAdmission['capacitySample']> };
const factPath = (root: string) => join(root, 'brain-relay', 'capacity.json');

function readMinutes(root: string): Minute[] {
  try {
    const rows = JSON.parse(readFileSync(factPath(root), 'utf8'));
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || e instanceof SyntaxError) return [];
    throw e;
  }
}

/** RELAY-FULL-BY-THE-RELAY: backends that turned work away in both of the last two minute samples. Bodies started by hand hold seats too, and
 *  no ledger but the relay's own sees them. Old samples, too few, or a file nobody can read say nothing: placement goes on as before. */
export function relayTurnsAway(root: string, at: number): Set<string> {
  let rows: Minute[];
  try { rows = readMinutes(root).slice(-2); } catch (e) { console.warn('Relay samples unreadable, seats counted from the ledger only', e); return new Set(); }
  try {
    if (rows.length < 2 || !rows.every(r => r.at <= at && at - r.at <= 4 * MINUTE_MS)) return new Set();
    return new Set(rows[0]!.backends.map(b => b.backend).filter(id => rows.every(r => (r.backends.find(b => b.backend === id)?.refusedSaturated ?? 0) > 0)));
  } catch { return new Set(); }   // a row of another shape is no answer either
}

export function recordRelayMinute(admission: RelayAdmission, policy: RelayPolicy, root = elanousStateRoot(), at = Date.now()) {
  const row = { at, backends: admission.capacitySample() };
  admission.resetSample();
  if (!policy.capacity) return;
  const file = factPath(root);
  const rows = readMinutes(root).filter(r => r.at < at);
  rows.push(row);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rows.slice(-policy.capacity.windowMin)));
  renameSync(tmp, file);
  return row;
}

// Unknown usage may have neutral routing weight. Only a measured payer can authorise more sessions.
function measuredFactor(payer: string, at: number) {
  const pace = livePacing(at);
  return pace?.rows.some(r => r.provider === payer && (r.state === 'even' || r.state === 'cold'))
    ? pace.factors[payer] : null;
}

export async function relayCapacityTick(stateRoot = elanousStateRoot(), now = new Date(), factor = measuredFactor) {
  const rows = readMinutes(stateRoot);
  const at = now.getTime();
  if (!rows.length) return { hold: 'no relay facts' };
  const ledger = resolveOpsValues(stateRoot);
  const { policy, errors } = liveRelayPolicy(stateRoot, now);
  const defaults = loadRelayPolicy(llmMixPath());
  const c = policy.capacity;
  const { reg } = loadOpsRegistry();
  if (!policy.enabled || !c || errors.length || defaults.errors.length || !reg || ledger.unreadable)
    return { hold: 'relay off or policy unavailable' };
  const last = rows.at(-1)!.at;
  if (rows.length !== c.windowMin || !(last <= at && last > at - MINUTE_MS)
    || !rows.every((r, i) => Math.floor(r.at / MINUTE_MS) === Math.floor(last / MINUTE_MS) - rows.length + i + 1))
    return { hold: 'incomplete or stale relay window' };

  const actions = [];
  for (const b of Object.values(policy.backends)) {
    const key = `llm/mix.yaml#hq_relay.backends.${b.id}.max_sessions`;
    const ceiling = ruleFor(reg, key)?.max;
    const base = defaults.policy.backends[b.id]?.maxSessions;
    const prior = ledger.rows.find(r => r.key === key);
    if (b.autoscale === false || !b.enabled || ceiling === undefined || base === undefined || b.maxSessions < base) continue;
    // Respect temporary operator settings and never spend a window twice.
    if (prior && rowLive(prior, at) && (prior.until || Date.parse(prior.setAt) >= rows[0]!.at)) continue;
    const samples = rows.map(r => r.backends.find(s => s.backend === b.id && s.payer === b.payer && s.max === b.maxSessions))
      .filter(s => s !== undefined);
    if (samples.length !== rows.length) continue;
    const full = samples.every(s => s.refusedSaturated > 0 && s.coolingDownSec === 0 && (s.paceFactor ?? 0) >= c.minFactor);
    const idle = samples.every(s => s.refusedSaturated === 0 && s.inUse === 0 && s.active === false);
    const deps = { stateRoot, now, expectedKeyRev: prior?.rev ?? 0 };
    if (full && b.maxSessions < ceiling && (factor(b.payer, at) ?? 0) >= c.minFactor) {
      const value = Math.min(ceiling, b.maxSessions + c.step);
      const why = `Relay refused ${samples.reduce((n, s) => n + s.refusedSaturated, 0)} admissions over ${c.windowMin} min with ${b.payer} headroom`;
      actions.push({ key, ...await setOpsValue({ key, value, by: 'GUARDIAN', why }, deps) });
    } else if (idle && b.maxSessions > base) {
      const value = Math.max(base, b.maxSessions - c.step);
      const why = `Relay idle for ${c.windowMin} min`;
      actions.push({ key, ...await (value === base ? unsetOpsValue(key, 'GUARDIAN', why, deps)
        : setOpsValue({ key, value, by: 'GUARDIAN', why }, deps)) });
    }
  }
  return { last, actions };
}
