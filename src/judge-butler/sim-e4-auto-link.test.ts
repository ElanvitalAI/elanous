import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectChecklistEvidenceStages } from '../cli/release-checklist-read-cli.js';
import { collect, dispatchOnce, fileDeskStore, finish, submit } from '../kit/gate-desk/index.js';
import { loadJobKinds } from '../kit/gate-desk/live.js';
import { currentSimE4Receipts, loadSimEvidencePolicy, parseSimE4Receipt, passingSimSeed, simE4Receipt } from '../kit/requirement-judge/sim-evidence.js';
import { runTick, type ButlerPorts } from './body.js';
import { linkedSimEvidence, passedSceneRuns } from '../kit/requirement-judge/sim-link.js';
import { simEvidenceLine, type CellIn, type PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';

const head = '123456789abc' + 'a'.repeat(28);
const staleHead = '123456789abc' + 'b'.repeat(28);
const pr = 40700;
const cell = { id: 'SIM-EVENT', title: 'Synthetic event', status: 'green' as const, evidence: 'PR #40700', doneCriterion: 'JB-CRIT-EMPTY green' };
const facts: PrFacts = { pr, merged: true, landedHead: head, ledgerHead: head, receipt: null, files: [], securityFindings: [],
  binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } };
const factMap = (patch: Partial<PrFacts> = {}) => new Map([[pr, { ...facts, ...patch }]]);
const version = '0.4.5';
const now = new Date('2026-12-07T00:00:00Z');
const params = { cell: cell.id, version, pr: String(pr), head, scene: 'JB-CRIT-EMPTY', world: 'supervisors' };
const root = () => mkdtempSync(join(tmpdir(), 'sim-e4-'));
const desk = () => {
  const store = fileDeskStore(root());
  const queue = (patch: Partial<typeof params> = {}) => submit(store, loadJobKinds(), { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { ...params, ...patch } }, 0).job;
  const complete = (job = queue(), rc = 0, simHead = head) => {
    store.write({ ...job, status: 'running' });
    return finish(store, job.key, job.attempt, { rc, simHead }, 1)!;
  };
  return { queue, complete, store };
};

test('one seed requires an exact source head, both engines, and passing records from the requested scenario', () => {
  const spec = { runId: '40700-123456789abc-s1-JB-CRIT-EMPTY', head, seed: 1, world: params.world, scene: params.scene };
  const scenarios = ['legacy', 'graph'].map(engine => ({ engine, world: spec.world, scenario: spec.scene, seed: 1, verdict: 'pass' }));
  const summary = { schema: 'sim-world.summary/1', runId: spec.runId, sourceHead: head, seed: 1, ok: true, scenarios };
  const check = (patch = {}) => passingSimSeed(JSON.stringify({ ...summary, ...patch }), spec, loadSimEvidencePolicy());
  expect(check()).toBe(true);
  expect(check({ sourceHead: staleHead })).toBe(false);
  expect(check({ runId: '40701-123456789abc-s1-JB-CRIT-EMPTY' })).toBe(false);
  expect(check({ ok: false })).toBe(false);
  expect(check({ scenarios: [scenarios[0], scenarios[0]] })).toBe(false);
  expect(check({ scenarios: [scenarios[0], { ...scenarios[1], verdict: 'regression' }] })).toBe(false);
  expect(check({ scenarios: [scenarios[0], { ...scenarios[1], scenario: 'OTHER' }] })).toBe(false);
});

