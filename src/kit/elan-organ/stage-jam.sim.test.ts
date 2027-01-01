// TC-STAGE-JAM-PRESCRIBE — the pure judge on the shipped table (graphs/policies/tc-stage-jam.yaml). The behaviour on the real tick door
// is the elan-sim scenes (src/ux-sim/elan-sim/scenes/tc-super-agent/TC-S06 · TC-S13 · TC-E1–E7); this file pins the table contract.
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../elan-ledger/index.js';
import { loadIncidentPolicy } from '../incident/index.js';
import { stageCapacityTick } from '../stage-capacity/live.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMail, type OrganMailPort } from './coordinator-observe.js';
import type { RailProbe } from './rail-install.js';
import { judgeStageJam, loadStageJamPolicy, parseStageJamPolicy, STAGE_JAM_POLICY_PATH } from './stage-jam.js';
import { stageJamStep, type StageJamInputs } from './stage-jam-live.js';
import { loadOrgans } from './spec.js';

const shipped = () => {
  const p = loadStageJamPolicy('tc');
  if (!p) throw new Error('shipped tc-stage-jam.yaml refused');
  return p;
};
const T = { lands_per_hour: 30, greens_per_hour: 10 };

test('the shipped table parses · only the tc organ reads it · every stage ends on a default cause', () => {
  const p = shipped();
  expect(p.stages.map(s => s.id)).toEqual(['supply', 'impl', 'review', 'pregate', 'judge', 'land']);   // ORG-SUPPLY-UNDER-TC: supply first
  expect(loadStageJamPolicy('ux')).toBeNull();
  for (const s of p.stages) expect(s.causes.at(-1)!.when.length).toBe(0);
});

test('the first short stage wins (pipeline order) · targets come from the phase, not the table', () => {
  const p = shipped();
  const facts = { greens_per_hour: 0, judge_queue_median_wait: 1031, lands_per_hour: 8, land_queue_depth: 40 };
  const j = judgeStageJam(p, facts, T);
  expect(j.stage).toBe('judge');
  expect(j.cause?.owner).toBe('REVIEW-LOOP');
  expect(j.verify).toBe('judge_queue_median_wait <= 240');
  // the same facts with greens over a lower phase target: judge is not short → land is the first short stage, verify carries the target
  const k = judgeStageJam(p, facts, { lands_per_hour: 50, greens_per_hour: 0 });
  expect(k.stage).toBe('land');
  expect(k.verify).toBe('lands_per_hour >= 50');
});

test('a resource cause outranks the stage default (test-run fleet at 0 → GUARDIAN)', () => {
  const j = judgeStageJam(shipped(), { greens_per_hour: 1, judge_queue_median_wait: 410, test_run_queued: 30, test_run_running: 0 }, T);
  expect(j.cause?.id).toBe('test-run-fleet-zero');
  expect(j.cause?.owner).toBe('GUARDIAN');
  expect(j.verify).toBe('test_run_running >= 1');
});

test('unmeasured is not green and not short — no target in force = no stage', () => {
  const j = judgeStageJam(shipped(), { greens_per_hour: 0, judge_queue_median_wait: 900 }, {});
  expect(j.stage).toBeNull();
  expect(j.unmeasured).toContain('judge');
});

test('a malformed table is refused with every reason — self owner · conditional last cause · bad value', () => {
  const doc = parse(readFileSync(STAGE_JAM_POLICY_PATH, 'utf8')) as Record<string, unknown> & { stages: Array<Record<string, unknown>> };
  const bad = structuredClone(doc);
  bad.stages[0]!.causes = [{ id: 'x', triage: 'org', owner: 'tc', door: 'd', verify: { metric: 'a', op: '<=', value: 'later' } }];
  const r = parseStageJamPolicy(bad);
  expect(r.policy).toBeNull();
  expect(r.errors.join(' | ')).toContain('self_owned_rx');
  expect(r.errors.join(' | ')).toContain('value must be a number or target');
  const cond = structuredClone(doc);
  cond.stages[0]!.causes = [{ id: 'x', triage: 'org', owner: 'RUN-DOCTOR', door: 'd', when: [{ metric: 'a', op: '>=', value: 1 }], verify: { metric: 'a', op: '<=', value: 0 } }];
  expect(parseStageJamPolicy(cond).errors.join(' | ')).toContain('the last cause must have no when');
});

