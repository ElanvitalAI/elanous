// JUDGE-SIM-INFRA-ERROR-NOT-REFUSAL (12-04 · greens 7/h) — a sim RUNNER failure is no refusal of the cell.
// Tonight's 10 h of JUDGE-BUTLER (29 signed · 240 refused): 82 «regression 2 (infra-error@legacy·s1 infra-error@graph·s1)» — the
// host had no `unshare -rn` / `bwrap --unshare-net` · 65 «cell gone» · a judge JSON that did not parse · a rights run of
// «git show HEAD:…» in the daemon's cwd (rc 128). Expectations are literals (rule 11) — not read back from the product.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assessSimEvidence, loadSimEvidencePolicy } from '../kit/requirement-judge/sim-evidence.js';
import { parseJudgeJson } from '../kit/requirement-judge/index.js';
import { assessCriterionForSign } from '../kit/requirement-judge/sign-decision.js';
import { collect, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../kit/gate-desk/index.js';
import { loadProfile } from '../kit/agent-rights/profile.js';
import { runTick, type ButlerPorts, type ButlerView, type DeskPort } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `jsi-${tag}-`)); dirs.push(d); return d; };

const USERNS = ['capability:userns']; // a sim scene runs only on a host that can cut the network off
const H = '1234567890ab'.padEnd(40, 'c');
const sourceAt = (_head: string, path: string) => readFileSync(resolve(import.meta.dir, '../..', path), 'utf8');
const index = new Map([['RTU-CACHE-LRU', 'worker']]);
const prs = [{ pr: 42529, head: H, scenes: [] }];
const rec = (verdict: string, engine: 'legacy' | 'graph', seed: number) => ({ world: 'worker', scenario: 'RTU-CACHE-LRU', engine, seed, expected: 'green', actual: verdict === 'pass' ? 'pass' : verdict, verdict, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const run = (seed: number, rows: ReturnType<typeof rec>[]) => ({ runId: `42529-${H.slice(0, 12)}-s${seed}-RTU-CACHE-LRU`, summary: { scenarios: rows } }) as never;
const criterion = 'RTU-CACHE-LRU 시뮬 green';

describe('the kit: an infra verdict is no measurement', () => {
  test('tonight\'s shape — infra-error on both engines, seed 1 → missing with infra (never «regression»)', () => {
    const r = assessSimEvidence({ cellId: 'REMOTE-CHILD-TEST-UNIVERSE', criterion, e4Line: null, prs }, { summaries: [run(1, [rec('infra-error', 'legacy', 1), rec('infra-error', 'graph', 1)])], index, sourceAt });
    expect(r.need).toBe('missing');
    if (r.need !== 'missing') return;
    expect(r.why).toBe('시뮬 인프라 오류(측정 없음) — 장면 RTU-CACHE-LRU 인프라 오류 2 (infra-error@legacy·s1 infra-error@graph·s1) — 측정 없음 · 회귀 아님');
    expect(r.infra).toEqual({ scenes: ['RTU-CACHE-LRU'], records: 2 });
    expect(r.runs?.scenes).toEqual([{ world: 'worker', scene: 'RTU-CACHE-LRU' }]);
  });
  test('a retry elsewhere that passes 5 seeds × 2 engines → met, the old infra records set aside', () => {
    const good = [1, 2, 3, 4, 5].map(s => run(s, [rec('pass', 'legacy', s), rec('pass', 'graph', s)]));
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: [run(1, [rec('infra-error', 'legacy', 1), rec('infra-error', 'graph', 1)]), ...good], index, sourceAt });
    expect(r.need).toBe('met');
  });
  test('a real regression next to an infra record stays a plain gap (no infra flag)', () => {
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: [run(1, [rec('regression', 'legacy', 1), rec('infra-error', 'graph', 1)])], index, sourceAt });
    expect(r.need === 'missing' && r.why).toBe('시뮬 영수 미충족 — 장면 RTU-CACHE-LRU regression 1 (regression@legacy·s1)');
    expect(r.need === 'missing' && r.infra).toBeUndefined();
  });
  test('a partial receipt: a real seed gap beside an UNRELATED infra record is refused (no infra flag)', () => {
    // seeds 1·2 pass on both engines, seed 3 infra on legacy only → 3 of 5 seeds even counting it: seeds 4·5 were never measured
    const rows = [run(1, [rec('pass', 'legacy', 1), rec('pass', 'graph', 1)]), run(2, [rec('pass', 'legacy', 2), rec('pass', 'graph', 2)]), run(3, [rec('infra-error', 'legacy', 3)])];
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: rows, index, sourceAt });
    expect(r.need === 'missing' && r.why).toBe('시뮬 영수 미충족 — 장면 RTU-CACHE-LRU 시드 2/5 · 인프라 오류 1 측정 없음(빈 자리 밖)');
    expect(r.need === 'missing' && r.infra).toBeUndefined();
  });
  test('a partial receipt whose ONLY missing seed is the infra one → infra (retry, not refusal)', () => {
    const rows = [1, 2, 3, 4].map(sd => run(sd, [rec('pass', 'legacy', sd), rec('pass', 'graph', sd)]));
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: [...rows, run(5, [rec('infra-error', 'legacy', 5), rec('infra-error', 'graph', 5)])], index, sourceAt });
    expect(r.need === 'missing' && r.why).toBe('시뮬 인프라 오류(측정 없음) — 장면 RTU-CACHE-LRU 시드 4/5 · 인프라 오류 2 측정 없음');
    expect(r.need === 'missing' && r.infra).toEqual({ scenes: ['RTU-CACHE-LRU'], records: 2 });
  });
  test('slot level: s1–4 pass on both engines, s5 infra on graph only → s5@legacy was never measured → refused', () => {
    const rows = [1, 2, 3, 4].map(sd => run(sd, [rec('pass', 'legacy', sd), rec('pass', 'graph', sd)]));
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: [...rows, run(5, [rec('infra-error', 'graph', 5)])], index, sourceAt });
    expect(r.need === 'missing' && r.why).toBe('시뮬 영수 미충족 — 장면 RTU-CACHE-LRU 시드 4/5 · 인프라 오류 1 측정 없음(빈 자리 밖)');
    expect(r.need === 'missing' && r.infra).toBeUndefined();
  });
  test('slot level: s1–3 pass both, s4 legacy only, s5 infra on both → s4@graph is a real hole → refused', () => {
    const rows = [1, 2, 3].map(sd => run(sd, [rec('pass', 'legacy', sd), rec('pass', 'graph', sd)]));
    const r = assessSimEvidence({ cellId: 'C', criterion, e4Line: null, prs }, { summaries: [...rows, run(4, [rec('pass', 'legacy', 4)]), run(5, [rec('infra-error', 'legacy', 5), rec('infra-error', 'graph', 5)])], index, sourceAt });
    expect(r.need === 'missing' && r.why).toBe('시뮬 영수 미충족 — 장면 RTU-CACHE-LRU 시드 4/5 · 인프라 오류 2 측정 없음(빈 자리 밖)');
    expect(r.need === 'missing' && r.infra).toBeUndefined();
  });
  test('the YAML carries the knob (judging.yaml sim_evidence.infra)', () => {
    expect(loadSimEvidencePolicy().infra).toEqual({ verdicts: ['infra-error'], retryMax: 2, cardTo: 'GUARDIAN' });
  });
});

