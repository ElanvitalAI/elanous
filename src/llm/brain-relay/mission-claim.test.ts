import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { missionClaim } from './mission-claim.js';
import { makeBrainRelayHandler } from './server.js';
import { RelayAdmission } from './admission.js';
import { RELAY_OFF } from './policy.js';

test('durable claims exclude another process and require the owner to release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-claim-'));
  const db = join(root, 'claims.sqlite');
  const one = '11111111-1111-4111-8111-111111111111';
  const two = '22222222-2222-4222-8222-222222222222';
  try {
    const code = `import { missionClaim } from ${JSON.stringify(import.meta.resolve('./mission-claim.js'))}; console.log(missionClaim(process.argv[1], 'acquire', 'goal', 'branch', process.argv[2]));`;
    const children = [one, two].map(owner => Bun.spawn([process.execPath, '-e', code, db, owner], { stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, out: (await new Response(child.stdout).text()).trim(), err: await new Response(child.stderr).text() })));
    expect(results.map(result => result.code)).toEqual([0, 0]);
    expect(results.map(result => result.out).sort()).toEqual(['false', 'true']);
    const winner = results[0]!.out === 'true' ? one : two;
    const loser = winner === one ? two : one;
    expect(missionClaim(db, 'release', 'goal', 'branch', loser)).toBe(false);
    expect(missionClaim(db, 'acquire', 'goal', 'branch', loser)).toBe(false);
    expect(missionClaim(db, 'acquire', 'goal', 'other-branch', loser)).toBe(true);
    expect(missionClaim(db, 'acquire', 'other-goal', 'branch', loser)).toBe(true);
    expect(missionClaim(db, 'release', 'goal', 'branch', winner)).toBe(true);
    expect(missionClaim(db, 'acquire', 'goal', 'branch', loser)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const ONE = '11111111-1111-4111-8111-111111111111', TWO = '22222222-2222-4222-8222-222222222222';
const MIN = 60_000;
const inFolder = (run: (db: string) => void | Promise<void>) => async () => {
  const root = mkdtempSync(join(tmpdir(), 'mission-claim-'));
  try { await run(join(root, 'claims.sqlite')); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('a claim lives while its worker says so, and goes to the next after the silence', inFolder(db => {
  const ask = (owner: string, minute: number) => missionClaim(db, 'acquire', 'goal', 'branch', owner, minute * MIN);
  expect(ask(ONE, 0)).toBe(true);
  for (let minute = 1; minute <= 20; minute++) expect([minute, ask(ONE, minute), ask(TWO, minute)]).toEqual([minute, true, false]);
  expect(ask(TWO, 24)).toBe(false);
  expect(ask(TWO, 25)).toBe(true); // five minutes without a word
  expect(ask(ONE, 26)).toBe(false); // the first is told that it lost the claim
  expect(missionClaim(db, 'release', 'goal', 'branch', ONE)).toBe(false); // and cannot give back what is not its own
  expect(missionClaim(db, 'release', 'goal', 'branch', TWO)).toBe(true);
  expect(ask(ONE, 26)).toBe(true); // a normal end frees at once
}));

test('of several processes that take a silent claim, one wins', inFolder(async db => {
  missionClaim(db, 'acquire', 'goal', 'branch', ONE, 0);
  const code = `import { missionClaim } from ${JSON.stringify(import.meta.resolve('./mission-claim.js'))}; console.log(missionClaim(process.argv[1], 'acquire', 'goal', 'branch', process.argv[2]));`;
  const children = [2, 3, 4, 5].map(n => Bun.spawn([process.execPath, '-e', code, db, String(n).repeat(36)], { stdout: 'pipe', stderr: 'inherit' }));
  const won = await Promise.all(children.map(child => new Response(child.stdout).text()));
  expect(won.map(text => text.trim()).sort()).toEqual(['false', 'false', 'false', 'true']);
}));

test('an unknown goal or branch is never stored, and one from the table of before blocks nothing', inFolder(path => {
  const old = new Database(path, { create: true });
  old.exec('CREATE TABLE mission_claim (goal TEXT NOT NULL, branch TEXT NOT NULL, owner TEXT NOT NULL, PRIMARY KEY(goal, branch))');
  for (const [goal, branch] of [['*', '*'], ['goal', '*'], ['*', 'branch'], ['goal', 'branch']]) old.query('INSERT INTO mission_claim VALUES(?, ?, ?)').run(goal!, branch!, ONE);
  old.close();
  expect(missionClaim(path, 'acquire', 'goal', 'branch', TWO)).toBe(true); // a row without a time is a silent one
  expect(missionClaim(path, 'acquire', 'goal', 'branch', ONE)).toBe(false);
  expect(missionClaim(path, 'acquire', 'other', 'branch', ONE)).toBe(true);
  expect(missionClaim(path, 'acquire', '*', '*', TWO)).toBe(true);
  const now = new Database(path, { readonly: true });
  try { expect(now.query("SELECT count(*) AS n FROM mission_claim WHERE (goal = '*' OR branch = '*') AND (owner <> ? OR seen IS NOT NULL)").get(ONE)).toEqual({ n: 0 }); }
  finally { now.close(); }
}));

test('both mission claim protocols remain available on the same relay', async () => {
  const policy = { ...RELAY_OFF, enabled: true };
  const calls: string[] = [];
  const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'test-token',
    tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw new Error('unexpected provider'); },
    endSession: () => 0, record: () => {},
    missionClaim: () => { calls.push('main'); return { ok: true }; },
    workerMissionClaim: () => { calls.push('worker'); return true; } });
  const post = (body: object) => handler.handle(new Request('http://hq.invalid/v1/brain/relay/mission-claim', {
    method: 'POST', headers: { authorization: 'Bearer test-token' }, body: JSON.stringify(body),
  }));
  const shared = { capsule: 'test-host', goal: 'goal', branch: 'branch' };
  expect((await post({ ...shared, action: 'claim', missionId: 'mission' })).status).toBe(200);
  expect((await post({ ...shared, action: 'acquire', owner: '11111111-1111-4111-8111-111111111111' })).status).toBe(200);
  expect((await post({ ...shared, action: 'release', missionId: 'mission' })).status).toBe(200);
  expect((await post({ ...shared, action: 'release', owner: '11111111-1111-4111-8111-111111111111' })).status).toBe(200);
  expect(calls).toEqual(['main', 'worker', 'main', 'worker']);
});

test('HQ REST claim refuses malformed, unauthenticated and unavailable requests', async () => {
  const policy = { ...RELAY_OFF, enabled: true };
  const make = (fail: boolean) => makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'test-token',
    tailnetPeer: () => '100.64.0.7', refOf: () => null, provider: () => { throw new Error('unexpected provider'); },
    endSession: () => 0, record: () => {}, workerMissionClaim: () => { if (fail) throw new Error('database unavailable'); return true; } });
  const post = (body: unknown, token = 'test-token', fail = false) => make(fail).handle(new Request('http://hq.invalid/v1/brain/relay/mission-claim', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  }));
  const payload = { capsule: 'test-host', action: 'acquire', goal: 'goal', branch: 'branch', owner: '11111111-1111-4111-8111-111111111111' };
  expect((await post(payload, 'wrong')).status).toBe(401);
  expect((await post({ ...payload, goal: '' })).status).toBe(400);
  expect((await post({ ...payload, branch: '' })).status).toBe(400);
  expect((await post({ ...payload, owner: 'unknown' })).status).toBe(400);
  expect((await post(payload, 'test-token', true)).status).toBe(503);
  expect((await post(payload)).status).toBe(200);
});
