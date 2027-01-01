// WATCH-DISPATCHES-HEAL-AND-VERIFIES: called under catchTick's lock, never an executor.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadIncidentPolicy, raise, readIncidents, resolve } from '../incident/index.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { appendOnce } from '../../msg/append-once.js';
import type { ActRunner } from '../landing-audit/live.js';
import { isSurgery, operate, repairCell, type Cut, type SurgeryPorts } from './surgery.js';
export type Finding = { line: string; ref: string; evidence: string; /** the loop that writes the file named by `ref` */ writer?: string };
type Recipe = { owner: string; actions: string[] };
type Episode = Finding & { key: string; owner: string; recipe?: Recipe; opened: number; deadline: number;
  rung: number; status: 'open' | 'closed' | 'escalated' | 'approval' | 'unhealable' /* the last two: files written before 12-23 */; dispatched?: boolean; incidentPending?: boolean; wakeEvidence?: string; receipt?: { rc: number | null; out: string } };

function hasInventoryProgress(prevEvidence: string | undefined, nextEvidence: string): boolean {
  if (!prevEvidence || prevEvidence === nextEvidence) return false;
  try {
    const prev = JSON.parse(prevEvidence) as Record<string, unknown>;
    const next = JSON.parse(nextEvidence) as Record<string, unknown>;
    const keys = ['open_prs', 'idle_2h_prs', 'new_untriaged_prs'] as const;
    if (keys.some(k => typeof prev[k] === 'number' && typeof next[k] === 'number')) {
      return keys.some(k => typeof prev[k] === 'number' && typeof next[k] === 'number' && (next[k] as number) < (prev[k] as number));
    }
    return prevEvidence !== nextEvidence;
  } catch {
    return false;
  }
}
type State = { episodes: Record<string, Episode>; events: { at: number; kind: string }[]; cuts?: Cut[] };
const home = (root: string) => join(root, 'loop-agents/fed-auditor/catch');
export function watchHealPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'watch-heal.yaml'), 'utf8'));
  for (const key of ['wait_min', 'heal_stale_min', 'window_min', 'failed_rungs', 'again_min', 'cause_window_h', 'urgent_after', 'repair_due_h', 'hq_load_max', 'wake_load_max', 'wakes_at_once']) {
    if (!Number.isFinite(p[key])) throw Error('WATCH policy missing ' + key);
    p[key] = Math.max(1, Math.min(key === 'failed_rungs' ? 2 : 1440, p[key]));
  }
  return p as { wait_min: number; failed_rungs: number; heal_stale_min: number; window_min: number; again_min: number; cause_window_h: number; urgent_after: number; repair_due_h: number; hq_load_max: number; wake_load_max: number; wakes_at_once: number;
    sender: string; lead: string; fallback_owner: string; heal_tick: string; recipes: Record<string, Recipe> };
}
export function watchHealKpi(root: string, now: number): Record<string, number> | null {
  const s = readJson<State>(join(home(root), 'heal.json'));
  if (!s) return null;
  const window = watchHealPolicy().window_min * 60000;
  return { ...Object.fromEntries(['found', 'healed', 'verified', 'escalated', 'unhealable'].map(kind =>
    [kind, s.events.filter(e => e.kind === kind && e.at > now - window && e.at <= now).length * 3600000 / window])),
    // A stop that was only pushed aside comes back: every step WATCH took has a repair cell, so this number is 0.
    surgery: (s.cuts ?? []).length, surgery_without_repair: (s.cuts ?? []).filter(c => !c.cell).length };
}
export function watchHeal(root: string, now: number, findings: Map<string, Finding>,
  measure: (finding: Finding) => boolean | null, door: ActRunner, timeout: number, surgery?: SurgeryPorts) {
  const p = watchHealPolicy(), file = join(home(root), 'heal.json');
  const state = readJson<State>(file) ?? (existsSync(file) ? null : { episodes: {}, events: [] });
  if (!state) throw Error('Unreadable WATCH healing state');
  const { policy } = loadIncidentPolicy();
  if (!policy) throw Error('Incident policy unavailable');
  const io = { stateRoot: root, policy }, date = new Date(now);
  const cuts = state.cuts = (state.cuts ?? []).filter(c => !c.cell || c.at > now - p.cause_window_h * 3600000); // a debt has no age
  // The second time a cause has to be freed, its repair goes to the front of the queue.
  const cellFor = (e: Episode, step: string, at = now) => {
    const before = cuts.filter(c => c.cause === e.line && c.at < at), urgent = new Set(before.map(c => c.at)).size + 1 >= p.urgent_after;
    return surgery!.repair(repairCell(e.line, e.owner, e.writer ? `${e.writer} did not write ${e.ref}: ${e.evidence}` : e.evidence, [...before.map(c => c.said), step], now, p.repair_due_h, urgent), urgent);
  };
  const save = () => writeJsonAtomic(file, state);
  // WATCH-SURVIVES-A-CLOSED-INCIDENT: somebody else may have closed it (12-23 10:54: one such case ended every watch from then on).
  // Closed or gone = done. Still open = the ledger was busy: this case waits for the next tick, the others go on.
  const shut = (e: Episode, why: string) => !!resolve(io, e.key, { by: p.sender, why }, date) || !readIncidents(io).some(i => i.key === e.key && i.state !== 'resolved');
  const event = (kind: string) => state.events.push({ at: now, kind });
  const mail = (e: Episode, to: string, tag: string, body: string) => {
    mkdirSync(join(root, 'msg'), { recursive: true });
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try { appendOnce(store, 'watch:' + createHash('sha256').update(`${e.key}:${e.opened}:${tag}`).digest('hex'), () => ({ from: p.sender, to, kind: 'request',
      intent: 'request', priority: tag === 'P0' ? 1 : 0, refs: ['incident:' + e.key], body, deadlineAt: new Date(e.deadline).toISOString() })); }
    finally { store.close(); }
  };
  const rx = (e: Episode, status: string) => {
    const hp = parse(readFileSync(join(policiesDir(), 'homeostasis.yaml'), 'utf8'));
    appendJsonl(hp.prescriptions.file.replace('{state}', root), { at: date.toISOString(), finding: `${e.key}@${e.opened}/${e.rung}`,
      state: status, agent: /^loop-agents\/([^/]+)\/last-tick.json$/.exec(e.ref)?.[1],
      action: e.recipe?.actions[e.rung], restorer: e.owner, why: e.evidence,
      openedAt: new Date(e.opened).toISOString(), deadline: new Date(e.deadline).toISOString() });
  };
  const escalate = (e: Episode, why: string) => {
    mail(e, p.lead, 'P0', `P0 ${e.key}: ${why}. Evidence: ${e.evidence}`);
    e.status = 'escalated'; event('escalated'); save();
  };
  // Check the repairer first; absence is a failure on the first WATCH tick, not a grace period.
  const heal = readJson<{ at: string }>(join(root, p.heal_tick));
  const at = Date.parse(heal?.at ?? '');
  const dead = !Number.isFinite(at) || at > now || now - at > p.heal_stale_min * 60000;
  if (surgery) for (const c of cuts) if (!c.cell) { // the board could not be written then: the debt is paid first
    const e = Object.values(state.episodes).find(x => x.line === c.cause);
    if (e) try { c.cell = cellFor(e, c.said, c.at); save(); } catch { /* stays in surgery_without_repair */ }
  }
  const hits = new Map(findings);
  if (dead) hits.set('Heal organ not ticking:' + p.heal_tick,
    { line: 'Heal organ not ticking', ref: p.heal_tick, evidence: `last tick=${heal?.at ?? 'missing'}` });
  // An open case keeps the owner and steps it was opened with. When the policy names others now, the old case closes and a new one opens
  // under the current recipe: 12-22, a landing-rate case would have gone on to RUN-DOCTOR and the failure inbox after the route had moved.
  const waits = new Set<Episode>(); // the ledger was busy: its old recipe is not run either
  let ledgerUnavailable = false;
  for (const [key, e] of Object.entries(state.episodes)) {
    const recipe = p.recipes[e.line];
    if (e.status !== 'open' || !recipe || (recipe.owner === e.owner && JSON.stringify(recipe.actions) === JSON.stringify(e.recipe?.actions))) continue;
    if (ledgerUnavailable || !shut(e, `WATCH recipe changed: ${e.owner} → ${recipe.owner}`)) { ledgerUnavailable = true; waits.add(e); continue; }
    e.status = 'closed'; event('rerouted'); save();
    if (!hits.has(key)) hits.set(key, { line: e.line, ref: e.ref, evidence: e.evidence, writer: e.writer });
  }
  for (const [key, f] of hits) {
    let e = state.episodes[key];
    if (e && e.status !== 'closed') { e.evidence = f.evidence; e.writer = f.writer; }
    else {
      const recipe = p.recipes[f.line];
      e = { ...f, key: 'watch:' + key, owner: recipe?.owner ?? p.fallback_owner, recipe,
        opened: now, deadline: now + p.wait_min * 60000, rung: 0, status: 'open', incidentPending: true };
      state.episodes[key] = e; event('found'); save();
    }
  }
  // A missed input in a later tick must not erase the debt to record an incident.
  for (const [key, e] of Object.entries(state.episodes)) {
    if (!e.incidentPending || e.status === 'closed' || waits.has(e)) continue;
    if (!ledgerUnavailable) {
      const r = raise(io, { key: e.key, owner: e.owner, by: p.sender, detail: e.evidence,
        clockMin: p.wait_min, evidence: { verifier: 'WATCH', signal: key, recipe: e.recipe?.actions ?? [], deadline: e.deadline } }, date);
      if (r.incident) delete e.incidentPending;
      else { event('unrecorded'); if (r.error === 'ledger busy') ledgerUnavailable = true; }
    } else event('unrecorded');
    save();
  }
  const entries = Object.values(state.episodes).sort((a, b) => Number(b.line === 'Heal organ not ticking') - Number(a.line === 'Heal organ not ticking'));
  for (const e of entries) {
    if (e.status === 'closed' || waits.has(e)) continue;
    const healthy = e.line === 'Heal organ not ticking' ? !dead : measure(e);
    if (now >= e.deadline && healthy === true) {
      if (ledgerUnavailable || !shut(e, 'WATCH remeasured the same signal healthy: ' + e.ref)) { ledgerUnavailable = true; continue; }
      if (e.dispatched && ['restart-tick', 'hand-duty-to-deputy'].includes(e.recipe?.actions[e.rung] ?? '')) rx(e, 'verified');
      if (e.dispatched) event('healed');
      e.status = 'closed'; event('verified'); save(); continue;
    }
    // Nothing ends as «told somebody»: while the signal stands, the ladder starts again. The mail to the lead is not sent twice.
    if (e.status !== 'open' && e.line !== 'Heal organ not ticking' && now >= Math.max(e.deadline, e.opened) + p.again_min * 60000) {
      const nextRecipe = p.recipes[e.line] ?? e.recipe;
      const firstAction = nextRecipe?.actions[0];
      const firstStep = firstAction === 'wake-writer' ? (e.writer ? `wake:${e.writer}` : 'owner-repair') : firstAction;
      const priorWakes = firstStep?.startsWith('wake:')
        ? cuts.filter(c => c.cause === e.line && c.step === firstStep && c.ok).length
        : 0;
      const wakeHeld = e.line === 'PR inventory below target' && firstStep?.startsWith('wake:') && priorWakes >= p.urgent_after && !hasInventoryProgress(e.wakeEvidence, e.evidence);
      if (!wakeHeld) {
        Object.assign(e, { status: 'open', rung: 0, dispatched: false, recipe: nextRecipe, owner: p.recipes[e.line]?.owner ?? e.owner });
      }
    }
    if (e.status !== 'open') continue;
    if (e.line === 'Heal organ not ticking') { escalate(e, 'Repair organ unavailable'); continue; }
    if (surgery) e.recipe ??= { owner: e.owner, actions: ['owner-repair'] };
    if (!e.recipe) {
      mail(e, p.lead, 'recipe', `Supply a heal recipe for ${e.key}. ${e.evidence}`);
      e.status = 'unhealable'; event('unhealable'); save(); continue;
    }
    if (e.dispatched) {
      if (now < e.deadline) continue;
      if (['restart-tick', 'hand-duty-to-deputy'].includes(e.recipe.actions[e.rung]!)) rx(e, 'escalated');
      e.rung++; e.dispatched = false;
      if (e.rung >= p.failed_rungs || !e.recipe.actions[e.rung]) { escalate(e, 'Healing rungs exhausted; signal not verified'); continue; }
    }
    const named = e.recipe.actions[e.rung], action = named !== 'wake-writer' ? named : e.writer ? `wake:${e.writer}` : 'owner-repair';
    // Persist the attempt before ordering: a crash cannot replay a refused or ambiguous action forever.
    e.dispatched = true; e.deadline = now + p.wait_min * 60000; save();
    if (isSurgery(action)) {
      if (!surgery) { e.deadline = now; continue; }
      // One line can stand for several lanes in one tick: that is one step and one repair.
      const same = cuts.find(c => c.at === now && c.cause === e.line && c.step === action);
      // The debt is on disk before the step: a tick that dies in between still owes the repair.
      const cut: Cut = same ?? { at: now, cause: e.line, step: action, cell: null, ok: false, said: `started ${action}` };
      if (!same) { cuts.push(cut); save(); }
      const did = same ? { ok: same.ok, said: same.said } : operate(surgery, action, e.line, e.evidence, now);
      if (!same) {
        Object.assign(cut, did);
        if (did.ok) try { cut.cell = cellFor(e, did.said); } catch (err) {
          const id = repairCell(e.line, e.owner, e.evidence, [], now, p.repair_due_h, false).id;
          mail(e, e.owner, 'repair-refused', `Could not open repair ${id} for ${e.key}.`);
          did.said += ` · no repair cell: ${String(err).slice(0, 160)}`;
        }
        else cuts.splice(cuts.indexOf(cut), 1); // refused: nothing was moved, nothing is owed
      }
      const cell = cut.cell;
      if (!did.ok) e.deadline = now; // it did nothing: the next tick takes the next step
      else if (action.startsWith('wake:')) e.wakeEvidence = e.evidence;
      e.receipt = { rc: did.ok ? 0 : 1, out: did.said + (cell ? ` · repair ${cell}` : '') };
    }
    else if (action === 'recovery') e.receipt = door(['fail', 'submit', e.line, '--kind', e.ref === 'fleet-capacity' ? 'host' : 'loop', '--ref', e.ref, '--by', p.sender, '--evidence', e.evidence], timeout);
    else if (action === 'owner-repair') mail(e, e.owner, 'rung:' + e.rung,
      e.rung > 0 ? `Change repair strategy for ${e.key}; RECOVERY did not restore the signal. ${e.evidence}`
        : `Restore ${e.key}; signal below target. ${e.evidence}`);
    else if (['restart-tick', 'hand-duty-to-deputy'].includes(action!)) rx(e, 'open');
    else escalate(e, 'Unsupported recipe ' + action);
  }
  state.events = state.events.filter(e => e.at > now - p.window_min * 60000);
  save();
  return watchHealKpi(root, now);
}
/** A value write the ledger refused after the tick: the step is written as failed and the next tick takes the next one. The repair stays open. */
export function settleCuts(root: string, now: number, refused: readonly { key: string; said: string }[]) {
  const file = join(home(root), 'heal.json'), state = refused.length ? readJson<State>(file) : null;
  if (!state) return;
  for (const { key, said } of refused) {
    const step = `value:${key}:`, out = `${key} was refused: ${said}`.slice(0, 280);
    for (const c of state.cuts ?? []) if (c.at === now && c.step.startsWith(step)) Object.assign(c, { ok: false, said: out });
    for (const e of Object.values(state.episodes)) if (e.status === 'open' && e.dispatched && e.recipe?.actions[e.rung]?.startsWith(step))
      Object.assign(e, { deadline: now, receipt: { rc: 1, out } });
  }
  writeJsonAtomic(file, state);
}