test('Gate Desk completion auto-links E4 on the original cell, survives another tick and verifies through checklist evidence', async () => {
  const { queue, complete, store } = desk();
  const job = complete();
  expect(queue({ cell: 'OTHER' }).key).not.toBe(job.key);
  expect(queue({ version: '0.4.6' }).key).not.toBe(job.key);
  let saved: CellIn = cell;
  let writes = 0;
  // the live port: the next desk-backed line not yet on the cell (every required scene gets linked · null once all are on it)
  const line = (c: CellIn, f: Parameters<typeof linkedSimEvidence>[2] = factMap()) => linkedSimEvidence(c, version, f, store.list()).find(l => !(c.evidence ?? '').split('\n').includes(l)) ?? null;
  const memory = fileMemory(root());
  memory.setLevel('live', 'JUD', 'test');
  const ports: ButlerPorts = {
    memory, merged: new Set([pr]), sign: () => { throw new Error('already green'); },
    freshFacts: () => factMap(), readCell: () => {
      const candidate = linkedSimEvidence(saved, version, factMap(), store.list())[0];
      return candidate && saved.evidence?.includes(candidate) ? { ...saved, verifiedSimE4: candidate } : saved;
    },
    simLinks: { cells: () => [cell.id], line, append: (snapshot, evidence) => {
      expect(snapshot.evidence).toBe(saved.evidence);
      saved = { ...saved, evidence: saved.evidence + '\n' + evidence };
      writes++;
    } },
    post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
  };
  const tick = () => runTick({ now, version, cells: [ports.readCell(cell.id)!], prFacts: factMap(), holds: [], blocks: [], hands: [] }, ports);
  await tick();
  await tick();
  const expected = `E4 sim receipt — ${job.key}/1 · 칸 SIM-EVENT · 판 0.4.5 · pr=40700 · head=${head} · supervisors/JB-CRIT-EMPTY · rc 0`;
  expect(writes).toBe(1);
  expect(saved.evidence).toBe('PR #40700\n' + expected);
  expect(simEvidenceLine(saved)).toBeNull();
  expect(simEvidenceLine(ports.readCell(cell.id)!)).toBe(expected);
  const stage = (item: CellIn = { ...cell, evidence: saved.evidence ?? '' }, merged: string = 'MERGED', prHead = head, withDesk = true, binding: PrFacts['binding'] = facts.binding) =>
    collectChecklistEvidenceStages({ updatedAt: '2026-12-07T00:00:00.000Z', updatedBy: 'test', title: cell.title, ...item, status: item.status as 'green' }, (_cmd, args) => ({
      status: args.some(a => a.startsWith('state,headRefOid')) ? 0 : 1,
      stdout: JSON.stringify({ state: merged, headRefOid: prHead, title: '', body: '', headRefName: '' }),
      stderr: '',
    }), undefined, { version, job: key => withDesk ? store.read(key) : null, binding: () => binding }).find(s => s.id === 'E4')?.state;
  expect(stage()).toBe('observed');
  expect(stage(undefined, 'OPEN')).toBe('missing');
  expect(stage(undefined, 'MERGED', staleHead)).toBe('missing');
  expect(stage(undefined, 'MERGED', head, false)).toBe('missing');
  expect(stage({ ...cell, id: 'OTHER', evidence: saved.evidence ?? '' })).toBe('missing');
  expect(stage({ ...cell, evidence: expected })).toBe('missing');
  // changed-criterion-stale-e4: the receipt is re-verified against the CURRENT criterion and PR-cell binding
  expect(stage({ ...cell, evidence: saved.evidence ?? '', doneCriterion: 'no scene named any more' })).toBe('missing');
  expect(stage(undefined, 'MERGED', head, true, null)).toBe('missing');
  expect(stage(undefined, 'MERGED', head, true, { ...facts.binding!, declared: ['OTHER'], selfDeclared: false })).toBe('missing');
}, 20_000); // real file desk + two full ticks — over bun's 5 s default under a loaded runner

