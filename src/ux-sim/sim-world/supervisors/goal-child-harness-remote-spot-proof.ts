import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { runSpotCheckpointScene } from '../fleet/spot-work-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic transport failures enter the real placement node. No launch means no new
// child can publish a second PR while the saved child's transfer remains unconfirmed.
export function transferEdge(root: string, mode: 'missing' | 'throws') {
  const policy = loadSpotCheckpointPolicy(resolve(import.meta.dir, '../../../../graphs/policies/spot-checkpoint.yaml'));
  const cell = 'CHILD-RESUME';
  const now = new Date('2026-12-21T12:00:00Z');
  const source = 'sim-reclaimed';
  const target = 'sim-replacement';
  let restored = false;
  const seed = () => {
    if (!restored) throw new Error('synthetic transport timeout');
    return { ok: true as const, ref: 'refs/heads/park/CHILD-RESUME/aaaaaaaaaaaa' };
  };
  const r = rig(root, cell, () => true, mode === 'throws' ? { seedResume: seed } : {}, policy);
  r.hosts = [target];
  const ledger = readLedger(r.d(now));
  ledger.goals[cell]!.cls = 'infra';
  writeFileSync(join(root, 'ledger.json'), JSON.stringify(ledger));
  writeFileSync(join(root, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: {
    [cell]: { host: source, goal: cell, ref: 'refs/checkpoint/CHILD-RESUME', head: 'a'.repeat(40),
      branch: 'park/CHILD-RESUME/aaaaaaaaaaaa', base: null, reason: 'interruption-notice', at: now.toISOString() },
  } }));
  nodePlace(r.d(now));
  equal(r.launches.length, 0, 'an unavailable checkpoint must not launch a fresh child');
  equal(readLedger(r.d(now)).goals[cell]!.status, 'verified');
  const events = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  ok(events.some(row => row.kind === 'resume-seed-failed' && row.cell === cell && row.host === target));
  // Restore the external transport; the same queued goal resumes exactly once.
  restored = true;
  const d = r.d(now);
  d.ports.seedResume = seed;
  nodePlace(d);
  nodePlace(d);
  equal(r.launches.length, 1);
  equal(r.launches[0]!.host, target);
  equal(r.launches[0]!.goals[0]!.id, cell);
  equal(r.launches[0]!.goals[0]!.base, 'park/CHILD-RESUME/aaaaaaaaaaaa');
  equal(readLedger(d).goals[cell]!.resumedFrom?.host, source);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CHILD-HARNESS-REMOTE-SPOT-PROOF',
    title: 'A reclaimed child capsule resumes its committed and dirty work on another host',
    async run(ctx) {
      const result = await runSpotCheckpointScene(ctx.universeRoot, true);
      deepEqual(result.next, { files: ['a.ts', 'b.ts', 'c.ts', 'd.ts'], spotCommits: 2 });
      equal(result.waited.launchedNext, false);
      equal(result.resume.seededRef, true);
      equal(result.resume.preface, true);
      return { ok: true };
    },
  },
  ...(['missing', 'throws'] as const).map(mode => ({
    id: `GOAL-CHILD-HARNESS-REMOTE-SPOT-${mode.toUpperCase()}`,
    title: `Checkpoint transport ${mode}: defer child launch, then resume once`,
    async run(ctx: Parameters<SimWorldScenario['run']>[0]) {
      transferEdge(ctx.universeRoot, mode);
      return { ok: true as const };
    },
  })),
];