// ── the writer (stage-jam-live) on a temp state root — review r1 m2 · m3 · m4 · should-2 ─────────────────────────────────────

const JAM = { greens_per_hour: 0, judge_queue_median_wait: 900 };
const tcSpec = () => loadOrgans().flatMap(o => (o.spec && o.spec.id === 'tc' ? [o.spec] : []))[0]!;
const incidentPolicy = loadIncidentPolicy().policy!;
const isolatedRail = (root: string): RailProbe => ({ repo: root, installed: '', io: { stateRoot: root, policy: incidentPolicy } });
const withRoot = async (f: (root: string) => Promise<void> | void) => { const root = mkdtempSync(join(tmpdir(), 'stage-jam-')); try { await f(root); } finally { rmSync(root, { recursive: true, force: true }); } };
const step = (root: string, now: Date, mail?: Parameters<typeof stageJamStep>[0]['mail']) => stageJamStep({
  spec: tcSpec(), stateRoot: root, now, rxFile: prescriptionsPath(root, 'tc'), ledger: loadElanLedgerPolicy(),
  inputs: { policy: shipped(), facts: JAM, targets: T, factsWhy: null } satisfies StageJamInputs,
  ownerOf: a => ({ owner: a, why: null }), link: () => ({ deputy: null, up: null }), ...(mail ? { mail } : {}) });

