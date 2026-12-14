import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { readOrganEvents } from '../../kit/elan-organ/store.js';
import { observeElanCliSplit } from '../../ux-sim/sim-world/supervisors/hot-file-split-elan-cli-0fdf52.js';
import { core, REPO } from './elan-template-run.js';

test('Elan CLI dispatches template and organ commands through separate implementations', async () => {
  expect(await observeElanCliSplit()).toEqual({
    templateImplementation: true,
    organImplementation: true,
    dryRun: true,
    missingOrgan: true,
  });
}, 30_000);

test('Elan CLI records steer and stop signals for an active organ member', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'elan-cli-organ-signals-'));
  try {
    const { ledger } = await core(stateDir, REPO);
    const claim = ledger.claim({
      template: 'dev-mission', goal: 'Write a brief', owner: 'organ:proof', parent: 'organ:proof:writer',
      area: 'proof', holder: 'test',
      // 출처: #45780 regression fixture uses one active member for both commands.
      maxActive: 1, staleMs: 60_000, reuse: null,
    });
    if (!claim.ok) throw new Error(claim.detail);
    const run = (...args: string[]) => spawnElanousSync(['--config-dir', stateDir, 'elan', ...args], {
      cwd: REPO, stateDir, env: { ...process.env, ELANOUS_NEXUS_URL: '' }, encoding: 'utf8',
    });

    expect(run('steer', claim.row.id, 'Review the brief').status).toBe(0);
    expect(run('stop', claim.row.id, '--reason', 'The brief is done').status).toBe(0);
    expect(readOrganEvents(stateDir, 'proof', 1)).toMatchObject([
      { type: 'signal.sent', slot: 'writer', kind: 'steer', text: 'Review the brief' },
      { type: 'signal.sent', slot: 'writer', kind: 'stop', text: 'The brief is done' },
    ]);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);
