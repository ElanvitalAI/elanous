// BD-LADDER-EXHAUSTED-ESCALATES.
// 12-15 12:04 KST ready_to_claim_per_hour was exhausted at rung 4 (owner COS); through 12-16 00:50 KST each tick
// wrote another ladder-exhausted row and the case stayed parked at COS. An exhausted case raises ONE request
// (deadline + done condition) to the action owner, a later tick adds no mail,
// and the case closes when the metric recovers or the owner records an action row.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycle, doctorHome, verify, type Episode, type Ports } from './cycle.js';
import { MINUTE, type Candidate, type Draft, type Facts } from './index.js';
import { livePorts, loadDoctor } from './live.js';
import { msgStoreOf } from '../coord-homeostasis/live.js';
import { canonicalMessageAddress, openMsgStore } from '../../msg/msg-store.js';

const shipped = loadDoctor();
// #49191 moved BRD's primary KPI to roster depth. Keep the recorded ready/claim
// episode's owner explicit so this replay still tests escalation and mailbox SLA.
const config: typeof shipped = { ...shipped, policy: { ...shipped.policy, kpi_owners: {
  ...shipped.policy.kpi_owners,
  ready_to_claim_per_hour: shipped.policy.kpi_owners!.placeable_roster_depth!,
} } };
const at = Date.parse('2026-12-15T03:04:00Z'); // 12:04 KST
const facts = (when: number, metrics: Record<string, number>): Facts => ({
  at: when, throughputAt: null, overloadedHosts: [],
  risk: { at: new Date(when).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} },
  metrics,
});

function exhausted(metric: string, cause = metric): { episode: Episode; candidate: Candidate; draft: Draft } {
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
  return { episode, candidate, draft: { ...candidate, owner: 'COS', due_at: episode.due_at, verify: episode.verify } };
}

function world(episode: Episode) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-exhausted-'));
  mkdirSync(doctorHome(root), { recursive: true });
  writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
  const mail: { key: string; to: string; body: string; intent?: string; deadlineAt?: string; doneWhen?: string }[] = [];
  const ports: Ports = { prescribe() {}, settle() {}, notice: (key, to, body, note) => { mail.push({ key, to, body, ...note }); } };
  return { root, mail, ports };
}