test('collector rejects missing, failed, mismatched, or merely asserted receipts', () => {
  const { queue, complete } = desk();
  const found = (job = complete(), patch?: Partial<PrFacts>, c = cell) => linkedSimEvidence(c, version, factMap(patch), [job]);
  expect(found()).toHaveLength(1);
  expect(found(queue({ version: '0.4.6' }))).toEqual([]);
  expect(found(complete(queue({ version: '0.4.6' })))).toEqual([]);
  expect(found(complete(queue(), 1))).toEqual([]);
  expect(found(complete(queue(), 0, staleHead))).toEqual([]);
  expect(found(complete(queue({ head: staleHead }), 0, staleHead))).toEqual([]);
  expect(found(complete(queue({ pr: '40701' })))).toEqual([]);
  expect(found(complete(queue({ cell: 'OTHER' })))).toEqual([]);
  expect(found(complete(queue({ scene: 'OTHER' })))).toEqual([]);
  expect(found(complete(), { merged: false })).toEqual([]);
  expect(found(complete(), { ledgerHead: undefined })).toEqual([]);
  expect(found(complete(), { binding: null })).toEqual([]);
  expect(found(complete(), {}, { ...cell, evidence: 'PR #40701' })).toEqual([]);
  expect(found({ ...complete(), result: { rc: 0 } })).toEqual([]);
});

test('existing green cell without a desk-backed E4 receipt gets a pinned, version-scoped run (unscoped job or summary only)', async () => {
  const { store, complete, queue } = desk();
  const unscoped = complete(queue({ version: undefined as unknown as string }));
  expect(unscoped.params.version).toBeUndefined();
  const submitted: Array<Readonly<Record<string, string>>> = [];
  const memory = fileMemory(root());
  memory.setLevel('live', 'JUD', 'test');
  const ports: ButlerPorts = {
    memory, merged: new Set([pr]), sign: () => { throw new Error('already green'); },
    freshFacts: () => factMap(), readCell: () => cell,
    simLinks: { cells: () => [], line: () => null, append: () => { throw new Error('nothing to link'); } },
    desk: { submit: (_kind, p) => { submitted.push(p); return { key: 'sim-scene-0000000000000000', status: 'queued', reused: false, requeued: false, attempt: 1 }; }, collect: () => [] },
    post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
  };
  await runTick({ now, version, cells: [cell], prFacts: factMap(), holds: [], blocks: [], hands: [] }, ports);
  expect(submitted).toEqual([{ world: 'supervisors', scene: 'JB-CRIT-EMPTY', pr: String(pr), head, cell: cell.id, version }]);
  expect(linkedSimEvidence(cell, version, factMap(), store.list())).toEqual([]);
  // an unbound PR is not re-run
  submitted.length = 0;
  await runTick({ now, version, cells: [{ ...cell, id: 'OTHER' }], prFacts: factMap(), holds: [], blocks: [], hands: [] }, { ...ports, freshFacts: () => factMap({ binding: null }) });
  expect(submitted).toEqual([]);
});

