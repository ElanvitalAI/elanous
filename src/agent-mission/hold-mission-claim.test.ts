import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { RelayAdmission } from '../llm/brain-relay/admission.js';
import { missionClaim } from '../llm/brain-relay/mission-claim.js';
import { RELAY_OFF } from '../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../llm/brain-relay/server.js';
import { holdMissionClaim, MissionClaimedError } from './hq-relay-mission.js';
import type { MissionOutRecord } from './mission-out.js';

const proof = { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } as const;
const contract = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'GOAL-ONE', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'One worker', security4: 'none', proof }], edges: [{ id: 'E1', case: 'another', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Two workers', proof }] });
const mission = (missionId: string, prompt = contract) => ({ missionId, prompt }) as MissionOutRecord;

const ends: (() => unknown)[] = [];
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end(); });

/** The real claim door of HQ with its own table and a clock the test moves. */
function hq() {
  const root = mkdtempSync(join(tmpdir(), 'hold-claim-')), policy = { ...RELAY_OFF, enabled: true };
  const state = { minutes: Number(), asked: [] as string[], rows: [] as string[], down: false };
  const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'synthetic', tailnetPeer: () => '100.64.0.7',
    refOf: () => null, provider: () => { throw new Error('unused'); }, endSession: () => 0, record: row => { state.rows.push(String(row.code)); },
    workerMissionClaim: (action, goal, branch, owner) => missionClaim(join(root, 'claims.sqlite'), action, goal, branch, owner, state.minutes * 60_000) });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    state.asked.push((await request.clone().json() as { action: string }).action);
    return state.down ? new Response('', { status: 503 }) : await handler.handle(request);
  } });
  ends.push(() => { server.stop(true); rmSync(root, { recursive: true, force: true }); });
  return { state, url: `http://127.0.0.1:${server.port}` };
}
const lines = () => { const said: string[] = []; return { said, log: (event: string) => { said.push(event); } }; };
const until = async (ready: () => boolean) => { for (let i = 0; i < 400 && !ready(); i++) await Bun.sleep(10); expect(ready()).toBe(true); };

test('two living workers of one goal: the second is refused; a normal end frees at once', async () => {
  const { url } = hq(), deps = { url: () => url, token: () => 'synthetic' };
  const release = await holdMissionClaim(mission('first'), 'branch', deps);
  await expect(holdMissionClaim(mission('second'), 'branch', deps)).rejects.toBeInstanceOf(MissionClaimedError);
  await (await holdMissionClaim(mission('first'), 'branch', deps))(); // the same mission started again is not in its own way
  await release();
  await (await holdMissionClaim(mission('second'), 'branch', deps))();
});

test('the goal of a killed worker starts again after the silence, not before', async () => {
  const { url, state } = hq(), deps = { url: () => url, token: () => 'synthetic' };
  const code = `import { holdMissionClaim } from ${JSON.stringify(import.meta.resolve('./hq-relay-mission.js'))};
    await holdMissionClaim(${JSON.stringify(mission('killed'))}, 'branch', { url: () => ${JSON.stringify(url)}, token: () => 'synthetic' });
    console.log('held'); await Bun.sleep(60000);`;
  const worker = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'inherit' });
  await worker.stdout.getReader().read();
  worker.kill('SIGKILL'); await worker.exited;
  state.minutes = 4;
  await expect(holdMissionClaim(mission('next'), 'branch', deps)).rejects.toBeInstanceOf(MissionClaimedError);
  state.minutes = 5;
  await (await holdMissionClaim(mission('next'), 'branch', deps))();
}, 60_000);

test('a worker keeps its claim by asking again; one that lost it says so once, goes on, and takes nothing back', async () => {
  const { url, state } = hq(), { said, log } = lines(), other = { url: () => url, token: () => 'synthetic', log: () => {} };
  let cut = false;
  const release = await holdMissionClaim(mission('first'), 'branch', { ...other, log, fetch: (async (input, init) => {
    if (cut) throw new Error('no network');
    return fetch(input as string, init);
  }) as typeof fetch }, {}, 20);
  state.minutes = 4;
  const before = state.asked.length; await until(() => state.asked.length >= before + 2);
  state.minutes = 8; // long after its first word, but it was heard in between
  await expect(holdMissionClaim(mission('second'), 'branch', other)).rejects.toBeInstanceOf(MissionClaimedError);
  expect(state.rows.filter(code => code === 'mission-claim-acquire')).toHaveLength(1); // no row for every minute
  cut = true; await Bun.sleep(100);
  state.minutes = 20;
  const second = await holdMissionClaim(mission('second'), 'branch', other, {}, 1_000_000);
  cut = false;
  await until(() => said.length > 0);
  const asked = state.asked.length; await Bun.sleep(100);
  await release();
  expect([state.asked.length, said]).toEqual([asked, ['mission-claim-lost']]);
  await expect(holdMissionClaim(mission('third'), 'branch', other)).rejects.toBeInstanceOf(MissionClaimedError);
  await second();
});

test('an unknown goal or branch asks for nothing; an HQ that cannot answer is one line and the mission goes on', async () => {
  const { url, state } = hq(), unknown = lines();
  await (await holdMissionClaim(mission('a', 'Make a change'), 'branch', { url: () => url, token: () => 'synthetic', log: unknown.log }))();
  await (await holdMissionClaim(mission('b'), '', { url: () => url, token: () => 'synthetic', log: unknown.log }))();
  expect([state.asked, unknown.said]).toEqual([[], ['mission-claim-none', 'mission-claim-none']]);
  for (const answer of [400, 404, 409, 503, 0]) {
    const { said, log } = lines(); let asked = 0;
    const release = await holdMissionClaim(mission('c'), 'branch', { url: () => 'http://old-hq.invalid', token: () => 'synthetic', log,
      fetch: (async () => { asked++; if (!answer) throw new Error('no network'); return new Response('{}', { status: answer }); }) as unknown as typeof fetch }, {}, 10);
    await until(() => asked >= 3);
    await release();
    const after = asked; await Bun.sleep(40);
    expect([answer, asked, said]).toEqual([answer, after, ['mission-claim-unheard']]);
  }
});

test('a renewal on its way never takes the claim again after the end, and never keeps the process alive', async () => {
  const { url, state } = hq(); let slow: (() => void) | undefined;
  const release = await holdMissionClaim(mission('first'), 'branch', { url: () => url, token: () => 'synthetic', fetch: (async (input, init) => {
    if (JSON.parse(String(init?.body)).renew) await new Promise<void>(resolve => { slow = resolve; });
    return fetch(input as string, init);
  }) as typeof fetch }, {}, 10);
  await until(() => !!slow);
  const ended = release(); await Bun.sleep(30); slow!(); await ended;
  expect(state.asked.at(-1)).toBe('release');
  await (await holdMissionClaim(mission('second'), 'branch', { url: () => url, token: () => 'synthetic' }))();

  const code = `import { holdMissionClaim } from ${JSON.stringify(import.meta.resolve('./hq-relay-mission.js'))};
    await holdMissionClaim(${JSON.stringify(mission('left'))}, 'other', { url: () => ${JSON.stringify(url)}, token: () => 'synthetic' });`;
  const left = Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'inherit' });
  expect(await Promise.race([left.exited, Bun.sleep(30_000).then(() => 'still there')])).toBe(0);
}, 60_000);
