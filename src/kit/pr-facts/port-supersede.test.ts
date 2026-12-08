import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit, type DeskStore } from '../gate-desk/index.js';
import { createPrFactsPort } from './port.js';
import { prFactsJobParams } from './envelope.js';

// PR-FACTS-SUPERSEDE (12-08 17:1x live: 2003 queued pr-facts for 278 PRs — one per main move): a fresh submit cancels that PR's older
// still-queued jobs; other PRs and the new job stay queued.
const sha = (c: string) => c.repeat(40);
test('a new main ref supersedes the queued job of the same PR only', () => {
  const root = mkdtempSync(join(tmpdir(), 'prf-supersede-'));
  try {
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const port = (main: string) => createPrFactsPort({
      home: join(root, 'home'), inputs: () => ({ policyHash: 'p', build: sha('b'), main }),
      desk: () => ({ store, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 99, log: () => {},
    });
    port(sha('1'))(1, sha('a'), null, false);
    port(sha('1'))(2, sha('c'), null, false);
    port(sha('2'))(1, sha('a'), null, false);
    const q = store.list().filter(j => j.kind === 'pr-facts');
    const byPr = (pr: string, st: string) => q.filter(j => j.params.pr === pr && j.status === st).length;
    expect(byPr('1', 'queued')).toBe(1);
    expect(byPr('1', 'cancelled')).toBe(1);
    expect(byPr('2', 'queued')).toBe(1);
    expect(q.find(j => j.params.pr === '1' && j.status === 'queued')!.params.main).toBe(sha('2'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'prf-supersede-'));
  const store = fileDeskStore(join(root, 'desk'));
  const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  let main = sha('1');
  const port = (s: DeskStore = store) => createPrFactsPort({
    home: join(root, 'home'), inputs: () => ({ policyHash: 'p', build: sha('b'), main }),
    desk: () => ({ store: s, kinds }), by: 'JUDGE-BUTLER', prefetchMax: 99, log: () => {},
  });
  const jobs = (pr: string) => store.list().filter(j => j.kind === 'pr-facts' && j.params.pr === pr);
  return { root, store, port, setMain: (m: string) => { main = m; }, jobs };
}

test('A→B→A on one port: the input that came back is queued again (a cancelled key is re-submittable)', () => {
  const f = fixture();
  try {
    const p = f.port();
    p(1, sha('a'), null, false);
    f.setMain(sha('2')); p(1, sha('a'), null, false);
    f.setMain(sha('1')); p(1, sha('a'), null, false);
    const queued = f.jobs('1').filter(j => j.status === 'queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.params.main).toBe(sha('1'));
    expect(f.jobs('1').find(j => j.params.main === sha('2'))!.status).toBe('cancelled');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed first desk scan is not cached: the next submit scans again and cancels the pre-existing job (Terra #44204 r3)', () => {
  const f = fixture();
  try {
    // an older queued job that no port listed (e.g. queued before this release) — no per-PR key list exists
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const pre = submit(f.store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER', params: prFactsJobParams({ policyHash: 'p', build: sha('b'), main: sha('0'), pr: 1, head: sha('a'), old: null }) }, Date.now()).job;
    expect(existsSync(join(f.store.root, 'pr-facts-by-pr', '1.keys'))).toBe(false);
    let calls = 0;
    const flaky: DeskStore = { ...f.store, list: () => { calls++; if (calls === 1) throw new Error('scan io'); return f.store.list(); } };
    const p = f.port(flaky);
    f.setMain(sha('2')); p(1, sha('a'), null, false); // scan fails → nothing listed, the job still submitted
    expect(calls).toBe(1);
    expect(f.store.read(pre.key)!.status).toBe('queued');
    f.setMain(sha('3')); p(1, sha('a'), null, false); // scans again
    expect(calls).toBe(2);
    expect(f.store.read(pre.key)!.status).toBe('cancelled');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a key-list write that fails is never left with an unlisted queued job (Terra #44204 r3·r4)', () => {
  const f = fixture();
  try {
    const p = f.port();
    f.setMain(sha('1')); p(1, sha('a'), null, false);
    // the key-list directory cannot be created (a plain file sits on its path) — the next submit queues but cannot list
    rmSync(join(f.store.root, 'pr-facts-by-pr'), { recursive: true, force: true });
    writeFileSync(join(f.store.root, 'pr-facts-by-pr'), 'blocker');
    f.setMain(sha('2')); p(1, sha('a'), null, false);
    // the reserve write failed before the submit: nothing was queued unlisted
    expect(f.jobs('1').some(j => j.params.main === sha('2'))).toBe(false);
    rmSync(join(f.store.root, 'pr-facts-by-pr'));
    p(1, sha('a'), null, false); // same input again: reserve · submit · supersede
    const newKey = f.jobs('1').find(j => j.params.main === sha('2'))!.key;
    expect(readFileSync(join(f.store.root, 'pr-facts-by-pr', '1.keys'), 'utf8').trim().split('\n')).toEqual([newKey]);
    f.setMain(sha('3')); p(1, sha('a'), null, false); // the next input cancels the recovered one
    expect(f.store.read(newKey)!.status).toBe('cancelled');
    expect(f.jobs('1').filter(j => j.status === 'queued').map(j => j.params.main)).toEqual([sha('3')]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('submit happens inside the per-PR lock (one serialized step per PR)', () => {
  const f = fixture();
  try {
    const trace: string[] = [];
    let depth = 0;
    const traced: DeskStore = { ...f.store, withLock: <T>(key: string, fn: () => T): T => {
      trace.push(`${'>'.repeat(depth)}${key.startsWith('pr-facts-pr-') ? 'PR' : 'JOB'}`);
      depth++; try { return f.store.withLock(key, fn); } finally { depth--; }
    } };
    f.port(traced)(1, sha('a'), null, false);
    expect(trace[0]).toBe('PR');
    expect(trace.slice(1).every(t => t.startsWith('>'))).toBe(true);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a job that turned running after the scan is not cancelled by supersede', () => {
  const f = fixture();
  try {
    const p = f.port();
    p(1, sha('a'), null, false); // scan caches this queued key
    const old = f.jobs('1')[0]!;
    f.store.write({ ...old, status: 'running' }); // the desk launched it meanwhile
    f.setMain(sha('2')); p(1, sha('a'), null, false);
    expect(f.store.read(old.key)!.status).toBe('running');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('two ports interleave on one PR (A:1 → B:2 → A:3): only the newest input stays queued (Terra #44204 r2)', () => {
  const f = fixture();
  try {
    const a = f.port(); const b = f.port();
    f.setMain(sha('1')); a(1, sha('a'), null, false);
    f.setMain(sha('2')); b(1, sha('a'), null, false);
    f.setMain(sha('3')); a(1, sha('a'), null, false);
    expect(f.jobs('1').filter(j => j.status === 'queued').map(j => j.params.main)).toEqual([sha('3')]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a cancel that failed once is retried by the next submit for that PR (Terra #44204 r2)', () => {
  const f = fixture();
  try {
    f.port()(1, sha('a'), null, false);
    const old = f.jobs('1')[0]!;
    let failOnce = true;
    const flaky: DeskStore = { ...f.store, withLock: <T>(key: string, fn: () => T): T => {
      if (key === old.key && failOnce) { failOnce = false; throw new Error('lock busy'); }
      return f.store.withLock(key, fn);
    } };
    const p = f.port(flaky);
    f.setMain(sha('2')); p(1, sha('a'), null, false); // the cancel of the first job fails
    expect(f.store.read(old.key)!.status).toBe('queued');
    f.setMain(sha('3')); p(1, sha('a'), null, false); // retried
    expect(f.store.read(old.key)!.status).toBe('cancelled');
    expect(f.jobs('1').filter(j => j.status === 'queued').map(j => j.params.main)).toEqual([sha('3')]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('with a key list already present, a failed final write still lets the NEXT input cancel the job it submitted (Terra #44204 r4)', () => {
  const f = fixture();
  try {
    let writes = 0; let failAt = -1;
    const writeKeys = (path: string, text: string) => { writes++; if (writes === failAt) throw new Error('disk full'); writeFileSync(path, text); };
    const p = createPrFactsPort({
      home: join(f.root, 'home'), inputs: () => ({ policyHash: 'p', build: sha('b'), main: current }),
      desk: () => ({ store: f.store, kinds: parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8')) }),
      by: 'JUDGE-BUTLER', prefetchMax: 99, log: () => {}, writeKeys,
    });
    let current = sha('1');
    p(1, sha('a'), null, false); // list exists: [main1] (writes 1 reserve · 2 final)
    failAt = writes + 2; // next call: reserve ok · submit · final write fails
    current = sha('2'); p(1, sha('a'), null, false);
    const k2 = f.jobs('1').find(j => j.params.main === sha('2'))!.key;
    expect(f.store.read(k2)!.status).toBe('queued');
    current = sha('3'); p(1, sha('a'), null, false); // a different input — no same-input recall
    expect(f.store.read(k2)!.status).toBe('cancelled');
    expect(f.jobs('1').filter(j => j.status === 'queued').map(j => j.params.main)).toEqual([sha('3')]);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
