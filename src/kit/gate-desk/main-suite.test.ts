import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RemoteRunOutcome } from '../../self-implement/gate-remote.js';
import type { Job } from './index.js';
import { landedPrs, mainSuitePass, mainSuiteResult, mainSuiteScript, nightOf, parseMainSuitePolicy, suiteShare } from './main-suite.js';
import { finish } from './index.js';
import { liveDeskStore, loadJobKinds } from './live.js';

const shipped = readFileSync(join(import.meta.dir, '../../../graphs/policies/main-suite.yaml'), 'utf8');
const job = { host: 'sim', params: { head: 'a'.repeat(40), piece: '3', of: '80', minutes: '80', file_minutes: '10' } } as unknown as Job;
const ran = (rc: number, out: string): RemoteRunOutcome => ({ kind: 'ran', rc, stdout: Buffer.from(out), stderr: Buffer.from(''), commit: 'a'.repeat(40), host: 'sim', ms: 1 });

test('a cut after writing the nightly verdict does not append it twice', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-suite-retry-'));
  try {
    // source: graphs/policies/main-suite.yaml — one synthetic piece keeps this retry fixture small.
    const store = liveDeskStore(root), kinds = loadJobKinds(), policy = { ...parseMainSuitePolicy(shipped), pieces: 1 };
    const now = Date.parse('2026-12-30T13:00:00Z');
    const ports = { main: () => 'a'.repeat(40), files: () => ['src/a.test.ts'], landed: () => new Set<number>(), board: () => ({ has: () => false, add: () => {} }), unfinished: () => {} };
    mainSuitePass(store, kinds, policy, ports, root, now);
    const job = store.list('main-suite-')[0]!;
    store.write({ ...job, status: 'running', host: 'sim' });
    const receipt = join(store.root, 'receipts', job.key, 'receipt.json');
    mkdirSync(join(store.root, 'receipts', job.key), { recursive: true });
    writeFileSync(receipt, JSON.stringify({ failures: [], ran: 1 }));
    finish(store, job.key, job.attempt, { rc: 0 }, now + 1000);
    mainSuitePass(store, kinds, policy, ports, root, now + 2000);
    const open = join(store.root, 'main-suite.json');
    const state = JSON.parse(readFileSync(open, 'utf8'));
    delete state.done; // simulate interruption after the row append, before the done marker
    writeFileSync(open, JSON.stringify(state));
    mainSuitePass(store, kinds, policy, ports, root, now + 3000);
    const rows = readFileSync(join(store.root, 'main-suite.jsonl'), 'utf8').trim().split('\n');
    expect(rows.length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a night belongs to the day it began in Seoul, and begins only in its window', () => {
  const p = parseMainSuitePolicy(shipped);
  expect(nightOf(Date.parse('2026-12-30T12:59:59Z'), p)).toBeNull();
  expect(nightOf(Date.parse('2026-12-30T13:00:00Z'), p)).toBe('2026-12-30');
  expect(nightOf(Date.parse('2026-12-30T20:59:59Z'), p)).toBe('2026-12-30'); // 05:59 on the 31st
  expect(nightOf(Date.parse('2026-12-30T21:00:00Z'), p)).toBeNull();
  expect(() => parseMainSuitePolicy(shipped.replace(/^pieces: \d+/mu, 'pieces: 0'))).toThrow('pieces');
});

test('the pieces hold every test file and scene pack once and nothing else', () => {
  const files = ['src/ux-sim/worlds/packs/ops/a.yaml', 'src/ux-sim/worlds/sim-world-ops.yaml', 'src/ux-sim/worlds/expect/ops/a.yaml', 'src/ux-sim/worlds/elan-world-catalog.yaml', 'src/a.test.ts', 'apps/desktop/src/b.test.tsx', 'docs/c.md', 'test/d.test.ts', 'src/e.ts', 'scripts/f.test.ts', 'apps/x/g.spec.ts'];
  expect([0, 1, 2].flatMap(i => suiteShare(files, i, 3)).sort()).toEqual(['apps/desktop/src/b.test.tsx', 'scripts/f.test.ts', 'src/a.test.ts', 'src/ux-sim/worlds/packs/ops/a.yaml', 'src/ux-sim/worlds/sim-world-ops.yaml', 'test/d.test.ts']);
});

test('a PR is in main when a landing ends with its number', () => {
  expect([...landedPrs('fix: a (#12)\nfleet: b — see (#7) first (#13) \nRevert "c (#14)"\nplain\n')]).toEqual([12, 13]);
});

test('failing tests are an answer; no report, a cut run and a lost server are not', () => {
  expect(mainSuiteScript(job.params)).toContain(`"3","80","80","10"`);
  expect(mainSuiteResult(job, ran(0, 'noise\n__CLEAR_PIECE__={"ran":12,"failing":["a.test.ts > x"]}\n'))).toEqual({ rc: 0, receipt: { head: 'a'.repeat(40), failures: ['a.test.ts > x'], ran: 12, left: [], unable: [] } });
  expect(mainSuiteResult(job, ran(0, '__CLEAR_PIECE__={"ran":12,"failing":[]}\n'))).toMatchObject({ rc: 0, receipt: { failures: [], ran: 12, left: [], unable: [] } });
  for (const o of [ran(1, 'crash'), ran(0, '__CLEAR_PIECE__={"ran":12,"failing":["a.test.ts > x"],"cut":"killed"}\n'), { kind: 'infra', reason: 'remote-run-timeout', stage: 'run-timeout' } as RemoteRunOutcome])
    expect(mainSuiteResult(job, o)).toMatchObject({ rc: null, failed: true, why: expect.stringMatching(/^main-suite /u) });
  // Only a lost server is asked for again by the desk.
  expect(mainSuiteResult(job, { kind: 'infra', reason: 'ssh', stage: 'ssh' })).toMatchObject({ rc: null, failed: true, why: 'infra main-suite ssh' });
  expect(mainSuiteResult(job, { kind: 'busy' })).toEqual({ busy: 'sim' });
});
