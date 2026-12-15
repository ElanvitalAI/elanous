// MISSION-AUTO-HARVEST — one table for the three rules every judgment, write and outside answer of the mission harvest keeps
// (#46686 r1 · «두더지잡기» guard: each row is an input and its literal expected result; a new judgment / write / outside answer in
// mission-harvest.ts · graph-nodes.ts joins this table):
//   1. judgment input = structural signals only (never words in a log or an answer)
//   2. write state = bound to the head it was written for (a new head writes again)
//   3. outside answer = shape checked before use (a malformed answer is an error, never «none»)
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { headlessCorrectionLedgerPath } from '../../agent-mission/headless-correction.js';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker, type MissionAgentResult } from '../../agent-mission/mission-out.js';
import { writeSyntheticMissionLease } from '../../ux-sim/sim-world/worker/mission-env-lease.js';
import { prViewOf } from './graph-nodes.js';
import { claimHolds, harvestVerdict, landedPrOf, loadMissionHarvestPolicy, missionInMainOf, missionTriesOf, openPrNumberOf, pendingLaneWrites, registrationRefusal, relaunchVerdict, type MissionTry } from './mission-harvest.js';

const policy = loadMissionHarvestPolicy();
const LOG_401 = 'agent exited with code 1: 401 Unauthorized: Could not parse your authentication token · zero turns';
const tryOf = (t: Partial<MissionTry>): MissionTry => ({ body: 'codex', class: 'failed', why: LOG_401, ...t });

describe('rule 1 — judgment input = structural signals only', () => {
  const relaunch: Array<[string, Parameters<typeof relaunchVerdict>[0], ReturnType<typeof relaunchVerdict>]> = [
    ['done mission whose answer names 401 / zero turns', { status: 'done', tried: [tryOf({ class: 'completed', items: 31, output: true })], relaunches: 0 }, null],
    ['failed after real work · 401 all over its log', { status: 'failed', tried: [tryOf({ items: 14, output: false })], relaunches: 0 }, null],
    ['failed · result file written', { status: 'failed', tried: [tryOf({ items: 0, output: true })], relaunches: 0 }, null],
    ['failed · no structural fields (an older worker)', { status: 'failed', tried: [tryOf({})], relaunches: 0 }, null],
    ['failed · no try at all', { status: 'failed', tried: [], relaunches: 0 }, null],
    ['failed · items not provable', { status: 'failed', tried: [tryOf({ items: null, output: false })], relaunches: 0 }, null],
    ['codex: zero provider items · no result file', { status: 'failed', tried: [tryOf({ items: 0, output: false, why: 'exit 1' })], relaunches: 0 },
      { why: 'zero-turn', from: 'codex', to: 'agy', reason: 'exit 1' }],
    ['agy: start class · no result file', { status: 'failed', tried: [tryOf({ body: 'agy', class: 'auth', items: null, output: false, why: 'not signed in' })], relaunches: 0 },
      { why: 'start-failed', from: 'agy', to: 'codex', reason: 'not signed in' }],
    ['the provider is the LAST try\'s body (a swapped body), not the asked agent', { status: 'failed',
      tried: [tryOf({ body: 'agy', class: 'gatekeeper', output: false }), tryOf({ body: 'codex', items: 0, output: false, why: 'x' })], relaunches: 0 },
      { why: 'zero-turn', from: 'codex', to: 'agy', reason: 'x' }],
    ['relaunch spent → marked, not relaunched', { status: 'failed', tried: [tryOf({ items: 0, output: false, why: 'x' })], relaunches: 1 },
      { why: 'zero-turn', from: 'codex', to: null, reason: 'x' }],
    ['a body with no other provider → marked, not relaunched', { status: 'failed', tried: [tryOf({ body: 'claude', items: 0, output: false, why: 'x' })], relaunches: 0 },
      { why: 'zero-turn', from: 'claude', to: null, reason: 'x' }],
  ];
  for (const [name, input, want] of relaunch) test(`relaunch · ${name}`, () => { expect(relaunchVerdict(input, policy)).toEqual(want); });

  // MISSION-HARVEST-LANDED-BY-COMMIT: «landed» is the mission's OWN commit in main — the cell's merged PR is no input at all
  const M = 'c'.repeat(40);
  const harvest: Array<[string, Parameters<typeof harvestVerdict>[0], ReturnType<typeof harvestVerdict>]> = [
    ['no commits', { ahead: 0, inMain: null }, { verdict: 'no-change' }],
    ['no commits · even if it reads landed', { ahead: 0, inMain: { landed: true, via: 'ancestor', main: M, pr: null } }, { verdict: 'no-change' }],
    ['its head is in main', { ahead: 2, inMain: { landed: true, via: 'ancestor', main: M, pr: null } }, { verdict: 'landed', via: 'ancestor', main: M, pr: null }],
    ['its patch-id is in main (squash #7)', { ahead: 1, inMain: { landed: true, via: 'patch-id', main: M, pr: 7 } }, { verdict: 'landed', via: 'patch-id', main: M, pr: 7 }],
    ['its commit is not in main (12-16: the cell had #46681)', { ahead: 1, inMain: { landed: false, missing: 1 } }, { verdict: 'ship' }],
  ];
  for (const [name, input, want] of harvest) test(`harvest · ${name}`, () => { expect(harvestVerdict(input)).toEqual(want); });

  const landed: Array<[string[], string, number | null]> = [
    [['[OP] p0 CELL-A — done (#12)'], 'CELL-A', 12],
    [['[OP] p0 CELL-A-2 — a longer id (#13)'], 'CELL-A', null],
    [['[OP] CELL-A mentioned without a squash number'], 'CELL-A', null],
    [['[TC] other (#14)', '[OP] CELL-A — older (#11)'], 'CELL-A', 11],
  ];
  for (const [subjects, cell, want] of landed) test(`landed · ${subjects[0]}`, () => { expect(landedPrOf(subjects, cell)).toBe(want); });

  const now = new Date('2026-12-15T12:00:00Z');
  const claims: Array<[string | undefined, boolean]> = [[undefined, false], ['2026-12-15T11:59:00Z', false], ['2026-12-15T12:01:00Z', true]];
  for (const [until, want] of claims) test(`claim · ${until}`, () => { expect(claimHolds(until, now)).toBe(want); });
});

