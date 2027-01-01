// BD-LADDER-EXHAUSTED-ESCALATES — the scene.
// U1: ready_to_claim_per_hour bound with claim_requests_unanswered 12, past rung 4. One request reaches the
// supply door owner (BRD); the next tick adds no mail; recovery closes the open item.
// E1: causes with no primary_kpi owner name the gap; a backed-up TRAIN-MANAGER mailbox is named in the escalation,
// and an owner action row closes the item. The doctor sends as TC since its address became a TC alias.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cycle, doctorHome, verify, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Candidate, type Draft, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { livePorts, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { msgStoreOf } from '../../../kit/coord-homeostasis/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { loadOrganViewPolicy, collectOrganView } from '../../../loop-agent/v3/organ-view.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const config = loadDoctor();
const at = Date.parse('2026-12-15T03:04:00Z'); // 12:04 KST — the ready_to_claim case exhausted at rung 4

function facts(when: number, metrics: Record<string, number>): Facts {
  return { at: when, throughputAt: null, overloadedHosts: [], metrics,
    risk: { at: new Date(when).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } };
}

function seed(root: string, metric: string, cause: string): { episode: Episode; candidate: Candidate; draft: Draft } {
  const check = config.policy.checks[metric]!;
  const episode: Episode = {
    id: `${cause}@2026-12-15T00:00:00.000Z:rung-4`, stage: check.stage, owner: 'COS', action: check.action,
    cause_key: cause, metric, bound: check.target ? config.targets[check.target] : check.max ?? 0, below: Boolean(check.target), score: 0,
    due_at: new Date(at - MINUTE).toISOString(), verify: `${metric} recovered`,
    opened: at - config.policy.escalation!.escalate_after_min * MINUTE, failures: 2, checked: at - MINUTE,
    rung: 4, state: 'failed', hosts: [],
  };
  const candidate: Candidate = { stage: check.stage, owner: 'COS', action: check.action, cause_key: cause, metric,
    bound: episode.bound, below: episode.below, score: 0 };
  mkdirSync(doctorHome(root), { recursive: true });
  writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
  return { episode, candidate, draft: { ...candidate, owner: 'COS', due_at: episode.due_at, verify: episode.verify } };
}

function mail(root: string): { dest: string; refs: string; intent: string; deadline: string | null; done: string | null; body: string }[] {
  const store = openMsgStore(msgStoreOf(root));
  try {
    return store.db.query("SELECT recipient AS dest, refs_json AS refs, intent, deadline_at AS deadline, done_when AS done, body FROM msg_messages WHERE sender = 'TC' ORDER BY id").all() as { dest: string; refs: string; intent: string; deadline: string | null; done: string | null; body: string }[];
  } finally { store.close(); }
}

function phaseLine(root: string): string | null {
  const decl = loadOrganViewPolicy().find(view => view.id === 'op');
  if (!decl) return null;
  const snap = collectOrganView({ repo: join(import.meta.dir, '../../../..'), stateRoot: root, now: new Date(at + MINUTE), decl, git: () => null });
  return snap.blocker;
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(diff) });

async function readyCase(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const { episode, candidate, draft } = seed(root, 'ready_to_claim_per_hour', 'ready_to_claim_per_hour');
  const owner = config.policy.kpi_owners?.ready_to_claim_per_hour;
  if (owner) return fail('ready_to_claim_per_hour unexpectedly has a primary_kpi owner', owner);
  const reading = { ready_to_claim_per_hour: 9, claim_requests_unanswered: 12, lands_per_hour: 9 };
  const first = cycle(root, facts(at, reading), candidate, draft, config.policy, livePorts(root, at));
  const sent = mail(root);
  const again = cycle(root, facts(at + MINUTE, reading), candidate, draft, config.policy, livePorts(root, at + MINUTE));
  const resent = mail(root);
  const line = phaseLine(root);
  verify(root, facts(at + 2 * MINUTE, { ...reading, ready_to_claim_per_hour: config.targets.landsPerHour }), config.policy, livePorts(root, at + 2 * MINUTE));
  const state = JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes: { state: string }[] };
  const closed = cycle(root, facts(at + 3 * MINUTE, { ...reading, ready_to_claim_per_hour: config.targets.landsPerHour }), candidate, draft, config.policy, livePorts(root, at + 3 * MINUTE));
  const actual = {
    outcome: first.outcome, to: sent.map(row => row.dest).sort(), intents: [...new Set(sent.map(row => row.intent))],
    gap: sent[0]?.body.includes('ready_to_claim_per_hour has no primary_kpi owner') ?? false,
    deadline: sent.every(row => row.deadline === new Date(at + config.policy.due_min * MINUTE).toISOString()),
    done: sent.every(row => row.done === episode.verify), next: again.outcome, mailAfter: resent.length,
    age: again.open?.find(row => row.cause === 'ready_to_claim_per_hour')?.age_min ?? null,
    phase: line, closed: state.episodes[0]?.state ?? null, openAfter: closed.open ?? [],
  };
  ctx.recorder.event('ladder-exhausted-ready', actual);
  const age = config.policy.escalation!.escalate_after_min + 1;
  const expected = { outcome: 'ladder-exhausted', to: ['BRD'], intents: ['request'], gap: true, deadline: true, done: true,
    next: 'ladder-exhausted', mailAfter: 1, age, phase: true, closed: 'verified', openAfter: [] };
  const phaseOk = typeof line === 'string' && line.includes(`사다리 소진 ${age}분`);
  return JSON.stringify({ ...actual, phase: phaseOk }) === JSON.stringify({ ...expected, phase: true })
    ? { ok: true } : fail('the exhausted ready_to_claim case did not escalate once and close', { ...actual, phaseOk, line });
}

