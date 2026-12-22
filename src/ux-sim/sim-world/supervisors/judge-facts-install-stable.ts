import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { fleetFacts, publishFleetFacts } from '../../../kit/pr-facts/fleet.js';
import { cancel, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { dropSupersededFacts, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { makeInputFp, prFactsJobInput } from '../../../kit/pr-facts/envelope.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../../../kit/pr-facts/worker.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

function world(existingRoot?: string) {
  const root = existingRoot ?? mkdtempSync(join(tmpdir(), 'facts-install-'));
  const store = fileDeskStore(join(root, 'desk'));
  const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
  let scenes = new Map([['OWN-SCENE', 'supervisors']]), generation = 0;
  const head = 'a'.repeat(40);
  const sources: CollectorDeps = { cacheDir: root, merged: new Map([[1, head]]), landedHead: () => head,
    prMeta: () => null, receipt: () => null, security: () => [], terra: () => null };
  const cache = () => signingCache(root, () => generation, () => {}, { file: join(root, 'cache.json'),
    epoch: () => 'rules', scenes: () => scenes, inactiveRefreshTicks: 1 });
  const facts = (pr: number): PrFacts => ({ pr, merged: true, ledgerHead: head, landedHead: head,
    files: ['src/auth.ts'], receipt: null, securityFindings: [], binding: null });
  const seed = (prs: number[], sensitive = false) => {
    const c = cache();
    for (const pr of prs) {
      (sources.merged as Map<number, string>).set(pr, head);
      c.begin(pr)({ ...facts(pr), ...(sensitive ? { body: 'OWN-SCENE', scenes: ['OWN-SCENE'] } : {}) }, true);
    }
    c.flush(true);
  };
  const read = (prs: number[], sweep = true, observed = sources) => fleetFacts({ cache: cache(), sources: observed, store, kinds, version: 'scene',
    build: 'b'.repeat(40), policyHash: 'c'.repeat(64), main: 'd'.repeat(40), pending: () => {} })(prs, sweep);
  const launch = () => dispatchOnce(store, kinds, { nowMs: Date.now(), runnerHost: 'synthetic-desk',
    alive: () => true, kill: () => { throw new Error('Queued cancellation must not signal'); }, launch: () => 7,
    room: () => [{ host: 'synthetic-body', free: 1 }], registryHosts: () => new Set(['synthetic-body']) });
  return { root, store, kinds, sources, cache, facts, seed, read, launch,
    install: (id: string, world = 'supervisors') => { scenes = new Map([...scenes, [id, world]]); },
    advance: () => { generation++; }, close: () => rmSync(root, { recursive: true, force: true }) };
}

export function installProof() {
  const w = world();
  try {
    // 출처: user U1/E2 — 40 PRs across six registry-only installs.
    const prs = Array.from({ length: 40 }, (_, i) => i + 1);
    w.seed(prs); w.read(prs);
    const original = w.store.list().map(j => j.key).sort();
    const first = w.launch().launched[0]!;
    const running = w.store.read(first.key)!;
    for (let install = 0; install < 6; install++) {
      w.install(`UNRELATED-${install}`);
      assert.equal(w.read(prs).size, 40, 'Unchanged due rows remain available');
      dropSupersededFacts(w.store, w.root, Date.now(), () => w.cache());
      assert.deepEqual(w.store.list().map(j => j.key).sort(), original, 'Installs cannot multiply generations');
    }
    assert.equal(w.store.read(running.key)!.status, 'running');
    const input = prFactsJobInput(running.params)!;
    const signing = { facts: w.facts(input.pr), meta: { head: input.head, body: '', files: ['src/example.ts'], title: 'Synthetic PR' } };
    const out = runPrFactsJob(running, () => ({ kind: 'ran', host: running.host!, commit: input.build, rc: 0, ms: 0,
      stderr: Buffer.from(''), stdout: Buffer.from([PR_FACTS_BEGIN, JSON.stringify({ inputFp: makeInputFp(input),
        result: { ownChangeOk: true, ownScenes: [], diffScenes: [], signing }, reasons: ['Synthetic remote completion'] }), PR_FACTS_END, ''].join('\n')) }));
    assert.ok('envelope' in out);
    const publish = () => w.store.withLock('sign-cache', () => publishFleetFacts(w.cache(), w.sources, out.envelope) ? 'cache' : null);
    assert.equal(finish(w.store, running.key, running.attempt, { rc: 0 }, Date.now(), publish)!.status, 'done');
    let lateWrites = 0;
    finish(w.store, running.key, running.attempt, { rc: 0 }, Date.now(), () => { lateWrites++; return 'late'; });
    assert.equal(lateWrites, 0, 'Detached/double-fork late receipts cannot republish');
    return { ok: true as const };
  } finally { w.close(); }
}

export function evidenceProof() {
  const w = world();
  try {
    w.seed([1]); assert.equal(w.read([1]).size, 1);
    for (const changed of [
      { receipt: () => ({ head: 'a'.repeat(40), dir: 'changed', focusedFiles: 0 }) },
      { security: () => [{ severity: 'critical', category: 'security', message: 'New finding' }] },
      { securityPostLand: () => true },
      { terra: () => ({ verdict: 'FAIL' }) },
    ]) {
      assert.equal(w.read([1], true, { ...w.sources, ...changed } as CollectorDeps).size, 0, 'Changed evidence must miss');
    }
    assert.equal(w.cache().cached(1, { ...w.sources, landedHead: () => 'e'.repeat(40) }, false), undefined);
    w.advance(); assert.equal(w.read([1]).size, 0, 'Moved ledger generation must miss');
    return { ok: true as const };
  } finally { w.close(); }
}

export function supersessionProof() {
  const w = world();
  try {
    w.seed([1], true); w.read([1]);
    const old = w.store.list()[0]!;
    w.install('OWN-SCENE', 'changed-world'); w.read([1]);
    assert.equal(w.store.read(old.key)!.status, 'cancelled');
    assert.equal(w.store.list().filter(j => j.status === 'queued').length, 1);
    // A delayed second writer with the known old generation must not resurrect it.
    submit(w.store, w.kinds, { kind: old.kind, by: old.by, params: old.params }, Date.now());
    assert.equal(w.store.read(old.key)!.status, 'cancelled');
    const launched = w.launch().launched[0]!;
    const running = w.store.read(launched.key)!;
    w.install('OWN-SCENE', 'running-install'); w.read([1]);
    assert.equal(w.store.read(running.key)!.status, 'running', 'Queued supersession never signals a running attempt');
    const input = prFactsJobInput(running.params)!;
    const envelope = { ...input, schema: 1 as const, kind: 'pr-facts' as const, inputFp: makeInputFp(input),
      host: running.host!, jobKey: running.key, attempt: running.attempt, at: new Date().toISOString(), reasons: ['Late body'],
      result: { ownChangeOk: true, signing: { facts: w.facts(1), meta: { head: input.head, body: '', title: '', files: [] } } } };
    assert.equal(finish(w.store, running.key, running.attempt, { rc: 0 }, Date.now(),
      () => publishFleetFacts(w.cache(), w.sources, envelope) ? 'cache' : null)!.status, 'cancelled');
    let published = 0;
    finish(w.store, running.key, running.attempt + 1, { rc: 0 }, Date.now(), () => { published++; return 'bad'; });
    assert.equal(published, 0, 'Wrong attempts cannot publish');
    w.advance();
    dropSupersededFacts(w.store, w.root, Date.now(), () => w.cache());
    assert.equal(w.launch().launched.length, 0, 'Dead generations never consume a body');
    // Recheck under the job lock: an old queue snapshot may already have started.
    w.read([1]); const queued = w.store.list().find(j => j.status === 'queued')!;
    w.launch();
    assert.equal(cancel(w.store, queued.key, Date.now(), () => { throw new Error('signal'); },
      { by: 'gate-desk', why: 'superseded' }, j => j.status === 'queued'), null);
    return { ok: true as const };
  } finally { w.close(); }
}

// Separate synthetic tick processes exercise the actual on-disk locks (no new production process).
export function contendingTick(root: string, newer: boolean) {
  const w = world(root); if (newer) w.advance(); w.read([1]);
}
export async function contentionProof() {
  const w = world();
  const children: ReturnType<typeof Bun.spawn>[] = [];
  const locks = join(w.store.root, 'locks');
  const cacheLock = join(locks, 'sign-cache.lock');
  try {
    w.seed([1]); w.read([1]); const old = w.store.list()[0]!;
    mkdirSync(locks, { recursive: true });
    writeFileSync(cacheLock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
    const spawn = (newer: boolean) => {
      const child = Bun.spawn([process.execPath, '-e',
        `import { contendingTick } from ${JSON.stringify(import.meta.path)}; contendingTick(${JSON.stringify(w.root)}, ${newer});`],
        { stdout: 'ignore', stderr: 'pipe' }); children.push(child); return child;
    };
    const first = spawn(false);
    // Bound only test cleanup; the verdict is lock/order/job state, never elapsed time.
    const deadline = Date.now() + 5000;
    while (!existsSync(join(locks, 'facts-submit.lock'))) {
      if (Date.now() > deadline) throw new Error('Synthetic tick did not enter submission');
      await Bun.sleep(5);
    }
    const second = spawn(true);
    assert.equal(w.store.list().filter(j => j.status === 'queued').length, 1);
    rmSync(cacheLock);
    assert.deepEqual(await Promise.all([first.exited, second.exited]), [0, 0]);
    assert.equal(w.store.read(old.key)!.status, 'cancelled');
    assert.equal(w.store.list().filter(j => j.status === 'queued').length, 1);
    return { ok: true as const };
  } finally {
    rmSync(cacheLock, { force: true });
    for (const child of children) { if (child.exitCode === null) child.kill(); }
    await Promise.all(children.map(c => c.exited)); w.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'JUDGE-FACTS-CONCURRENT-TICKS-EDGE', title: 'Concurrent ticks serialize across a held sign-cache lock', run: contentionProof },
  { id: 'GOAL-JUDGE-FACTS-TOKEN-INSTALL-STABLE-PROOF', title: 'Unrelated installs preserve queued and running facts', run: async () => installProof() },
  { id: 'JUDGE-FACTS-DUE-EVIDENCE-EDGE', title: 'Changed evidence cannot use a due row', run: async () => evidenceProof() },
  { id: 'JUDGE-FACTS-SUPERSESSION-EDGE', title: 'Stale writers and late bodies cannot revive superseded facts', run: async () => supersessionProof() },
];