// The producer of what rule 1 judges (mission-out.ts · #46686 r2 edges): each row runs the real worker and feeds its `tried` to the judge.
describe('rule 1 · producer — the judged try is the structural end of the LAST run', () => {
  const roots: string[] = [];
  afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
  const newMission = () => {
    const root = mkdtempSync(join(tmpdir(), 'mission-harvest-rules-'));
    roots.push(root);
    writeSyntheticMissionLease(root, 'codex');
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    return { root, store, record };
  };
  type Judged = { items: Array<number | null>; verdict: string | null };
  const judge = (store: ReturnType<typeof createMissionOutStore>, missionId: string): Judged => {
    const m = store.read(missionId)!;
    const tried = missionTriesOf(m.tried);
    return { items: tried.map(t => t.items ?? null), verdict: relaunchVerdict({ status: m.status, tried, relaunches: 0 }, policy)?.why ?? null };
  };

  // edge 1: only known frame kinds make the item count provable — a valid JSON frame of an unknown kind may be provider work in a new shape
  const streams: Array<[string, string[], Judged]> = [
    ['codex 401 (known frames · no work)', ['{"type":"thread.started"}', '{"type":"turn.started"}', '{"type":"error","message":"401"}', '{"type":"turn.failed"}'],
      { items: [0], verdict: 'zero-turn' }],
    ['an unknown JSON frame kind after turn.started', ['{"type":"thread.started"}', '{"type":"turn.started"}', '{"type":"response.output_text.delta","delta":"x"}', '{"type":"turn.failed"}'],
      { items: [null], verdict: null }],
    ['a JSON frame without a kind', ['{"type":"turn.started"}', '{"delta":"x"}', '{"type":"turn.failed"}'], { items: [null], verdict: null }],
    ['codex work with item.updated · turn.completed', ['{"type":"turn.started"}', '{"type":"item.started"}', '{"type":"item.updated"}', '{"type":"item.completed"}', '{"type":"turn.completed"}'],
      { items: [2], verdict: null }],
    ['claude stream (init · assistant · user · result)', ['{"type":"system","subtype":"init"}', '{"type":"assistant"}', '{"type":"user"}', '{"type":"result","is_error":true}'],
      { items: [1], verdict: null }],
  ];
  for (const [name, frames, want] of streams) test(`producer · ${name}`, async () => {
    const { root, store, record } = newMission();
    const fakeSpawn = (() => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
      queueMicrotask(() => { child.stdout.write(`${frames.join('\n')}\n`); child.emit('close', 1); });
      return child;
    }) as unknown as typeof spawn;
    await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: () => ['codex'] });
    expect(judge(store, record.missionId)).toEqual(want);
  });

  // edge 2: a headless-correction rerun is a run too — it appends its own try, so a rerun that worked then failed is not judged «zero-turn»
  const reruns: Array<[string, MissionAgentResult[], Judged, string?]> = [
    ['no work · then a rerun that worked and failed', [{ code: 1, stderr: 'exit 1', turns: 1, items: 0 }, { code: 1, stderr: 'exit 1', turns: 1, items: 3 }],
      { items: [0, 3], verdict: null }],
    ['work · then a rerun with no provider work', [{ code: 1, stderr: 'exit 1', turns: 1, items: 4 }, { code: 1, stderr: 'exit 1', turns: 1, items: 0 }],
      { items: [4, 0], verdict: 'zero-turn' }],
    ['answer · then a failed zero-item rerun without output', [{ code: 0, items: 4 }, { code: 1, stderr: 'exit 1', turns: 1, items: 0 }],
      { items: [4, 0], verdict: 'zero-turn' }, 'old answer'],
    ['answer · then a code-zero rerun without output', [{ code: 0, items: 4 }, { code: 0, items: 2 }],
      { items: [4, 2], verdict: null }, 'old answer'],
  ];
  for (const [name, runs, want, firstOutput] of reruns) test(`producer · rerun · ${name}`, async () => {
    const { root, store, record } = newMission();
    const ledger = headlessCorrectionLedgerPath(root, record.missionId);
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, `${JSON.stringify({ type: 'mission.correction', lineId: 'c1', missionId: record.missionId, text: 'narrow it', scope: 'all', stop: false, priority: 'normal', actor: 'human', createdAt: new Date().toISOString() })}\n`);
    const queue = [...runs];
    await runMissionOutWorker(root, record.missionId, async () => {
      if (firstOutput && queue.length === runs.length) writeFileSync(record.outputPath, firstOutput);
      return queue.shift() ?? { code: 1, stderr: 'no more runs' };
    }, { bodyOrder: () => ['codex'] });
    expect(queue).toEqual([]);
    const mission = store.read(record.missionId)!;
    if (runs.at(-1)?.code === 0) {
      expect(mission.status).toBe('failed');
      expect(mission.error).toContain('결과 파일이 없어');
      expect(store.replies(record.missionId).filter(event => event.done)).toHaveLength(0);
      expect(existsSync(record.targetOutputPath)).toBe(false);
    }
    if (firstOutput) expect(mission.tried?.map(t => t.output)).toEqual([true, false]);
    expect(judge(store, record.missionId)).toEqual(want);
  });
});