test('ready_to_claim exhaustion requests the BRD door once, then closes on recovery', () => {
  const { episode, candidate, draft } = exhausted('ready_to_claim_per_hour');
  const { root, mail, ports } = world(episode);
  try {
    expect(shipped.policy.kpi_owners?.placeable_roster_depth?.address).toBe('BRD');
    expect(shipped.policy.kpi_owners?.ready_to_claim_per_hour).toBeUndefined();
    const reading = { ready_to_claim_per_hour: 9, claim_requests_unanswered: 12, lands_per_hour: 9 };
    const first = cycle(root, facts(at, reading), candidate, draft, config.policy, ports);
    expect(first.outcome).toBe('ladder-exhausted');
    const requests = mail.filter(row => row.intent === 'request');
    expect(requests.map(row => row.to).sort()).toEqual(['BRD']);
    expect(new Set(requests.map(row => row.key)).size).toBe(1);
    expect(requests.every(row => row.deadlineAt === new Date(at + config.policy.due_min * MINUTE).toISOString() && row.doneWhen === episode.verify)).toBe(true);
    expect(requests[0]?.key).toBe(`doctor:exhausted:${episode.id}`);
    expect(first.new_owner).toBe('TC');
    const open = first.open?.find(row => row.cause === 'ready_to_claim_per_hour');
    expect(open?.age_min).toBeGreaterThanOrEqual(0);
    const before = mail.length;
    const second = cycle(root, facts(at + MINUTE, reading), candidate, draft, config.policy, ports);
    expect(second.outcome).toBe('ladder-exhausted');
    expect(mail.length).toBe(before);
    expect(second.open?.find(row => row.cause === 'ready_to_claim_per_hour')?.age_min).toBe((open?.age_min ?? 0) + 1);
    verify(root, facts(at + 2 * MINUTE, { ...reading, ready_to_claim_per_hour: config.targets.landsPerHour }), config.policy, ports);
    const closed = cycle(root, facts(at + 3 * MINUTE, { ...reading, ready_to_claim_per_hour: config.targets.landsPerHour }), candidate, draft, config.policy, ports);
    expect(closed.open ?? []).toEqual([]);
    expect(mail.length).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a cause with no primary_kpi owner uses the review door and names the gap, and an action row closes it', () => {
  const { episode, candidate, draft } = exhausted('review_held_prs', 'review-hold');
  const { root, mail, ports } = world(episode);
  try {
    expect(config.policy.kpi_owners?.review_held_prs).toBeUndefined();
    const reading = { review_held_prs: 27 };
    const first = cycle(root, facts(at, reading), candidate, draft, config.policy, ports);
    expect(first.outcome).toBe('ladder-exhausted');
    expect(mail.map(row => row.to)).toEqual(['REVIEW-LOOP']);
    expect(mail[0]?.body).toContain('review_held_prs');
    expect(mail[0]?.body.toLowerCase()).toContain('gap');
    expect(mail[0]?.intent).toBe('request');
    cycle(root, facts(at + MINUTE, reading), candidate, draft, config.policy, ports);
    expect(mail).toHaveLength(1);
    writeFileSync(join(root, config.policy.escalation!.action_ledger), JSON.stringify({ at: new Date(at).toISOString(), cause: 'review-hold', action: 'assigned the held PRs' }) + '\n');
    verify(root, facts(at + 2 * MINUTE, reading), config.policy, ports);
    const state = JSON.parse(require('node:fs').readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes: { state: string }[] };
    expect(state.episodes[0]?.state).toBe('verified');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a backed-up owner mailbox is named in the escalation and the live ports post one order', () => {
  const { episode, candidate, draft } = exhausted('ready_to_claim_per_hour');
  const { root, ports } = world(episode);
  try {
    const owner = config.policy.kpi_owners!.ready_to_claim_per_hour!;
        const store = openMsgStore(msgStoreOf(root));
    try {
      store.append({ from: 'DSP', to: owner.address, body: 'earlier ask', intent: 'request', needsAck: true });
      store.db.query('UPDATE msg_messages SET created_at = ? WHERE recipient = ?').run(new Date(at - (owner.sla_min + 10) * MINUTE).toISOString(), owner.address);
    } finally { store.close(); }
    const report = cycle(root, facts(at, { ready_to_claim_per_hour: 9, claim_requests_unanswered: 12 }), candidate, draft, config.policy, livePorts(root, at));
    expect(report.outcome).toBe('ladder-exhausted');
    const again = openMsgStore(msgStoreOf(root));
    try {
      const rows = again.db.query("SELECT recipient AS dest, intent, deadline_at AS deadline, done_when AS done, body FROM msg_messages WHERE sender = ?").all(canonicalMessageAddress('BOTTLENECK-DOCTOR')) as { dest: string; intent: string; deadline: string; done: string; body: string }[];
      expect(rows.map(row => row.dest).sort()).toEqual(['BRD']);
      expect(rows.every(row => row.intent === 'request' && row.deadline && row.done === episode.verify)).toBe(true);
      expect(rows.every(row => row.body.includes('backed up') && row.body.includes(String(owner.sla_min)))).toBe(true);
    } finally { again.close(); }
    cycle(root, facts(at + MINUTE, { ready_to_claim_per_hour: 9 }), candidate, draft, config.policy, livePorts(root, at + MINUTE));
    const third = openMsgStore(msgStoreOf(root));
    try {
      const n = third.db.query("SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ?").get(canonicalMessageAddress('BOTTLENECK-DOCTOR')) as { n: number };
      expect(n.n).toBe(1);
    } finally { third.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ORG-SUPPLY-UNDER-TC: a budget cause without a door reaches OP once with its classification', () => {
  expect(config.policy.escalation?.exhausted_request_owner).toBe('TC');
  expect(config.policy.escalation?.op_causes?.host_load_per_cpu).toBe('budget');
  const { episode, candidate, draft } = exhausted('host_load_per_cpu');
  const { root, mail, ports } = world(episode);
  try {
    const first = cycle(root, facts(at, { host_load_per_cpu: 3 }), candidate, draft, config.policy, ports);
    expect(first).toMatchObject({ outcome: 'ladder-exhausted', also_op: 'budget' });
    expect(mail.map(row => row.to).sort()).toEqual(['OP']);
    expect(mail[0]).toMatchObject({ intent: 'alert', body: expect.stringContaining('no-act-door: host_load_per_cpu@resources') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