test('r1 m2: no port injected → the live store of the state root gets the wake line (Rx 1 ⊕ mail 1)', async () => withRoot(async root => {
  const now = new Date('2026-12-17T04:00:00.000Z');
  // subTicks {} = no sub-coordinator tick on this temp root (the live reader would stat the real seat-state inputs — #47294 r1 m4)
  const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now, actPort: false, railProbe: isolatedRail(root),
    stageFacts: () => ({ facts: JAM, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  expect(o.stageJam?.result).toBe('written');
  expect(readRx(prescriptionsPath(root, 'tc')).filter(r => r.id.includes(':stage-jam:')).map(r => r.actor)).toEqual(['REVIEW-LOOP']);
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try { expect(store.listByRecipient('REVIEW-LOOP', 0, 10).length).toBe(1); } finally { store.close(); }
}));

test('r1 m4 ⊕ m3: rows created in the hour count whatever their status · a held-back head is written once the hour has room', async () => withRoot(root => {
  const now = new Date('2026-12-17T04:00:00.000Z'); const p = loadElanLedgerPolicy(); const file = prescriptionsPath(root, 'tc');
  // six rows created 10–35 min ago on other stages, already verified / handed off (status moved — creation did not)
  const rows = [0, 1, 2, 3, 4, 5].map(i => {
    const at = new Date(now.getTime() - (10 + i * 5) * 60_000);
    const r = rxRow({ id: `tc:stage-jam:land:land-queue-jam@${at.toISOString()}`.replace('land:', i % 2 ? 'land:' : 'review:'), elan: 'TC', kpi: 'k', symptom: 's', actor: 'TRAIN-MANAGER', door: 'd', due: now.toISOString(), verify: 'k >= 1' }, at, p);
    return { ...r, status: i % 2 ? 'verified' as const : 'handoff' as const };
  });
  appendRx(file, rows);
  expect(step(root, now).result).toBe('capped');
  // same shortage 10 min later: no new attempt, still capped
  expect(step(root, new Date(now.getTime() + 10 * 60_000)).result).toBe('capped');
  // past the hour of the oldest rows: the held-back head is written (not stuck as «held»)
  const later = new Date(now.getTime() + 60 * 60_000);
  const r = step(root, later);
  expect([r.result, r.stage, r.owner]).toEqual(['written', 'judge', 'REVIEW-LOOP']);
}));

test('r1 should-2: a wake line whose post throws is retried on the next tick — delivered once, no second row', async () => withRoot(root => {
  const sent: string[] = []; let fail = true;
  const mail = { unread: () => [], reply: () => {}, ack: () => {}, notify: (to: string, _f: string, _b: string, key: string) => { if (fail) throw new Error('store busy'); sent.push(`${to}|${key.slice(0, 22)}`); return true; } };
  const now = new Date('2026-12-17T04:00:00.000Z');
  expect(step(root, now, mail).result).toBe('written');
  expect(sent).toEqual([]);
  fail = false;
  expect(step(root, new Date(now.getTime() + 10 * 60_000), mail).result).toBe('held');
  expect(sent).toEqual(['REVIEW-LOOP|stage-jam:tc:stage-jam']);
  expect(readRx(prescriptionsPath(root, 'tc')).length).toBe(1);
}));

// ── r1b m5: the runaway tick acts 0 on EVERYTHING the tick would otherwise do · the next tick does it all ──────────────────────
// Seeded on one state root: (a) a BRD request mail, (b) a day-old TC cell (front red → the organ's general prescription) ⊕ an open
// slot-unbound row (its COS card retry), (c) a yellow machine-mail cell the mail-drain act door would close. The 6th fresh attempt
// on the judge stage inside the hour halts the tick: only the OP line goes out.

function runawayWorld(root: string, now: Date): void {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '${ago(900)}', 'sim')`);
  for (const [id, title, upd] of [['TC-OLD', 'TC-OLD', ago(1500)], ['TC-MAIL-9', '[LAND-GRAPH mail#9] [land-graph incident] pr-9-tsc', ago(30)]] as const) {
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, title, 'TC', upd]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, NULL)', [id, '0.4.18', 'yellow', upd, 'sim']);
  }
  db.close();
  const p = loadElanLedgerPolicy();
  appendRx(prescriptionsPath(root, 'tc'), [rxRow({ id: 'tc:slot-unbound:UNIT-X@0.4.18', elan: 'TC', kpi: 'organ_slot_unbound', symptom: 'unit UNIT-X: no body bound',
    actor: 'COS', door: 'cos-card', due: new Date(now.getTime() + 60 * 60_000).toISOString(), verify: 'probe:door-ran:cos-card#UNIT-X', succession: [] }, now, p)]);
  // five fresh attempts on the judge stage already in this hour → the next fresh head is the 6th (= per_stage_hour_max 3 × runaway_factor 2)
  writeFileSync(join(dirname(prescriptionsPath(root, 'tc')), 'stage-jam.json'), JSON.stringify({ heads: {}, pending: {}, unsent: [],
    attempts: { judge: [50, 40, 30, 20, 10].map(ago) } }));
  // seed a fresh red stage-capacity table so conductPipeline has an active front-red stage to act on when not halted
  mkdirSync(join(root, 'gate-desk'), { recursive: true });
  writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({
    at: now.toISOString(),
    lanes: [{ lane: 'pregate', queued: 16, running: 2, room: 5, needSlots: -1, action: 'steady' }],
  }));
  stageCapacityTick(root, now.getTime(), 10, { idleWithWork: null, landsPerHour: 50, pregateWaiting: 16, pregateRoom: 5 });
}

function recordingMail(inbox: OrganMail[]) {
  const calls: string[] = [];
  const mail: OrganMailPort = {
    unread: (_to, max) => inbox.slice(0, max).map(m => ({ ...m })),
    reply: to => { calls.push(`reply→${to}`); },
    ack: (_to, id) => { calls.push(`ack#${id}`); const i = inbox.findIndex(m => m.id === id); if (i >= 0) inbox.splice(i, 1); },
    notify: to => { calls.push(`notify→${to}`); return true; },
    fileGoal: cell => { calls.push(`goal ${cell}`); return cell; },
    cosCard: (_f, _b, ref) => { calls.push(`card ${ref}`); return true; },
    get: id => (id === 9 ? { id: 9, from: 'LAND-GRAPH', body: '[land-graph incident] pr-9-tsc' } : null),
  };
  return { mail, calls };
}

