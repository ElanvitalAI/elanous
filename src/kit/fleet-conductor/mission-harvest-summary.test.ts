import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from './graph-nodes.js';
import { nodeShipRound } from './ship-round.js';
import { conductorTestDir } from './conductor-test-dir.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from './mission-harvest.js';

test('supervisor mission first line survives summary truncation and a ship retry into the PR body', async () => {
  const dir = conductorTestDir('harvest-summary-');
  try {
    const missionHarvest = loadMissionHarvestPolicy();
    const start = new Date('2026-12-16T00:00:00Z');
    const registration = registerSupervisorMission(dir, missionHarvest, {
      missionId: '11111111-aaaa-4bbb-8ccc-000000000001', host: 'worker-a', cell: 'SIM-SUMMARY', version: '9.9.18',
      priority: 'P1', title: 'test', branch: 'OP/sim-summary', checkout: '~/wt/sim-summary', base: missionHarvest.base, seat: 'OP', claim: true,
    }, start);
    expect(registration.ok).toBe(true);
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const notice = '질문 미응답 · 기본값 main 로 진행';
    const secondNotice = '질문 미응답 · 기본값 safe 로 진행';
    let body = '';
    let calls = 0;
    const ports = {
      hosts: () => ['worker-a'], readMission: () => ({ status: 'done', summary: `${notice}\n${secondNotice}\n${'x'.repeat(800)}\nfinal evidence` }),
      missionBranch: () => ({ ahead: 1, head }), missionPushCheck: () => ({ ok: true }), mainSubjects: () => [], missionInMain: () => ({ landed: false, missing: 1 }),
      shipToHq: (input: { body: string }) => { body = input.body; return ++calls === 1 ? { ok: false, detail: 'temporary failure' } : { ok: true, pr: 46915, head, created: true }; },
    } as unknown as ConductorPorts;
    const d = { dir, ports, missionHarvest, policy: loadFleetConductorPolicy(), now: new Date('2026-12-16T01:00:00Z'), runId: 'summary' };
    nodeHarvest(d);
    await nodeShipRound(d);
    expect(body.startsWith(`${notice}\n${secondNotice}\n`)).toBe(true);
    nodeHarvest(d);
    await nodeShipRound(d);
    expect(calls).toBe(2);
    expect(body.startsWith(`${notice}\n${secondNotice}\n`)).toBe(true);
    expect(body).toContain(`Mission first line: ${notice}`);
    expect(body).toContain('final evidence');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
