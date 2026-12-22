// CLOUD-VM-ROSTER sim scenes under bun test (seeds 1-5 x legacy/graph) + strict policy proofs.
// Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { judgeRoster, loadVmRosterPolicy, parseVmRosterPolicy, vmRosterPolicyPath } from '../../../res-graphs/vm-roster.js';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { vmRosterScenarios } from './vm-roster-scenes.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

describe('CLOUD-VM-ROSTER policy & sim scenes', () => {
  test('the scene list is literal', () => {
    expect(vmRosterScenarios.map((s) => s.id)).toEqual(['VM-ROSTER-GCP-MISSING', 'VM-ROSTER-OWNERLESS', 'VM-ROSTER-LEASE-EXPIRED', 'VM-ROSTER-IDLE', 'VM-ROSTER-OWNERLESS-BUSY']);
  });

  test('graphs/policies/vm-roster.yaml carries the 12-01 numbers and rejects malformed fields', () => {
    const raw = readFileSync(vmRosterPolicyPath(), 'utf8');
    const p = loadVmRosterPolicy();
    expect([p.ownerlessMin, p.idleMin, p.sampleMin, p.cpuBusyRatio, p.cost.warnAtRatio, p.cost.warnSeverity]).toEqual([15, 30, 10, 0.05, 0.8, 'P2']);
    expect(p.protect).toEqual(['dream', 'members', 'relay', 'elanous-dream', 'elanous-members', 'relay-edge-seoul-1']);
    expect(p.keepReasonPrefix).toBe('keep:');
    expect(p.incident).toEqual({ owner: 'GUARDIAN', coordinator: 'OP', severity: 'P1' });
    expect(() => parseVmRosterPolicy(raw.replace('idle_min: 30', 'idle_min: soon'))).toThrow('timing.idle_min');
    expect(() => parseVmRosterPolicy(raw.replace(/^protect: .*$/m, 'protect: []'))).toThrow('protect');
  });

  test('judgeRoster never returns a decision for a protected VM (flag or name)', () => {
    const p = loadVmRosterPolicy();
    const now = new Date('2026-12-01T00:00:00.000Z');
    const state = { dream: { unownedSince: '2026-11-24T00:00:00.000Z' } };
    const d = judgeRoster([
      { host: 'dream', provider: 'gcp', name: 'elanous-dream', status: 'running', type: 'n2-standard-4', inMap: true, protect: false, hourlyUsd: 0, busy: false },
      { host: 'x', provider: 'gcp', name: 'relay-edge-seoul-1', status: 'running', type: 'e2-small', inMap: false, protect: false, hourlyUsd: 0, busy: false },
    ], [], state, p, now);
    expect(d).toEqual([]);
  });

  test('VM-ROSTER-* · seeds 1-5 x legacy/graph green', async () => {
    const out: string[] = [];
    for (const scene of vmRosterScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        for (const seed of [1, 2, 3, 4, 5]) {
          const universeRoot = mkdtempSync(join(tmpdir(), `vm-roster-${scene.id}-`));
          roots.push(universeRoot);
          const events: Array<{ kind: string; data: unknown }> = [];
          const ctx = {
            world: 'guardian', scenarioId: scene.id, seed, engine, universeRoot,
            recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
            random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)),
            device: () => { throw new Error('no external device'); },
          } as unknown as SimWorldScenarioContext;
          const r = await scene.run(ctx);
          out.push(`${scene.id} ${engine}/${seed} ${r.ok && events.length === 1 ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
        }
      }
    }
    expect(out).toEqual(
      ['VM-ROSTER-GCP-MISSING', 'VM-ROSTER-OWNERLESS', 'VM-ROSTER-LEASE-EXPIRED', 'VM-ROSTER-IDLE', 'VM-ROSTER-OWNERLESS-BUSY']
        .flatMap((id) => ['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${id} ${e}/${s} green`))),
    );
  }, 60_000);
});