describe('rule 2 — write state = bound to the head it was written for', () => {
  const rows: Array<[string, Parameters<typeof pendingLaneWrites>[0], string, ReturnType<typeof pendingLaneWrites>]> = [
    ['nothing written yet', {}, 'h1', { lane: true, evidence: true, reset: true }],
    ['lane written at h1 · evidence failed · still h1', { head: 'h1', queued: true }, 'h1', { lane: false, evidence: true, reset: false }],
    ['both written at h1 · still h1', { head: 'h1', queued: true, evidenced: true }, 'h1', { lane: false, evidence: false, reset: false }],
    ['lane written at h1 · evidence failed · now h2', { head: 'h1', queued: true }, 'h2', { lane: true, evidence: true, reset: true }],
    ['both written at h1 · now h2', { head: 'h1', queued: true, evidenced: true }, 'h2', { lane: true, evidence: true, reset: true }],
    ['marks from a row written before heads were kept', { queued: true, evidenced: true }, 'h1', { lane: true, evidence: true, reset: true }],
  ];
  for (const [name, lane, head, want] of rows) test(name, () => { expect(pendingLaneWrites(lane, head)).toEqual(want); });
});

describe('rule 3 — an outside answer is shape-checked before use', () => {
  const ghList: Array<[string, [boolean, string, string?], ReturnType<typeof openPrNumberOf>]> = [
    ['gh failed', [false, '', 'HTTP 502'], { error: 'gh pr list: HTTP 502' }],
    ['exit 0 · not JSON', [true, 'Bad gateway'], { error: 'gh pr list: answer is not JSON' }],
    ['exit 0 · an object, not a list', [true, '{"message":"Bad gateway"}'], { error: 'gh pr list: answer is not a PR list' }],
    ['exit 0 · a row without a number', [true, '[{"url":"x"}]'], { error: 'gh pr list: a PR row without a PR number' }],
    ['exit 0 · a string number', [true, '[{"number":"12"}]'], { error: 'gh pr list: a PR row without a PR number' }],
    ['exit 0 · empty list', [true, '[]'], null],
    ['exit 0 · one PR', [true, '[{"number":950777,"url":"u"}]'], 950777],
  ];
  for (const [name, [ok, out, err], want] of ghList) test(`gh pr list · ${name}`, () => { expect(openPrNumberOf(ok, out, err)).toEqual(want); });

  const tries: Array<[string, unknown, MissionTry[]]> = [
    ['not a list', { body: 'codex' }, []],
    ['a row missing its class', [{ body: 'codex', why: 'x' }], []],
    ['items not an integer', [{ body: 'codex', class: 'failed', why: 'x', items: '0' }], []],
    ['output not a boolean', [{ body: 'codex', class: 'failed', why: 'x', output: 'no' }], []],
    ['an older worker (no structural fields)', [{ body: 'codex', class: 'failed', why: 'x' }], [{ body: 'codex', class: 'failed', why: 'x' }]],
    ['a full row', [{ body: 'codex', class: 'failed', why: 'x', code: 1, items: 0, output: false }], [{ body: 'codex', class: 'failed', why: 'x', code: 1, items: 0, output: false }]],
  ];
  for (const [name, raw, want] of tries) test(`mission tried · ${name}`, () => { expect(missionTriesOf(raw)).toEqual(want); });

  const H = 'a'.repeat(40);
  const views: Array<[string, string, ReturnType<typeof prViewOf>]> = [
    ['not JSON', 'oops', null],
    ['a list', '[]', null],
    ['no state', JSON.stringify({ isDraft: false, headRefOid: H }), null],
    ['draft flag not a boolean', JSON.stringify({ state: 'OPEN', isDraft: 'false', headRefOid: H }), null],
    ['head not 40 hex', JSON.stringify({ state: 'OPEN', isDraft: false, headRefOid: 'abc' }), null],
    ['labels not a list', JSON.stringify({ state: 'OPEN', isDraft: false, headRefOid: H, labels: 'x' }), null],
    ['a full view', JSON.stringify({ state: 'MERGED', isDraft: true, headRefOid: H, headRefName: 'b', baseRefName: 'main', title: 't', labels: [{ name: 'x' }, {}] }),
      { state: 'MERGED', isDraft: true, head: H, branch: 'b', base: 'main', title: 't', labels: ['x'] }],
  ];
  for (const [name, out, want] of views) test(`gh pr view · ${name}`, () => { expect(prViewOf(out)).toEqual(want); });

  const reg = { missionId: '00000001-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'CELL-A', version: '9.9.17', priority: 'P0', title: 't',
    branch: 'OP/cell-a', checkout: '~/wt/cell-a', base: 'origin/main', seat: 'OP' };
  const regs: Array<[string, Record<string, unknown>, string | null]> = [
    ['a well-formed registration', reg, null],
    ['not a mission uuid', { ...reg, missionId: 'abc' }, 'missionId must be a mission uuid'],
    ['a branch with ..', { ...reg, branch: 'OP/../x' }, 'branch must be a git ref'],
    ['a checkout with ..', { ...reg, checkout: '~/../x' }, 'checkout must be a path on the host'],
    ['a host with a space', { ...reg, host: 'a b' }, 'host must be one word'],
  ];
  for (const [name, r, want] of regs) test(`inbox line · ${name}`, () => { expect(registrationRefusal(r)).toBe(want); });
  const goals: Array<[string, Record<string, unknown>, string | null]> = [
    ['a goal id beside its cell (E1)', { ...reg, goal: 'GOAL-B' }, null],
    ['a goal with a space', { ...reg, goal: 'GOAL B' }, 'goal must be a goal id'],
    ['a goal that is not a string', { ...reg, goal: 7 }, 'goal must be a goal id'],
  ];
  for (const [name, r, want] of goals) test(`inbox line · ${name}`, () => { expect(registrationRefusal(r)).toBe(want); });

  // MISSION-HARVEST-LANDED-BY-COMMIT: the git answers of a landing read — shape first; a malformed answer is an error, never a verdict ·
  // every patch-id is verbatim (#46776 r1: a whitespace-different change has another id, so it is not «landed»)
  const HD = 'a'.repeat(40); const P = '1'.repeat(40); const Q = '3'.repeat(40); const Z = '0'.repeat(40); const S = 'e'.repeat(40); const C2 = 'f'.repeat(40); const D = 'd'.repeat(40);
  const ok = { head: HD, ancestor: false, missionPatch: `${P} ${Z}\n`, missionCommits: `${P} ${HD}\n`, mainPatches: `${'2'.repeat(40)} ${D}\n`, mainSubjects: `${D} [OP] p0 CELL — old (#46681)\n` };
  const landing: Array<[string, Parameters<typeof missionInMainOf>[0], ReturnType<typeof missionInMainOf>]> = [
    ['the head is not a commit', { ...ok, head: 'fd1fe713' }, { error: 'landing read: the head is not a commit' }],
    ['ancestor', { ...ok, ancestor: true }, { landed: true, via: 'ancestor', main: HD, pr: null }],
    ['not in main · the cell had #46681 (12-16)', ok, { landed: false, missing: 1 }],
    ['squash twin in main', { ...ok, mainPatches: `${'2'.repeat(40)} ${D}\n${P} ${S}\n`, mainSubjects: `${D} x (#1)\n${S} [OP] GOAL — y (#46774)\n` },
      { landed: true, via: 'patch-id', main: S, pr: 46774 }],
    ['squash twin without a squash number', { ...ok, mainPatches: `${P} ${S}\n`, mainSubjects: `${S} direct push\n` }, { landed: true, via: 'patch-id', main: S, pr: null }],
    ['a whitespace-different change in main (another verbatim id)', { ...ok, mainPatches: `${Q} ${S}\n`, mainSubjects: `${S} [OP] other — y (#9)\n` }, { landed: false, missing: 1 }],
    ['every commit has a twin (two PRs)', { ...ok, missionPatch: `${'4'.repeat(40)} ${Z}\n`, missionCommits: `${P} ${HD}\n${Q} ${C2}\n`, mainPatches: `${P} ${S}\n${Q} ${D}\n` },
      { landed: true, via: 'patch-id', main: null, pr: null }],
    ['one of two commits in main', { ...ok, missionPatch: `${'4'.repeat(40)} ${Z}\n`, missionCommits: `${P} ${HD}\n${Q} ${C2}\n`, mainPatches: `${Q} ${D}\n` }, { landed: false, missing: 1 }],
    ['no commit with a change (empty commits) → ships, never landed', { ...ok, missionPatch: '', missionCommits: '' }, { landed: false, missing: 0 }],
    ['two mission patch-id lines', { ...ok, missionPatch: `${P} ${Z}\n${P} ${Z}\n` }, { error: 'landing read: the mission patch-id is not one «<patch-id> <id>» line' }],
    ['a mission commit line cut short', { ...ok, missionCommits: 'warning: x\n' }, { error: 'landing read: a mission commit patch-id line is not «<patch-id> <commit>»' }],
    ['a main patch-id line cut short', { ...ok, mainPatches: `${P} dead\n` }, { error: 'landing read: a main patch-id line is not «<patch-id> <commit>»' }],
    ['a subject line without its commit', { ...ok, mainSubjects: 'fatal: bad revision\n' }, { error: 'landing read: a main subject line does not start with its commit' }],
  ];
  for (const [name, input, want] of landing) test(`landing read · ${name}`, () => { expect(missionInMainOf(input)).toEqual(want); });
});