test('green re-run skips only on a receipt verified for the CURRENT cell — changed head, damaged line, bare prefix or another cell re-run', async () => {
  const { complete, queue, store } = desk();
  const line = simE4Receipt(complete(queue()), { cell: cell.id, version, pr, head })!;
  expect(parseSimE4Receipt(line)).toMatchObject({ cell: cell.id, version, pr, head, world: 'supervisors', scene: 'JB-CRIT-EMPTY' });
  const tick = async (evidence: string, f = factMap()) => {
    const submitted: Array<Readonly<Record<string, string>>> = [];
    const memory = fileMemory(root());
    memory.setLevel('live', 'JUD', 'test');
    const c = { ...cell, evidence };
    const ports: ButlerPorts = {
      memory, merged: new Set([pr]), sign: () => { throw new Error('already green'); },
      freshFacts: () => f, readCell: () => c,
      simLinks: { cells: () => [], line: () => null, append: () => { throw new Error('nothing to link'); }, lines: (x, ff) => linkedSimEvidence(x, version, ff, store.list()) },
      desk: { submit: (_kind, p) => { submitted.push(p); return { key: 'sim-scene-0000000000000000', status: 'queued', reused: false, requeued: false, attempt: 1 }; }, collect: () => [] },
      post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
    };
    await runTick({ now, version, cells: [c], prFacts: f, holds: [], blocks: [], hands: [] }, ports);
    return submitted;
  };
  // matching verified receipt (cell · version · current landed head · scene) → skip
  expect(await tick(`PR #40700\n${line}`)).toEqual([]);
  // the PR's landed head changed → the old-head receipt is not current → a pinned run on the new head
  const moved = factMap({ landedHead: staleHead, ledgerHead: staleHead });
  expect(await tick(`PR #40700\n${line}`, moved)).toEqual([{ world: 'supervisors', scene: 'JB-CRIT-EMPTY', pr: String(pr), head: staleHead, cell: cell.id, version }]);
  // damaged / truncated line, bare prefix, another cell's or another version's receipt → not verified → re-run
  const rerun = [{ world: 'supervisors', scene: 'JB-CRIT-EMPTY', pr: String(pr), head, cell: cell.id, version }];
  for (const bad of ['E4 sim receipt — x', line.slice(0, -6), line.replace(`head=${head}`, 'head=zz'), line.replace(`칸 ${cell.id}`, '칸 OTHER'), line.replace(`판 ${version}`, '판 0.4.4')]) {
    expect(parseSimE4Receipt(bad) === null || !currentSimE4Receipts(bad, { cell: cell.id, version, prs: [{ pr, head }], scenes: [{ world: 'supervisors', scene: 'JB-CRIT-EMPTY' }] })).toBe(true);
    expect(await tick(`PR #40700\n${bad}`)).toEqual(rerun);
  }
  // forged: well-formed and correctly scoped, but no Gate Desk job behind it (or its job was gc'd) → not a receipt → re-run
  const forged = line.replace(/sim-scene-[a-f0-9]{16}/u, 'sim-scene-' + 'f'.repeat(16));
  expect(currentSimE4Receipts(forged, { cell: cell.id, version, prs: [{ pr, head }], scenes: [{ world: 'supervisors', scene: 'JB-CRIT-EMPTY' }] })).toBe(true);
  expect(await tick(`PR #40700\n${forged}`)).toEqual(rerun);
});

test('a passed scene run counts for its cell after the desk has archived it', () => {
  const store = fileDeskStore(root());
  const kinds = loadJobKinds();
  const run = (h: string, at: number) => {
    const job = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { ...params, head: h } }, at).job;
    store.write({ ...job, status: 'running' });
    return finish(store, job.key, job.attempt, { rc: 0, simHead: h }, at)!;
  };
  const old = run(staleHead, 1_000);
  const cur = run(head, 2_000);
  const other = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { ...params, cell: 'OTHER' } }, 3_000).job;
  store.write({ ...other, status: 'running' });
  finish(store, other.key, other.attempt, { rc: 0, simHead: head }, 3_000);
  collect(store, 'JUDGE-BUTLER');
  dispatchOnce(store, kinds, { nowMs: 10 * 24 * 3_600_000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7, room: () => [], registryHosts: () => new Set<string>() });
  expect(store.list()).toEqual([]);
  const runs = passedSceneRuns(store, store.list(), 'JUDGE-BUTLER', version);
  expect(runs.get('OTHER')!.map(j => j.key)).toEqual([other.key]);
  // The run at the landed head is the proof; the one at an older head is not.
  expect(linkedSimEvidence(cell, version, factMap(), runs.get(cell.id)!).map(line => parseSimE4Receipt(line)!.key)).toEqual([cur.key]);
  expect(runs.get(cell.id)!.map(j => j.key)).toContain(old.key);
  // Another version, another requester: nothing. A run that was asked for again counts as it stands now.
  expect(passedSceneRuns(store, [], 'JUDGE-BUTLER', '0.4.6').size).toBe(0);
  expect(passedSceneRuns(store, [], 'OP', version).size).toBe(0);
  expect(passedSceneRuns(store, [{ ...cur, status: 'queued' }], 'JUDGE-BUTLER', version).get(cell.id)!.map(j => j.key)).toEqual([old.key]);
});
