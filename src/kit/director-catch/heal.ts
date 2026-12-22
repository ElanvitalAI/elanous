// WATCH-DISPATCHES-HEAL-AND-VERIFIES: called under catchTick's lock, never an executor.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { loadIncidentPolicy, raise, resolve } from '../incident/index.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { appendOnce } from '../../msg/append-once.js';
import type { ActRunner } from '../landing-audit/live.js';
export type Finding = { line: string; ref: string; evidence: string };
type Recipe = { owner: string; actions: string[]; approval?: boolean };
type Episode = Finding & { key: string; owner: string; recipe?: Recipe; opened: number; deadline: number;
  rung: number; status: 'open' | 'closed' | 'escalated' | 'approval' | 'unhealable'; dispatched?: boolean; receipt?: { rc: number | null; out: string } };
type State = { episodes: Record<string, Episode>; events: { at: number; kind: string }[] };
const home = (root: string) => join(root, 'loop-agents/fed-auditor/catch');
export function watchHealPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'watch-heal.yaml'), 'utf8'));
  for (const key of ['wait_min', 'heal_stale_min', 'window_min', 'failed_rungs']) {
    if (!Number.isFinite(p[key])) throw Error('WATCH policy missing ' + key);
    p[key] = Math.max(1, Math.min(key === 'failed_rungs' ? 2 : 1440, p[key]));
  }
  return p as { wait_min: number; failed_rungs: number; heal_stale_min: number; window_min: number;
    sender: string; lead: string; fallback_owner: string; heal_tick: string; recipes: Record<string, Recipe> };
}
export function watchHealKpi(root: string, now: number) {
  const s = readJson<State>(join(home(root), 'heal.json'));
  if (!s) return null;
  const window = watchHealPolicy().window_min * 60000;
  return Object.fromEntries(['found', 'healed', 'verified', 'escalated', 'unhealable'].map(kind =>
    [kind, s.events.filter(e => e.kind === kind && e.at > now - window && e.at <= now).length * 3600000 / window]));
}
export function watchHeal(root: string, now: number, findings: Map<string, Finding>,
  measure: (finding: Finding) => boolean | null, door: ActRunner, timeout: number) {
  const p = watchHealPolicy(), file = join(home(root), 'heal.json');
  const state = readJson<State>(file) ?? (existsSync(file) ? null : { episodes: {}, events: [] });
  if (!state) throw Error('Unreadable WATCH healing state');
  const { policy } = loadIncidentPolicy();
  if (!policy) throw Error('Incident policy unavailable');
  const io = { stateRoot: root, policy }, date = new Date(now);
  const save = () => writeJsonAtomic(file, state);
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
  const hits = new Map(findings);
  if (dead) hits.set('Heal organ not ticking:' + p.heal_tick,
    { line: 'Heal organ not ticking', ref: p.heal_tick, evidence: `last tick=${heal?.at ?? 'missing'}` });
  // An open case keeps the owner and steps it was opened with. When the policy names others now, the old case closes and a new one opens
  // under the current recipe: 12-22, a landing-rate case would have gone on to RUN-DOCTOR and the failure inbox after the route had moved.
  for (const [key, e] of Object.entries(state.episodes)) {
    const recipe = p.recipes[e.line];
    if (e.status !== 'open' || !recipe || (recipe.owner === e.owner && JSON.stringify(recipe.actions) === JSON.stringify(e.recipe?.actions))) continue;
    if (!resolve(io, e.key, { by: p.sender, why: `WATCH recipe changed: ${e.owner} → ${recipe.owner}` }, date)) throw Error('Incident closure refused');
    e.status = 'closed'; event('rerouted'); save();
    if (!hits.has(key)) hits.set(key, { line: e.line, ref: e.ref, evidence: e.evidence });
  }
  for (const [key, f] of hits) {
    let e = state.episodes[key];
    if (e && e.status !== 'closed') { e.evidence = f.evidence; continue; }
    const recipe = p.recipes[f.line];
    e = { ...f, key: 'watch:' + key, owner: recipe?.owner ?? p.fallback_owner, recipe,
      opened: now, deadline: now + p.wait_min * 60000, rung: 0, status: 'open' };
    const r = raise(io, { key: e.key, owner: e.owner, by: p.sender, detail: f.evidence,
      clockMin: p.wait_min, evidence: { verifier: 'WATCH', signal: key, recipe: recipe?.actions ?? [], deadline: e.deadline } }, date);
    if (!r.incident) throw Error('WATCH incident refused: ' + r.error);
    state.episodes[key] = e; event('found'); save();
  }
  const entries = Object.values(state.episodes).sort((a, b) => Number(b.line === 'Heal organ not ticking') - Number(a.line === 'Heal organ not ticking'));
  for (const e of entries) {
    if (e.status === 'closed') continue;
    const healthy = e.line === 'Heal organ not ticking' ? !dead : measure(e);
    if (now >= e.deadline && healthy === true) {
      if (!resolve(io, e.key, { by: p.sender, why: 'WATCH remeasured the same signal healthy: ' + e.ref }, date)) throw Error('Incident closure refused');
      if (e.dispatched && ['restart-tick', 'hand-duty-to-deputy'].includes(e.recipe?.actions[e.rung] ?? '')) rx(e, 'verified');
      if (e.dispatched) event('healed');
      e.status = 'closed'; event('verified'); save(); continue;
    }
    if (e.status !== 'open') continue;
    if (e.line === 'Heal organ not ticking') { escalate(e, 'Repair organ unavailable'); continue; }
    if (!e.recipe || (e.line === 'Organ tick stale' && !/^loop-agents\/[^/]+\/last-tick.json$/.test(e.ref))) {
      mail(e, p.lead, 'recipe', `Supply a heal recipe for ${e.key}. ${e.evidence}`);
      e.status = 'unhealable'; event('unhealable'); save(); continue;
    }
    if (e.recipe.approval) {
      mail(e, e.owner, 'approval', `Approval required before ${e.recipe.actions.join(', ')}: ${e.key}. ${e.evidence}`);
      e.status = 'approval'; save(); continue;
    }
    if (e.dispatched) {
      if (now < e.deadline) continue;
      if (['restart-tick', 'hand-duty-to-deputy'].includes(e.recipe.actions[e.rung]!)) rx(e, 'escalated');
      e.rung++; e.dispatched = false;
      if (e.rung >= p.failed_rungs || !e.recipe.actions[e.rung]) { escalate(e, 'Healing rungs exhausted; signal not verified'); continue; }
    }
    const action = e.recipe.actions[e.rung];
    // Persist the attempt before ordering: a crash cannot replay a refused or ambiguous action forever.
    e.dispatched = true; e.deadline = now + p.wait_min * 60000; save();
    if (action === 'recovery') e.receipt = door(['fail', 'submit', e.line, '--kind', e.ref === 'fleet-capacity' ? 'host' : 'loop', '--ref', e.ref, '--by', p.sender, '--evidence', e.evidence], timeout);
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
