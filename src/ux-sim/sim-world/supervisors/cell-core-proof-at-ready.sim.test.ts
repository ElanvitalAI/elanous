import { channel } from 'node:diagnostics_channel';
import { corePrProofRun } from '../../../kit/cell-door/index.js';
import { runReviewUnit } from '../../../kit/dev-review/live.js';
import { defaultDevReviewPolicy } from '../../../kit/dev-review/index.js';
import { execFileSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cell-core-proof-at-ready.js';

test('supervisors/CELL-CORE-PROOF-AT-READY sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/cell-core-proof-at-ready.yaml'), 'utf8')).toContain('id: CELL-CORE-PROOF-AT-READY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/cell-core-proof-at-ready.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/CELL-CORE-PROOF-AT-READY']?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['CELL-CORE-PROOF-AT-READY']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ccp-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'CELL-CORE-PROOF-AT-READY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000);   // six real CLI runs (bun start ⊕ git archive each) on a loaded gate host

test('pregate and post-impl read the same empty head through the shared registry and proof check', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'sim-core-proof-'));
  const trace = channel('elanous.cell-proof');
  const calls: unknown[] = [];
  const record = (event: unknown) => { calls.push(event); };
  trace.subscribe(record);
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('-c', 'user.name=sim', '-c', 'user.email=sim@test.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'empty');
    const head = git('rev-parse', 'HEAD');
    const cell = 'CCP-EMPTY';
    const contract = { contract: 'goal-contract@1', goal: cell, edges: [],
      core: [{ id: 'C1', claim: 'registered', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/REQUIRED', status: 'new' } }] };
    const result = await corePrProofRun({ pr: '1', head, repo }, {
      prView: () => JSON.stringify({ title: cell, body: '칸: ' + cell, headRefOid: head }),
      board: () => [{ id: cell, contract }],
    });
    expect(result.code, result.stderr).toBe(1);
    expect(result.out?.absent).toEqual(['core-proof-absent: CCP-EMPTY·supervisors/REQUIRED']);
    const review = await runReviewUnit('post-impl', { cell, pr: 1, head, facts: {}, contract }, {
      root: join(repo, 'state'), repo, policy: defaultDevReviewPolicy,
      ports: { write: false, now: () => new Date(0), writeCriterion: () => false, commentPr: () => false, appendEvidence: () => false, record: () => {} },
    });
    expect(review.exit).toBe('rejected');
    expect(calls).toEqual(['headSceneRegistry', 'cellProofCheck core CCP-EMPTY', 'headSceneRegistry', 'cellProofCheck all CCP-EMPTY']);
  } finally {
    trace.unsubscribe(record);
    rmSync(repo, { recursive: true, force: true });
  }
}, 60_000);
