import { liveUnionAccept, liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';

test('report-only verification reaches done while missing report is rejected', async () => {
  const base = 'a'.repeat(40);
  const run = async (report: unknown) => {
    const start = captainCodeStart(async () => { throw Error('unexpected local'); }, {
      code: () => true, source: () => ({ branch: 'union', base }),
      room: () => ({ slots: { worker: 1 }, skipped: [] }), localHost: 'captain', sleep: async () => {}, git: () => '',
      remote: { leaseMs: 1, ready: async () => true, run: async () => ({ state: 'finished', envelope: {
        state: 'done', summary: 'finished', pid: 123, reply: report,
        selectedBrain: { model: 'codex:test', provider: 'codex', billing: 'subscription' },
        answeredBy: [{ provider: 'codex', model: 'test' }],
      } } as any) },
    });
    const started = await start({ organ: 'captain', lease: 'lease', role: 'verify', template: 'code', goal: 'verify',
      units: [{ id: 'unit', verb: 'verify', deliverable: 'document', base }], brain: { model: 'codex:test' } } as any);
    if ('refused' in started) throw Error(started.refused);
    return started.done;
  };
  expect((await run('Verification found no issues.')).verdict).toBe('done');
  expect((await run(undefined)).verdict).toBe('failed');
});
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './capsule-union-accept.js';
import { simWorldScenarios as unionNotesScenarios } from './union-notes-are-not-code.js';
import unionNotesExpect from '../../worlds/expect/supervisors/union-notes-are-not-code.json';
import { parse as parseYaml } from 'yaml';

test('registered union acceptance scenes run with pinned expectations', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-accept-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
        publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
      expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n') || JSON.stringify(result.receipt)).toBe('green');
      expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);

test('union reports and code commitments are independently checked in SimKit', async () => {
  const ref = 'supervisors/UNION-NOTES-ARE-NOT-CODE';
  expect(unionNotesScenarios.map(scene => scene.id)).toEqual(['UNION-NOTES-ARE-NOT-CODE']);
  expect(unionNotesExpect.entries[ref].expect).toBe('green');
  const pack = parseYaml(readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors/union-notes-are-not-code.yaml'), 'utf8'));
  expect(pack.scenarios).toEqual([{ id: 'UNION-NOTES-ARE-NOT-CODE', module: 'src/ux-sim/sim-world/supervisors/union-notes-are-not-code.ts' }]);
  const parent = mkdtempSync(join(tmpdir(), 'union-notes-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/UNION-NOTES-ARE-NOT-CODE', seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n') || JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);

test('live entry dry-run plans without spawning; policy refuses live dispatch', async () => {
  const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: String(i), role, goal: 'Synthetic change' }));
  const plan = () => ({ policy: { ...unionImplPolicy(), live_enabled: false }, hosts: [] as string[] });
  const result = await liveUnionImplementation('', 'fixture', undefined, '', { dryRun: true, units }, plan);
  expect(result).toMatchObject({ ok: true, dryRun: true, hosts: [], slices: units });
  await expect(liveUnionImplementation('', 'fixture', undefined, '', { units }, plan)).rejects.toThrow('disabled by policy');
});

test('live acceptance honors opt-in and ownership for every share boundary', async () => {
  for (const [land, share, pr, expected] of [
    [undefined, 0, 42, false], [true, 0, 42, false],
    [undefined, 100, 42, false], [true, 43, 42, true],
    [true, 42, 42, false], [false, 100, 42, false],
  ] as const) {
    let launches = 0;
    const result = await liveUnionAccept(pr, 'head', { land }, { land_pr: false, timeout_ms: 10 }, () => share, {
      now: () => 0, wait: async () => {},
      cheap: async () => ({ verdict: 'green', detail: 'ok' }),
      view: async () => ({ number: pr, headRefOid: 'head', url: 'https://example.test/pr', state: launches ? 'MERGED' : 'OPEN', mergeCommit: launches ? { oid: 'merge' } : null }),
      land: async () => { launches++; return { landed: [{ pr, head: 'head', mergeSha: 'merge' }] }; },
    });
    expect(result.landed).toBe(expected);
    expect(launches).toBe(expected ? 1 : 0);
  }
});