describe('the butler: retry on another host, then ONE infra card — no refusal, no door, no owner mail', () => {
  test('tick 1 retries away from gcp3 · tick 2 retries again · tick 3 raises one card · cases hold no sign-refused / door-block', async () => {
    const dir = tmp('tick');
    let nowMs = Date.UTC(2026, 11, 4, 23, 0);
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(dir, 'gate-desk'), () => nowMs);
    const cell: CellIn & { status: string; evidence: string } = {
      id: 'REMOTE-CHILD-TEST-UNIVERSE', title: 'REMOTE-CHILD-TEST-UNIVERSE', doneCriterion: criterion, status: 'yellow', owner: 'TC',
      evidence: '#42529 merged', updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC',
    };
    const fact: PrFacts = { pr: 42529, merged: true, landedHead: H, files: ['src/x.ts'], securityFindings: [],
      receipt: { head: H, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 },
      binding: { declared: ['REMOTE-CHILD-TEST-UNIVERSE'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
    const prFacts = new Map<number, PrFacts>([[42529, fact]]);
    const mem = fileMemory(join(dir, 'mem'));
    const posted: Array<{ key: string; to: string; body: string }> = [];
    const bodies: string[] = [];
    let said = 'the progress bar is missing';
    const desk: DeskPort = {
      sceneBodies: () => bodies,
      submit: (kind, params) => { const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, nowMs); return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt }; },
      collect: () => collect(store, 'JUDGE-BUTLER'),
    };
    const ports = {
      memory: mem, merged: new Set([42529]),
      sign: () => { throw new Error('must not sign'); },
      readCell: (id: string) => (id === cell.id ? { ...cell } : null),
      freshFacts: () => new Map(prFacts),
      simSourceAt: sourceAt,
      simSummaries: () => [run(1, [{ ...rec('infra-error', 'legacy', 1), diffFirstLine: said as never }, { ...rec('infra-error', 'graph', 1), diffFirstLine: said as never }])],
      expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
      post: (key: string, to: string, body: string) => { posted.push({ key, to, body }); return posted.length; },
      desk,
    } as unknown as ButlerPorts;
    const view = (): ButlerView => ({ now: new Date(nowMs), version: '0.4.6', build: 'e'.repeat(40), cells: [{ ...cell }], prFacts: new Map(prFacts), holds: [], blocks: [], hands: [] });
    // the first run of the scene ran on gcp3 and its runner failed (done rc 1)
    const first = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'worker', scene: 'RTU-CACHE-LRU', pr: '42529', head: H, cell: cell.id } }, nowMs);
    dispatchOnce(store, kinds, { nowMs, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: 'gcp3', free: 1, tags: USERNS }] });
    finish(store, first.job.key, 1, { rc: 1, outTail: 'network-zero simulation requires a usable Linux unshare -rn or bwrap --unshare-net' }, nowMs);

    const t1 = await runTick(view(), ports);
    expect(t1.notSigned.map(x => x.why.split(' · ').pop())).toEqual(['인프라 재시도 1/2']);
    const j1 = store.read(first.job.key)!;
    expect([j1.status, j1.params.infra_retry, j1.params.avoid_hosts]).toEqual(['queued', '1', 'gcp3']);
    // the desk sends it to aws2, not gcp3 (both have room)
    const d1 = dispatchOnce(store, kinds, { nowMs, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 2, room: () => [{ host: 'gcp3', free: 2, tags: USERNS }, { host: 'aws2', free: 1, tags: USERNS }] });
    expect(d1.launched.map(l => l.host)).toEqual(['aws2']);
    finish(store, first.job.key, store.read(first.job.key)!.attempt, { rc: 1, outTail: 'infra again' }, nowMs);

    nowMs += 120_000;
    const t2 = await runTick(view(), ports);
    expect(t2.notSigned.map(x => x.why.split(' · ').pop())).toEqual(['인프라 재시도 2/2']);
    expect(store.read(first.job.key)!.params.avoid_hosts).toBe('gcp3,aws2');
    // the last retry is still queued: a tick now sends NO card — it waits for that run's result
    nowMs += 60_000;
    const tWait = await runTick(view(), ports);
    expect(tWait.notSigned.map(x => x.why.split(' · ').pop())).toEqual(['인프라 재시도 2/2 결과 대기']);
    expect(posted).toEqual([]);
    dispatchOnce(store, kinds, { nowMs, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 3, room: () => [{ host: 'mbp', free: 1, tags: USERNS }] });
    finish(store, first.job.key, store.read(first.job.key)!.attempt, { rc: 1, outTail: 'infra third' }, nowMs);

    nowMs += 120_000;
    const t3 = await runTick(view(), ports);
    expect(t3.notSigned.map(x => x.why.split(' · ').pop())).toEqual(['인프라 재시도 2/2 소진 → GUARDIAN 인프라 카드']);
    nowMs += 120_000;
    await runTick(view(), ports); // a fourth tick: the card is not sent twice
    expect(posted.map(p => `${p.to}|${p.key}`)).toEqual([`GUARDIAN|sim-infra-card:REMOTE-CHILD-TEST-UNIVERSE:${H.slice(0, 12)}`]);
    expect(posted[0]!.body.includes('gcp3·aws2·mbp')).toBe(true);
    const kindsSeen = readFileSync(join(mem.root, 'cases.jsonl'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { kind: string }).kind);
    expect(kindsSeen.filter(k => k === 'sign-refused' || k === 'door-block')).toEqual([]);
    expect(kindsSeen.filter(k => k === 'sim-infra-retry' || k === 'infra-card')).toEqual(['sim-infra-retry', 'sim-infra-retry', 'infra-card']);
    bodies.push('replacement');
    nowMs += 60_000;
    const recovered = await runTick(view(), ports);
    expect(recovered.signRefused).toEqual([]);
    expect(store.read(first.job.key)).toMatchObject({ status: 'queued', params: { infra_retry: '1' } });

    // SIM-INFRA-SAME-WORDS-NOT-HOST: the second cycle says the same words on two more hosts. Another new host starts no third cycle.
    const fail = () => finish(store, first.job.key, store.read(first.job.key)!.attempt, { rc: 1, outTail: 'again' }, nowMs);
    const go = (host: string) => { dispatchOnce(store, kinds, { nowMs, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 4, room: () => [{ host, free: 1, tags: USERNS }] }); fail(); nowMs += 120_000; };
    go('replacement'); await runTick(view(), ports); go('spot-2'); await runTick(view(), ports);
    bodies.push('spot-3'); nowMs += 60_000;
    const stopped = await runTick(view(), ports);
    expect(store.read(first.job.key)!.status).toBe('done');
    expect(stopped.notSigned.map(x => x.why.split(' · ').slice(-2).join(' · '))).toEqual(['the same failure on every host, so no more runs: «the progress bar is missing» · repair the scene']);
    said = 'the runner has no network isolation'; // other words: this is not the failure that was seen on every host
    nowMs += 60_000;
    await runTick(view(), ports);
    expect(store.read(first.job.key)).toMatchObject({ status: 'queued', params: { infra_retry: '1' } });
  });

  test('two scenes: one retry collected, the other still in flight → no card until BOTH results are in', async () => {
    const dir = tmp('two');
    let nowMs = Date.UTC(2026, 11, 5, 1, 0);
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(dir, 'gate-desk'), () => nowMs);
    const idx2 = 'RTU-CACHE-LRU · RTU-DIRTY-PATCH 시뮬 green';
    const cell = { id: 'TWO-SCENES', title: 'TWO-SCENES', doneCriterion: idx2, status: 'yellow', owner: 'TC', evidence: '#42529 merged', updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
    const fact = { pr: 42529, merged: true, landedHead: H, files: ['src/x.ts'], securityFindings: [],
      receipt: { head: H, dir: '/r', focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 },
      binding: { declared: ['TWO-SCENES'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
    const infra2 = (scene: string) => ({ runId: `42529-${H.slice(0, 12)}-s1-${scene}`, summary: { scenarios: [{ ...rec('infra-error', 'legacy', 1), scenario: scene }, { ...rec('infra-error', 'graph', 1), scenario: scene }] } }) as never;
    const mem = fileMemory(join(dir, 'mem'));
    const posted: string[] = [];
    const desk: DeskPort = {
      submit: (kind, params) => { const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, nowMs); return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt }; },
      collect: () => collect(store, 'JUDGE-BUTLER'),
    };
    const ports = { memory: mem, merged: new Set([42529]), sign: () => { throw new Error('must not sign'); }, readCell: () => ({ ...cell }), freshFacts: () => new Map([[42529, fact]]),
      simSourceAt: sourceAt,
      simSummaries: () => [infra2('RTU-CACHE-LRU'), infra2('RTU-DIRTY-PATCH')], expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
      post: (key: string) => { posted.push(key); return posted.length; }, desk } as unknown as ButlerPorts;
    const view = (): ButlerView => ({ now: new Date(nowMs), version: '0.4.6', build: 'e'.repeat(40), cells: [{ ...cell }], prFacts: new Map([[42529, fact]]), holds: [], blocks: [], hands: [] });
    const runAll = (only?: string) => { // dispatch every queued job and end it rc 1 (only = end just this scene's job)
      dispatchOnce(store, kinds, { nowMs, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 9, room: () => [{ host: 'aws2', free: 4, tags: USERNS }] });
      for (const j of store.list()) if (j.status === 'running' && (!only || j.params.scene === only)) finish(store, j.key, j.attempt, { rc: 1, outTail: 'infra' }, nowMs);
    };
    for (const sc of ['RTU-CACHE-LRU', 'RTU-DIRTY-PATCH']) submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'worker', scene: sc, pr: '42529', head: H, cell: cell.id } }, nowMs);
    runAll();
    await runTick(view(), ports); runAll(); nowMs += 60_000;           // retry 1 of both, both end
    await runTick(view(), ports); nowMs += 60_000;                     // retry 2 of both submitted
    runAll('RTU-CACHE-LRU'); nowMs += 60_000;                          // only one of them ends
    const t = await runTick(view(), ports);
    expect(t.notSigned.map(x => x.why.split(' · ').pop())).toEqual(['인프라 재시도 2/2 결과 대기']);
    expect(posted).toEqual([]);
    runAll(); nowMs += 60_000;                                         // the other ends too
    await runTick(view(), ports);
    expect(posted).toEqual([`sim-infra-card:TWO-SCENES:${H.slice(0, 12)}`]);
  });

  test('a planned cell gone from the ledger is skipped before judging — no «cell gone» refusal case', async () => {
    const dir = tmp('gone');
    const mem = fileMemory(join(dir, 'mem'));
    const cell = { id: 'GONE-1', title: 'GONE-1', doneCriterion: 'x', status: 'yellow', owner: 'TC', evidence: '#42001 merged', updatedAt: '2026-12-04T00:00:00.000Z', updatedBy: 'TC' };
    const fact = { pr: 42001, merged: true, landedHead: H, files: ['a.ts'], securityFindings: [], receipt: { head: H, dir: '/r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 },
      binding: { declared: ['GONE-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } } as PrFacts;
    const ports = { memory: mem, merged: new Set([42001]), sign: () => { throw new Error('no'); }, readCell: () => null, freshFacts: () => new Map([[42001, fact]]),
      expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null } as unknown as ButlerPorts;
    const r = await runTick({ now: new Date(Date.UTC(2026, 11, 4)), version: '0.4.6', build: 'e'.repeat(40), cells: [cell], prFacts: new Map([[42001, fact]]), holds: [], blocks: [], hands: [] }, ports);
    expect(r.gone).toEqual(['GONE-1']);
    expect(r.signRefused).toEqual([]);
  });
});

describe('the judge JSON: one repair turn, then «judge-unmeasured» — never a refusal', () => {
  test('a broken answer repaired once parses (2 calls)', async () => {
    let calls = 0;
    const v = await parseJudgeJson('{"approved" true, "reason": "x"}', async () => { calls++; return '{"approved": true, "reason": "x"}'; }, 'review');
    expect(v).toEqual({ approved: true, reason: 'x' });
    expect(calls).toBe(1);
  });
  test('a fenced answer parses with no LLM call', async () => {
    const v = await parseJudgeJson('```json\n{"a":1}\n```', async () => { throw new Error('no call expected'); }, 'x');
    expect(v).toEqual({ a: 1 });
  });
  test('still broken after the repair → throws judge-unmeasured', async () => {
    await expect(parseJudgeJson('{bad', async () => '{still bad', 'judgment')).rejects.toThrow('judge-unmeasured: judgment JSON unparseable after one repair');
  });
  test('the sign decision: a judge-unmeasured judgment signs on the baseline with one line (not a refusal)', async () => {
    const d = await assessCriterionForSign({ cellId: 'C', criterion: 'A works.', evidence: [{ id: 'PR-1', text: '{}' }] }, {
      decompose: async () => ({ trusted: true, requirements: [{ id: 'criterion-1', text: 'A works.', classification: 'must' }] }),
      judge: async () => ({ trusted: false, status: 'yellow', card: { to: 'JUD', reason: 'judging unavailable or malformed: judge-unmeasured: judgment JSON unparseable after one repair (x)' } }),
    });
    expect(d.sign).toBe(true);
    expect(d.sign && d.notes.map(n => n.reason)).toEqual(['judge_unmeasured']);
  });
});

describe('the rights run cwd (#298506 rc 128 «not a git repository»)', () => {
  test('the coordinator profile names the HQ repository as the run cwd', () => {
    expect(loadProfile('coordinator').cwd).toBe('{hq-repo}');
  });
});
