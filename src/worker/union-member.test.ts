import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGoalsText } from '../cli/fleet-cli.js';
import { createChildHarnessFleetDriver } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { loadBatchBodyKinds, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from './workdir-contract.js';
import { unionMember } from './union-member.js';
import { host, POLICY } from './fixtures/fleet-batch-policy.js';

const assignment = { captain: 'captain', lease: 'lease-1', unit: 'slice-1', verb: 'research', ladderLevel: 3 };
test('wire JSON -> batch -> child graph carries the captain slice without losing its level', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-member-wire-'));
  try {
    const repo = join(root, 'plain'); mkdirSync(repo);
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'member', repo, universe: 'test' }),
      stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
    let ask = '';
    const driver = createChildHarnessFleetDriver({
      git() { throw Error('Plain member must not touch git'); }, rssBytes: () => null,
      start(argv) {
        ask = JSON.parse(argv[argv.indexOf('--input') + 1]!).ask;
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 0); // This test proves dispatch, not model or graph completion.
        return child as unknown as ChildProcess;
      },
    }, { afterDone: null });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(req) {
        const capsule = await driver.spawn(req, policy, () => {});
        await driver.cleanup!(capsule.ref, policy);
        return { ok: true, workerId: capsule.ref, driver: 'child-harness', selection: null };
      },
      async collect(id) { return { workerId: id, state: 'failed', final: true, result: { ok: false, summary: 'synthetic process end' }, tail: null,
        cleanup: { salvaged: [], removed: [], left: [] } }; },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const goals = parseGoalsText(JSON.stringify([{ goal: 'Research the slice', verb: 'research', deliverable: 'document', member: assignment }]));
    await runFleetBatch({ goals: goals as RunFleetBatchInput['goals'], kind: 'child-harness', fleet, host: host(32),
      policy: POLICY, bodyKinds: await loadBatchBodyKinds(), params: { repo, workdir } });
    expect(ask).toContain(JSON.stringify(assignment));
    expect(ask).toContain('Research the slice');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('malformed member JSON is refused before spawning', () => {
  for (const ladderLevel of [-1, 1.5, 4, NaN]) expect(() => unionMember({ ...assignment, ladderLevel })).toThrow('Invalid union member');
  expect(() => parseGoalsText(JSON.stringify([{ goal: 'slice', member: { ...assignment, lease: '' } }]))).toThrow('Invalid union member');
});
