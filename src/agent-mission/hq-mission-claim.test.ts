import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqMissionClaim, HQ_MISSION_CLAIM_PATH } from './hq-mission-claim.js';
import { makeBrainRelayHandler } from '../llm/brain-relay/server.js';
import { RelayAdmission } from '../llm/brain-relay/admission.js';
import { liveRelayPolicy } from '../llm/brain-relay/policy.js';
import { simWorldScenarios as repairProof } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-63406-PROOF.js';

// source: #63406 — the real proof starts independent launchers and an HTTP relay.
test('HQ admission preserves main goal-file identity and refuses duplicate starts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-claim-repair-'));
  const exitCode = process.exitCode;
  try {
    const result = await repairProof[0]!.run({ universeRoot: root, recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: true });
  } finally {
    process.exitCode = exitCode ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

describe('HQ durable mission admission', () => {
  test('the actual REST handler authenticates admission and rejects invalid records', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-claim-rest-'));
    const policy = liveRelayPolicy().policy;
    const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'fixture',
      tailnetPeer: request => request.headers.get('x-peer'), refOf: () => null,
      provider: () => { throw new Error('unused'); }, endSession: () => 0, record: () => {},
      missionClaim: (peer, body) => hqMissionClaim(join(dir, 'claims.sqlite'), peer, body) });
    const first = { capsule: '00000000-0000-4000-8000-000000000001', action: 'claim', goal: 'G', branch: 'B', missionId: '00000000-0000-4000-8000-000000000001' };
    const request = (body: object, peer: string | null, token = 'fixture') => handler.handle(new Request(`http://hq${HQ_MISSION_CLAIM_PATH}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, ...(peer ? { 'x-peer': peer } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    try {
      expect((await request(first, null)).status).toBe(403);
      expect((await request(first, 'a', 'wrong')).status).toBe(401);
      expect((await request({ ...first, goal: '' }, 'a')).status).toBe(503);
      expect(await (await request(first, 'a')).json()).toEqual({ ok: true });
      const second = { ...first, capsule: '00000000-0000-4000-8000-000000000002', missionId: '00000000-0000-4000-8000-000000000002' };
      expect(await (await request(second, 'b')).json()).toEqual({ ok: false, active: first.missionId });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('persists a unique pair across connections and only the owner can release it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-claim-'));
    const path = join(dir, 'claims.sqlite');
    const first = { action: 'claim', goal: 'G', branch: 'fleet/a', missionId: '00000000-0000-4000-8000-000000000001' };
    const second = { ...first, missionId: '00000000-0000-4000-8000-000000000002' };
    try {
      expect(hqMissionClaim(path, 'host-a', first)).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-a', first)).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', second)).toEqual({ ok: false, active: first.missionId });
      expect(hqMissionClaim(path, 'host-b', { ...first, action: 'release' })).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', second)).toEqual({ ok: false, active: first.missionId });
      expect(hqMissionClaim(path, 'host-b', { ...second, branch: 'fleet/b' })).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', { ...second, goal: 'H' })).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-a', { ...first, action: 'release' })).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', second)).toEqual({ ok: true });
      expect(() => hqMissionClaim(path, 'host-a', { ...first, goal: '' })).toThrow();
      expect(() => hqMissionClaim(path, 'host-a', { ...first, missionId: 'broken' })).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('the claim of a launch ends with the silence of its worker, and a row from before counts as silent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-claim-silent-')), path = join(dir, 'claims.sqlite'), MIN = 60_000;
    const first = { action: 'claim', goal: 'G', branch: 'B', missionId: '00000000-0000-4000-8000-000000000001' };
    const second = { ...first, missionId: '00000000-0000-4000-8000-000000000002' }, third = { ...first, missionId: '00000000-0000-4000-8000-000000000003' };
    try {
      const old = new Database(path, { create: true });
      old.exec('CREATE TABLE claims (goal TEXT NOT NULL, branch TEXT NOT NULL, mission TEXT NOT NULL, peer TEXT NOT NULL, PRIMARY KEY(goal, branch))');
      old.query('INSERT INTO claims VALUES(?,?,?,?)').run('G', 'B', first.missionId, 'host-a');
      old.close();
      expect(hqMissionClaim(path, 'host-b', second, 0)).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', { ...second, renew: true }, 4 * MIN)).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-c', third, 8 * MIN)).toEqual({ ok: false, active: second.missionId });
      expect(hqMissionClaim(path, 'host-c', third, 9 * MIN)).toEqual({ ok: true });
      expect(hqMissionClaim(path, 'host-b', { ...second, renew: true }, 10 * MIN)).toEqual({ ok: false, active: third.missionId });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
