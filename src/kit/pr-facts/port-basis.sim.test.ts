import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectPrFacts } from '../../judge-butler/collector.js';
import { fileDeskStore, parseJobKinds } from '../gate-desk/index.js';
import { createPrFactsPort } from './port.js';
import { makeInputFp, writeEnvelope } from './envelope.js';

setDefaultTimeout(30_000);

// Obsolete-expectation rationale (PR-FACTS-DEDUPE-MAIN-INDEPENDENT, #46090 / 3d7b42bf5c; see also port-supersede.test.ts #59243):
// `graphs/policies/job-kinds.yaml` (`dedupe: [pr, head, old, policy]`) and `prFactsJobParams` in `envelope.ts` intentionally
// removed `main` and `build` from the queued job's dedupe key so main movement no longer cancels and re-queues every open PR.
// Consequently, the old queued-job assertions (expecting 11 queued/cancelled jobs per overlapped PR or `params.main === sha(2)`
// on a queued job) are obsolete. Stale old-main facts are prevented at read time instead: `createPrFactsPort` refuses any
// completed old-main envelope on overlap, unknown (`null`), unreadable (throw), or missing `overlap` port (`stale:local-read`,
// returning `undefined`), causing `collectPrFacts` to fall back to local remeasurement (`ownChange`) on the current main.
// A queued job has a main-independent key, so it cannot be superseded by another main.
// Once it completes, stale results must instead fall back to local collection; see the regression below.
// PR-FACTS-DEDUPE-MAIN-INDEPENDENT: main moves 10 times and a rail installs a new build on every move.
// The queued job identity follows the PR, head, old, and judging policy rather than the moving execution main.
const sha = (n: number) => n.toString(16).padStart(40, '0');
test('main moves 10× with a new build each time: every PR keeps its queued facts job', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const overlapped = new Set([31, 32, 33]);
    const head = (pr: number) => sha(0x10000 + pr);
    let main = sha(1); let build = sha(0x900);
    const asked: string[] = [];
    const port = createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build, main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {},
      overlap: (pr, _h, from, to) => { asked.push(`${pr}:${from.slice(-2)}..${to.slice(-2)}`); return overlapped.has(pr); },
    });
    const sweep = () => { for (let pr = 1; pr <= 33; pr++) port(pr, head(pr), null, false); };
    sweep();
    for (let move = 2; move <= 11; move++) { main = sha(move); build = sha(0x900 + move); sweep(); }
    const jobs = (pr: number) => store.list().filter(j => j.kind === 'pr-facts' && j.params.pr === String(pr));
    for (let pr = 1; pr <= 33; pr++) {
      expect(jobs(pr)).toHaveLength(1);                         // one stable identity
      expect(jobs(pr)[0]!.status).toBe('queued');               // no cancellation on a main move
      expect(jobs(pr)[0]!.params.main).toBe('0000000000000000000000000000000000000001');
    }
    expect(store.list().filter(j => j.status === 'cancelled')).toHaveLength(0);
    expect(asked).toHaveLength(330);                            // 33 PRs × 10 main moves are checked without requeue
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('completed old-main facts are refused on overlap or unknown, but reused when disjoint', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-completed-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const input = { pr: 42, head: sha(0x1002a), old: null, policyHash: 'f'.repeat(64), build: sha(0x900), main: sha(1) };
    const logs: string[] = [];
    let main = sha(1);
    const make = (overlap?: () => boolean | null) => createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: input.policyHash, build: input.build, main }),
      desk: () => ({ store, kinds }), by: 'test', prefetchMax: 999, log: outcome => logs.push(outcome),
      ...(overlap ? { overlap } : {}),
    });
    make()(42, input.head, null, false);
    const job = store.list()[0]!;
    store.write({ ...job, status: 'done', attempt: 1, host: 'worker', result: { rc: 0 } });
    const result = { ownChangeOk: true, ownScenes: ['old-scene'], diffScenes: [] };
    writeEnvelope(join(root, 'home'), { ...input, schema: 1, kind: 'pr-facts', jobKey: job.key,
      attempt: 1, host: 'worker', inputFp: makeInputFp(input), result, reasons: ['measured'], at: '2026-12-08T00:00:00Z' });
    main = sha(2);
    for (const overlap of [() => true, () => null, () => { throw new Error('unreadable'); }, undefined]) {
      logs.length = 0;
      const port = make(overlap);
      expect(port(42, input.head, null, false)).toBeUndefined();
      expect(logs).toContain('stale:local-read');
      expect(port(42, input.head, null, false)).toBeUndefined();
      expect(store.list()).toHaveLength(1);
    }
    logs.length = 0;
    expect(make(() => false)(42, input.head, null, false)).toEqual(result);
    expect(logs).toEqual(['basis:kept', 'hit']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no overlap port / unreadable overlap = keep the queued facts job on its existing main', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    let main = sha(1);
    const mk = (overlap?: () => boolean | null) => createPrFactsPort({ home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build: sha(0x900), main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {}, ...(overlap ? { overlap } : {}) });
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    main = sha(2);
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    for (const pr of ['1', '2']) {
      const q = store.list().filter(j => j.params.pr === pr && j.status === 'queued');
      expect(q.map(j => j.params.main)).toEqual(['0000000000000000000000000000000000000001']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('completed old-main facts refused on overlap or unknown trigger local remeasurement via collectPrFacts, while disjoint reuses envelope', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-collector-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const input = { pr: 42, head: sha(0x1002a), old: null, policyHash: 'f'.repeat(64), build: sha(0x900), main: sha(1) };
    const logs: string[] = [];
    let main = sha(1);
    const make = (overlap?: () => boolean | null) => createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: input.policyHash, build: input.build, main }),
      desk: () => ({ store, kinds }), by: 'test', prefetchMax: 999, log: outcome => logs.push(outcome),
      ...(overlap ? { overlap } : {}),
    });
    make()(42, input.head, null, false);
    const job = store.list()[0]!;
    store.write({ ...job, status: 'done', attempt: 1, host: 'worker', result: { rc: 0 } });
    writeEnvelope(join(root, 'home'), {
      ...input, schema: 1, kind: 'pr-facts', jobKey: job.key,
      attempt: 1, host: 'worker', inputFp: makeInputFp(input),
      result: { ownChangeOk: true, ownScenes: [], diffScenes: ['OLD-MAIN-SCENE'] },
      reasons: ['measured'], at: '2026-12-08T00:00:00Z',
    });
    main = sha(2);
    const currentDiff = 'diff --git a/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml b/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml\n'
      + '+  - id: CHILD-HARNESS-BG-SUBAGENT-WAIT\n+    module: src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts\n';
    let ownReads = 0;
    const collectWith = (idx: number, overlap?: () => boolean | null) => collectPrFacts([42], {
      merged: new Map([[42, sha(0x20000 + idx)]]),
      landedHead: () => input.head,
      cacheDir: join(root, `cache-${idx}`),
      prMeta: () => ({ head: input.head, files: ['x.ts'], title: 't', body: '칸: C', headRef: 'b' }),
      receipt: () => null,
      security: () => [],
      envelope: make(overlap),
      ownChange: () => { ownReads++; return currentDiff; },
    });
    const cases: Array<(() => boolean | null) | undefined> = [() => true, () => null, () => { throw new Error('unreadable'); }, undefined];
    for (let i = 0; i < cases.length; i++) {
      logs.length = 0;
      const before = ownReads;
      const facts = collectWith(i, cases[i]);
      expect(logs).toContain('stale:local-read');
      expect(ownReads).toBe(before + 1);
      expect(facts.get(42)?.diffScenes).toEqual(['CHILD-HARNESS-BG-SUBAGENT-WAIT']);
    }
    logs.length = 0;
    const beforeDisjoint = ownReads;
    const reused = collectWith(cases.length, () => false);
    expect(ownReads).toBe(beforeDisjoint);
    expect(reused.get(42)?.diffScenes).toEqual(['OLD-MAIN-SCENE']);
    expect(logs).toEqual(['basis:kept', 'hit']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// PR #59251 assertions are retained verbatim for the landing contract; main coverage above remains authoritative.
test('main moves 10× with a new build each time: all 33 PRs keep their queued jobs regardless of overlap', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const overlapped = new Set([31, 32, 33]);
    const head = (pr: number) => sha(0x10000 + pr);
    let main = sha(1); let build = sha(0x900);
    const asked: string[] = [];
    const port = createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build, main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {},
      overlap: (pr, _h, from, to) => { asked.push(`${pr}:${from.slice(-2)}..${to.slice(-2)}`); return overlapped.has(pr); },
    });
    const sweep = () => { for (let pr = 1; pr <= 33; pr++) port(pr, head(pr), null, false); };
    sweep();
    for (let move = 2; move <= 11; move++) { main = sha(move); build = sha(0x900 + move); sweep(); }
    const jobs = (pr: number) => store.list().filter(j => j.kind === 'pr-facts' && j.params.pr === String(pr));
    for (let pr = 1; pr <= 30; pr++) {
      expect(jobs(pr)).toHaveLength(1);                         // 0 re-submits
      expect(jobs(pr)[0]!.status).toBe('queued');               // 0 cancels
      expect(jobs(pr)[0]!.params.main).toBe(sha(1));            // measured on the first main · facts stand
    }
    for (const pr of overlapped) {
      expect(jobs(pr)).toHaveLength(1);
      expect(jobs(pr)[0]!.status).toBe('queued');
      expect(jobs(pr)[0]!.params.main).toBe(sha(1));
    }
    const cancelled = store.list().filter(j => j.status === 'cancelled').length;
    expect(cancelled).toBe(0);
    expect(asked.length).toBeGreaterThan(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no overlap port / unreadable overlap does not replace an already queued job on main movement', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-basis-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    let main = sha(1);
    const mk = (overlap?: () => boolean | null) => createPrFactsPort({ home: join(root, 'home'), inputs: () => ({ policyHash: 'f'.repeat(64), build: sha(0x900), main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 999, log: () => {}, ...(overlap ? { overlap } : {}) });
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    main = sha(2);
    mk()(1, sha(0x10001), null, false);
    mk(() => null)(2, sha(0x10002), null, false);
    for (const pr of ['1', '2']) {
      const q = store.list().filter(j => j.params.pr === pr && j.status === 'queued');
      expect(q.map(j => j.params.main)).toEqual([sha(1)]);
      expect(store.list().filter(j => j.params.pr === pr)).toHaveLength(1);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