async function gapCase(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const { candidate, draft } = seed(root, 'lands_per_hour', 'lands_per_hour');
  const owner = config.policy.kpi_owners?.lands_per_hour;
  if (owner?.address !== 'TRAIN-MANAGER') return fail('lands_per_hour has no TRAIN-MANAGER primary_kpi owner', owner ?? null);
  const tick = join(root, 'loop-agents', config.policy.receivers!['TRAIN-MANAGER']!.tick);
  mkdirSync(dirname(tick), { recursive: true });
  writeFileSync(tick, '{}');
  utimesSync(tick, new Date(at), new Date(at));
  const store = openMsgStore(msgStoreOf(root));
  try {
    store.append({ from: 'DSP', to: owner.address, body: 'unacked ask', intent: 'request', needsAck: true });
    store.db.query('UPDATE msg_messages SET created_at = ? WHERE recipient = ?').run(new Date(at - (owner.sla_min + 25) * MINUTE).toISOString(), owner.address);
  } finally { store.close(); }
  const first = cycle(root, facts(at, { lands_per_hour: 9 }), candidate, draft, config.policy, livePorts(root, at));
  const sent = mail(root);
  const ownerMail = sent.find(row => row.dest === 'TRAIN-MANAGER');
  mkdirSync(dirname(join(root, config.policy.escalation!.action_ledger)), { recursive: true });
  writeFileSync(join(root, config.policy.escalation!.action_ledger), JSON.stringify({ at: new Date(at).toISOString(), cause: 'lands_per_hour', action: 'repaired the landing queue' }) + '\n');
  verify(root, facts(at + 2 * MINUTE, { lands_per_hour: 9 }), config.policy, livePorts(root, at + 2 * MINUTE));
  const state = JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes: { state: string }[] };
  const actual = { outcome: first.outcome, to: sent.map(row => row.dest).sort(), sla: ownerMail?.body.includes('SLA (15 min)') ?? false,
    backed: ownerMail?.body.includes('backed up') ?? false, closed: state.episodes[0]?.state ?? null, mailAfter: mail(root).length };
  ctx.recorder.event('ladder-exhausted-gap', actual);
  const expected = { outcome: 'ladder-exhausted', to: ['TRAIN-MANAGER'], sla: true, backed: true, closed: 'verified', mailAfter: 1 };
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : fail('the backed-up owner was not named, or the action row did not close the case', actual);
}

async function noOwner(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const { candidate, draft } = seed(root, 'review_held_prs', 'review-hold');
  // Isolate the missing KPI mapping from a stalled order receiver.
  const tick = join(root, 'loop-agents', config.policy.receivers!['REVIEW-LOOP']!.tick);
  mkdirSync(dirname(tick), { recursive: true });
  writeFileSync(tick, '{}');
  utimesSync(tick, new Date(at), new Date(at));
  const first = cycle(root, facts(at, { review_held_prs: 27 }), candidate, draft, config.policy, livePorts(root, at));
  const sent = mail(root);
  cycle(root, facts(at + MINUTE, { review_held_prs: 27 }), candidate, draft, config.policy, livePorts(root, at + MINUTE));
  const actual = { outcome: first.outcome, to: sent.map(row => row.dest), gap: sent[0]?.body.includes('no primary_kpi owner') ?? false,
    order: JSON.parse(sent[0]?.refs ?? '[]').includes('act:reviewer-swap'), intent: sent[0]?.intent ?? null, after: mail(root).length };
  ctx.recorder.event('ladder-exhausted-no-owner', actual);
  const expected = { outcome: 'ladder-exhausted', to: ['REVIEW-LOOP'], gap: true, order: true, intent: 'request', after: 1 };
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : fail('a cause without a primary_kpi owner did not escalate to REVIEW-LOOP alone once', actual);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-BD-LADDER-EXHAUSTED-ESCALATES-PROOF', title: 'An exhausted ready_to_claim ladder requests BRD once, then closes on recovery', run: readyCase },
  { id: 'GOAL-BD-LADDER-EXHAUSTED-ESCALATES-PROOF-EDGE', title: 'A backed-up KPI owner is named in the escalation and an action row closes the case', run: gapCase },
  { id: 'GOAL-BD-LADDER-EXHAUSTED-ESCALATES-PROOF-NO-OWNER', title: 'A cause with no primary_kpi owner escalates to REVIEW-LOOP alone and names the gap', run: noOwner },
];