test('r1b m5: the runaway tick — Rx 0 · mail 0 · door 0 · seen 0 but the OP line · the next tick does (a) mail (b) prescriptions (c) the act door', async () => withRoot(async root => {
  const now = new Date('2026-12-17T04:55:00.000Z');
  runawayWorld(root, now);
  const inbox: OrganMail[] = [{ id: 1401, from: 'BRD', kind: 'request', body: 'Review door incident during runaway tick', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }];
  const { mail, calls } = recordingMail(inbox);
  const doors: string[] = [];
  const actPort = { run: (_d: string, i: { id: string }) => { doors.push(i.id); return true; } };
  const proxyCard = { card: (_t: string, _f: string, _b: string, key: string) => { calls.push(`proxyCard:${key}`); return true; } };
  const ledgerText = () => readFileSync(prescriptionsPath(root, 'tc'), 'utf8');
  const before = ledgerText();
  const halt = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now, mail, actPort, proxyCard, railProbe: isolatedRail(root),
    stageFacts: () => ({ facts: JAM, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  expect(halt.stageJam?.result).toBe('runaway');
  expect(halt.outcome).toBe('breach');                // the front red WAS there to prescribe on
  expect(halt.prescription).toBeNull();
  expect(halt.conductor?.result).toBe('halted');
  expect(halt.conductor?.order).toBeNull();
  expect(ledgerText()).toBe(before);                  // Rx rows 0 (no stage row · no general row · no card verified · no sweep step · no conductor order)
  expect(calls).toEqual(['notify→OP']);               // mail 0 · seen 0 · door 0 — the OP line only
  expect(doors).toEqual([]);
  expect(inbox.map(m => m.id)).toEqual([1401]);        // the mail is kept for the next tick (lost 0)
  // the next tick (the stage recovered): every deferred act runs
  const next = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date(now.getTime() + 5 * 60_000), mail, actPort, proxyCard, railProbe: isolatedRail(root),
    stageFacts: () => ({ facts: { greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  expect(next.stageJam?.result).not.toBe('runaway');
  expect(next.conductor?.result).toBe('ordered');
  expect(next.conductor?.order).toMatch(/^tc:conductor:/);
  expect(calls).toContain('ack#1401');                                    // (a) the BRD mail answered
  expect(calls).toContain('goal TC-CAUSE-LANDING-PREGATE-REVIEW-1');     // (a) its cause cell door ran
  expect(next.prescription?.unit).toBe('TC-OLD@0.4.18');                  // (b) the general prescription on the front red
  expect(calls.some(c => c.startsWith('card ') && c.includes('UNIT-X'))).toBe(true); // (b) the slot-unbound card retried
  expect(doors).toEqual(['TC-MAIL-9']);                                   // (c) the act door closed the machine-mail cell
}));

test('a landing pregate incident reference routes the request to its cause cell', async () => withRoot(async root => {
  const inbox: OrganMail[] = [{ id: 2401, from: 'BRD', kind: 'request', body: 'Review door incident', refs: ['incident:landing-audit-door:pregate-head:review-must-open'] }];
  const { mail, calls } = recordingMail(inbox);
  await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: new Date('2026-12-17T05:00:00.000Z'), mail, actPort: false,
    stageFacts: () => ({ facts: { greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
  expect(calls).toContain('goal TC-CAUSE-LANDING-PREGATE-REVIEW-1');
  expect(inbox).toEqual([]);
}));

test('r1b: a cause alternating A↔B for 3 hours halts at most one tick per hour · the mail is answered every hour', async () => withRoot(async root => {
  const start = new Date('2026-12-17T04:00:00.000Z');
  const organs = [tcSpec()];
  const railProbe = isolatedRail(root);
  const inbox: OrganMail[] = []; const { mail, calls } = recordingMail(inbox);
  const A = JAM; const B = { ...JAM, test_run_queued: 5, test_run_running: 0 };
  const results: string[] = []; const ackedByHour = new Map<number, number>();
  for (let i = 0; i < 36; i++) {
    const now = new Date(start.getTime() + i * 5 * 60_000);
    inbox.push({ id: 5000 + i, from: 'BRD', kind: 'request', body: `Review door incident ${i}`, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] });
    const acks = calls.filter(c => c.startsWith('ack#')).length;
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now, organs, mail, actPort: false, railProbe,
      stageFacts: () => ({ facts: i % 2 ? B : A, ageMin: 1 }), stageTargets: () => T, subTicks: () => ({}) });
    results.push(o.stageJam?.result ?? '?');
    const h = Math.floor(i / 12);
    ackedByHour.set(h, (ackedByHour.get(h) ?? 0) + calls.filter(c => c.startsWith('ack#')).length - acks);
  }
  const halts = results.filter(r => r === 'runaway').length;
  expect(halts).toBeGreaterThanOrEqual(1);
  expect(halts).toBeLessThanOrEqual(3);
  for (let h = 0; h < 3; h++) expect(ackedByHour.get(h)!).toBeGreaterThanOrEqual(11); // 12 mails an hour · at most one halted tick
  expect(inbox.length).toBeLessThanOrEqual(1);                                       // starved 0
  expect(calls.filter(c => c === 'notify→OP').length).toBe(halts);                   // one OP line per halt
}), 60_000);
