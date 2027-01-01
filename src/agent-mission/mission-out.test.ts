import { codexMissionModel } from './mission-model.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { writeSyntheticMissionLease } from '../ux-sim/sim-world/worker/mission-env-lease.js';
import { createFakeFetchDevice } from '../ux-sim/fake-fetch.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Command } from 'commander';
import { LogStore } from '../mss/logging/log-store.js';
import { createMissionOutStore, createProcessAgentRunner, missionChildEnv, registerMissionOutCommand, renderMissionAgentInstructions, runMissionOutWorker, waitForMissionAnswer } from './mission-out.js';
import { createMissionLineStore } from './mission-line.js';
import { headlessCorrectionLedgerPath } from './headless-correction.js';

const missionContract = contractDocumentBlock({
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The mission writes its output', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/agent-mission/mission-out.test.ts', status: 'exists' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Repeat the launch', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Launch a test mission', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
});

// The worker now asks HQ before starting any body. Fake that external service for these worker tests,
// including the CLI subprocess, while keeping the worker and its REST client real.
let fakeClaimServer: ReturnType<typeof Bun.serve>;
const previousClaimUrl = process.env.ELANOUS_BRAIN_RELAY_URL;
const previousClaimToken = process.env.ELANOUS_BRAIN_RELAY_TOKEN;
beforeAll(() => {
  fakeClaimServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ ok: true }) });
  process.env.ELANOUS_BRAIN_RELAY_URL = `http://127.0.0.1:${fakeClaimServer.port}`;
  process.env.ELANOUS_BRAIN_RELAY_TOKEN = 'synthetic-mission-claim-token';
});
afterAll(() => {
  fakeClaimServer?.stop(true);
  if (previousClaimUrl === undefined) delete process.env.ELANOUS_BRAIN_RELAY_URL; else process.env.ELANOUS_BRAIN_RELAY_URL = previousClaimUrl;
  if (previousClaimToken === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; else process.env.ELANOUS_BRAIN_RELAY_TOKEN = previousClaimToken;
});

const spawnMissionProcess = (script: string, options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'] }) => spawn(process.execPath, ['-e', script], options);
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'mission-out-'));
  roots.push(root);
  return root;
};

test('ordinary local worker completes without an HQ URL or token', async () => {
  const root = makeRoot(), store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'Answer the question', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md'), deliverable: 'document' });
  let starts = 0;
  await runMissionOutWorker(root, record.missionId, async mission => {
    starts++;
    writeFileSync(mission.outputPath, 'local answer');
    return { code: 0 };
  }, { relay: { relay: { url: () => undefined, token: () => undefined } } });
  expect(starts).toBe(1);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', result: 'local answer' });
  expect(store.replies(record.missionId).filter(event => event.done)).toHaveLength(1);
});

test('local worker completes in an isolated process with no relay settings', async () => {
  const root = makeRoot(), store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'Answer the question', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md'), deliverable: 'document' });
  const script = `
    import { runMissionOutWorker } from ${JSON.stringify(join(import.meta.dir, 'mission-out.ts'))};
    import { writeFileSync } from 'node:fs';
    await runMissionOutWorker(${JSON.stringify(root)}, ${JSON.stringify(record.missionId)}, async mission => {
      writeFileSync(mission.outputPath, 'isolated answer');
      return { code: 0 };
    });
  `;
  const child = spawnMissionProcess(script, {
    cwd: root, env: { HOME: root, PATH: process.env.PATH ?? '', ELANOUS_STATE_DIR: join(root, 'state') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  child.stderr.resume();
  const exitCode = await new Promise<number | null>((resolveClose, reject) => {
    child.once('error', reject);
    child.once('close', resolveClose);
  });
  expect(exitCode).toBe(0);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', result: 'isolated answer' });
  expect(store.replies(record.missionId).filter(event => event.done)).toHaveLength(1);
});

test('only an HQ that names another living worker stops a mission; one that cannot answer does not', async () => {
  const taken = () => Response.json({ error: { code: 'mission-claim-conflict', status: 409 } }, { status: 409 });
  const cases: [name: string, url: string | undefined, token: string | undefined, answer: () => Response, starts: boolean][] = [
    ['another worker has it', 'http://hq.invalid', 'synthetic', taken, false],
    ['another 409', 'http://hq.invalid', 'synthetic', () => new Response('', { status: 409 }), true],
    ...[400, 401, 404, 503].map(status => [`HTTP ${status}`, 'http://hq.invalid', 'synthetic', () => new Response('{}', { status }), true] as [string, string, string, () => Response, boolean]),
    ['an answer without a word', 'http://hq.invalid', 'synthetic', () => new Response('', { status: 200 }), true],
    ['no network', 'http://hq.invalid', 'synthetic', () => { throw new Error('network down'); }, true],
    ['no lease', 'http://hq.invalid', undefined, taken, true],
    ['no address', undefined, 'synthetic', taken, true],
  ];
  for (const [name, url, token, answer, starts] of cases) {
    const place = makeRoot(), store = createMissionOutStore(place);
    // An empty repository on a branch: the smallest thing that git reads as one.
    for (const dir of ['objects', 'refs']) mkdirSync(join(place, '.git', dir), { recursive: true });
    writeFileSync(join(place, '.git', 'HEAD'), 'ref: refs/heads/fleet/one\n');
    const record = store.create({ agent: 'claude', prompt: `Do the work\n\n${missionContract.replace('"core"', '"goal": "GOAL-ONE", "core"')}`, cwd: place, outputPath: join(place, 'out.tmp'), targetOutputPath: join(place, 'out.md'), deliverable: 'document' });
    let started = false;
    await runMissionOutWorker(place, record.missionId, async mission => { started = true; writeFileSync(mission.outputPath, 'done'); return { code: 0 }; }, {
      relay: { relay: { url: () => url, token: () => token, fetch: (async () => answer()) as unknown as typeof fetch } },
    });
    // How a started mission ends is for its contract to judge, not for the claim.
    const refused = store.read(record.missionId)?.error?.includes('Another worker is running') ?? false;
    expect([name, started, refused]).toEqual([name, starts, !starts]);
  }
});

test('agy worker starts with one output directive and omits the post-submission status check', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({
    agent: 'agy', prompt: 'Complete the task.\nPreserve the details.', cwd: root,
    outputPath: join(root, 'result with spaces.tmp'), targetOutputPath: join(root, 'result.md'),
  });
  const prompts: string[] = [];
  await runMissionOutWorker(root, record.missionId, async (mission, prompt) => {
    prompts.push(prompt);
    writeFileSync(mission.outputPath, 'task result');
    return { code: 0 };
  });
  expect(prompts).toEqual([
    `Directive: Complete the task below, write your final answer to ${JSON.stringify(record.outputPath)}, then end the turn immediately.\n\n${record.prompt}`,
  ]);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', result: 'task result' });
  expect(store.replies(record.missionId).filter((event) => event.done)).toHaveLength(1);
});

test('a body without a session continues open rows in the same folder', async () => {
  const root = makeRoot(), store = createMissionOutStore(root);
  const goal = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Finish the output', security4: 'none', proof: { kind: 'test', ref: 'example.test.ts', status: 'new' } }], edges: [], edges_none_reason: 'none', sim: { device: 'supervisors', status: 'exists' } });
  const record = store.create({ agent: 'agy', prompt: goal, cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md'), deliverable: 'document' });
  const prompts: string[] = [];
  await runMissionOutWorker(root, record.missionId, async (mission, prompt) => {
    prompts.push(prompt); writeFileSync(mission.outputPath, prompts.length === 1 ? 'REST: C1 finish it' : 'finished'); return { code: 0 };
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('REST: C1 finish it');
  expect(prompts[1]).toContain('C1: Finish the output');
  expect(store.read(record.missionId)?.status).toBe('completed');
});

const makeLeasedRoot = (): string => {
  const root = makeRoot();
  writeSyntheticMissionLease(root, 'codex');
  writeSyntheticMissionLease(root, 'claude');
  return root;
};

test('mission hand child env carries the hook mission and attempt identity', () => {
  const missionId = '12345678-1234-4234-8234-123456789abc';
  const env = missionChildEnv('/tmp/mission-hand', missionId, {
    ELANOUS_MISSION_ID: 'stale-mission', ELANOUS_ATTEMPT_ID: 'stale-attempt',
    ELANOUS_HAND_TOKEN: 'stale-token', ELANOUS_HAND_FINAL_LINE_ID: 'stale-line',
    ELANOUS_HAND_RUN_ID: 'stale-run', ELANOUS_HAND_PTY_ID: 'stale-pty',
  }, { token: 'hand-token', attemptId: 'attempt-current', finalLineId: 'line-final', agent: 'codex' });

  expect(env).toMatchObject({
    ELANOUS_MISSION_ID: missionId,
    ELANOUS_ATTEMPT_ID: 'attempt-current',
    ELANOUS_HAND_TOKEN: 'hand-token',
    ELANOUS_HAND_ATTEMPT_ID: 'attempt-current',
    ELANOUS_HAND_FINAL_LINE_ID: 'line-final',
    ELANOUS_HAND_AGENT: 'codex',
  });
  expect(env).not.toHaveProperty('ELANOUS_HAND_RUN_ID');
  expect(env).not.toHaveProperty('ELANOUS_HAND_PTY_ID');
});

test('non-hand mission child env drops inherited hand hook identity', () => {
  const env = missionChildEnv('/tmp/mission-worker', '12345678-1234-4234-8234-123456789abc', {
    ELANOUS_MISSION_ID: 'stale-mission', ELANOUS_ATTEMPT_ID: 'stale-attempt',
    ELANOUS_HAND_TOKEN: 'stale-token', ELANOUS_HAND_ATTEMPT_ID: 'stale-hand-attempt',
    ELANOUS_HAND_FINAL_LINE_ID: 'stale-line', ELANOUS_HAND_AGENT: 'codex',
    ELANOUS_HAND_RUN_ID: 'stale-run', ELANOUS_HAND_PTY_ID: 'stale-pty',
    ELANOUS_RUN_ID: 'ordinary-run', PATH: '/bin',
  });

  for (const key of ['ELANOUS_MISSION_ID', 'ELANOUS_ATTEMPT_ID', 'ELANOUS_HAND_TOKEN', 'ELANOUS_HAND_ATTEMPT_ID',
    'ELANOUS_HAND_FINAL_LINE_ID', 'ELANOUS_HAND_AGENT', 'ELANOUS_HAND_RUN_ID', 'ELANOUS_HAND_PTY_ID']) {
    expect(env).not.toHaveProperty(key);
  }
  expect(env).toMatchObject({ ELANOUS_RUN_ID: 'ordinary-run', PATH: '/bin' });
});

test('mission worker inherits only policy-approved environment names', () => {
  const env = missionChildEnv(makeRoot(), '12345678-1234-4234-8234-123456789abc', {
    PATH: '/bin', OPENAI_API_KEY: 'synthetic', ANTHROPIC_API_KEY: 'synthetic',
    CLAUDE_CODE_OAUTH_TOKEN: 'synthetic', CODEX_HOME: '/ambient/codex',
    CLAUDE_CONFIG_DIR: '/ambient/claude', UNKNOWN_PARENT_VALUE: 'synthetic', ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic',
  });
  expect(env.PATH).toBe('/bin');
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'UNKNOWN_PARENT_VALUE', 'ELANOUS_BRAIN_RELAY_TOKEN']) {
    expect(env).not.toHaveProperty(key);
  }
  // MISSION-LEASE-NATIVE: the CLI homes select the host's native subscription login (codex account rotation).
  expect(env).toMatchObject({ CODEX_HOME: '/ambient/codex', CLAUDE_CONFIG_DIR: '/ambient/claude' });
});

test('mission reply appends ordered progress and final events under the instance state root', async () => {
  const root = makeRoot();
  const emitted: unknown[] = [];
  let tick = 0;
  const store = createMissionOutStore(root, {
    id: () => '12345678-1234-4234-8234-123456789abc',
    now: () => new Date(Date.UTC(2026, 9, 29, 0, 0, tick++)),
    emit: (event) => emitted.push(event),
  });
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const first = await store.reply(record.missionId, 'progress');
  const final = await store.reply(record.missionId, 'answer', true);
  expect([first.sequence, final.sequence]).toEqual([1, 2]);
  expect(store.replies(record.missionId)).toEqual([first, final]);
  expect(emitted).toEqual([first]);
  expect(store.read(record.missionId)).toMatchObject({ status: 'running', doneReceived: true, pendingFinalReply: 'answer' });
  expect(store.read(record.missionId)?.result).toBeUndefined();
  await expect(store.reply(record.missionId, 'second final', true)).rejects.toThrow('최종 답변이 이미 제출됐습니다');
  await expect(store.reply(record.missionId, 'progress after final')).rejects.toThrow('최종 답변이 이미 제출됐습니다');
  writeFileSync(record.outputPath, 'validated answer');
  expect(await store.complete(record.missionId)).toMatchObject({ status: 'completed', result: 'answer' });
  expect(emitted).toEqual([first, final]);
  await expect(store.reply(record.missionId, 'late')).rejects.toThrow('실행 중이 아닙니다');
  expect(store.replies(record.missionId).filter((event) => event.done)).toHaveLength(1);
});

test('mission line metadata and hand graph event share the existing reply ledger row', async () => {
  const store = createMissionOutStore(makeRoot());
  const record = store.create({ agent: 'codex', prompt: 'find a useful tool', cwd: '/repo', outputPath: '/tmp/line.tmp', targetOutputPath: '/tmp/line.md' });
  const event = await store.reply(record.missionId, 'searching', false, {
    attemptId: 'attempt-1', agent: 'codex', lineType: 'progress', source: 'codex-notify', who: 'Codex', what: 'find a useful tool',
  });
  expect(store.replies(record.missionId)).toMatchObject([{
    attemptId: 'attempt-1', lineType: 'progress', source: 'codex-notify',
    graphEvents: [{ seq: 1, type: 'node-added', node: `hand-${record.missionId}`, kind: 'hand', who: 'Codex', what: 'find a useful tool', missionId: record.missionId }],
  }]);
  expect(event.sequence).toBe(1);
});

test('mission lineId makes both progress and final persistence idempotent', async () => {
  const store = createMissionOutStore(makeRoot());
  const record = store.create({ agent: 'codex', prompt: 'find a useful tool', cwd: '/repo', outputPath: '/tmp/line-id.tmp', targetOutputPath: '/tmp/line-id.md' });
  const fields = { lineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', attemptId: 'attempt-idempotent', agent: 'codex' as const, lineType: 'progress' as const, source: 'codex-notify' };
  const first = await store.reply(record.missionId, 'searching', false, fields);
  const replay = await store.reply(record.missionId, 'searching', false, fields);
  expect(replay.sequence).toBe(first.sequence);
  expect(store.replies(record.missionId)).toHaveLength(1);
});

test('worker keeps a validated final reply locally when NEXUS ingress is unavailable and revokes at job end', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  const auth = createMissionLineStore(root).issue({ missionId: record.missionId, attemptId: 'attempt-final', agent: 'codex', who: 'Codex', what: 'do work' });
  const prior = {
    token: process.env.ELANOUS_HAND_TOKEN,
    attemptId: process.env.ELANOUS_HAND_ATTEMPT_ID,
    finalLineId: process.env.ELANOUS_HAND_FINAL_LINE_ID,
    nexusUrl: process.env.ELANOUS_NEXUS_URL,
  };
  process.env.ELANOUS_HAND_TOKEN = auth.token;
  process.env.ELANOUS_HAND_ATTEMPT_ID = auth.attemptId;
  process.env.ELANOUS_HAND_FINAL_LINE_ID = auth.finalLineId;
  process.env.ELANOUS_NEXUS_URL = 'http://127.0.0.1:1';
  try {
    await runMissionOutWorker(root, record.missionId, async (mission) => {
      writeFileSync(mission.outputPath, 'validated answer');
      return { code: 0 };
    });
    expect(store.read(record.missionId)).toMatchObject({ status: 'completed', result: 'validated answer' });
    expect(store.replies(record.missionId)).toMatchObject([{ done: true, lineType: 'final', attemptId: auth.attemptId }]);
    expect(() => createMissionLineStore(root).authorize({ lineId: '99999999-9999-4999-8999-999999999999', missionId: record.missionId, attemptId: auth.attemptId, agent: 'codex', type: 'progress', source: 'test', text: 'late' }, auth.token)).toThrow('mission line unauthorized');
  } finally {
    if (prior.token === undefined) delete process.env.ELANOUS_HAND_TOKEN; else process.env.ELANOUS_HAND_TOKEN = prior.token;
    if (prior.attemptId === undefined) delete process.env.ELANOUS_HAND_ATTEMPT_ID; else process.env.ELANOUS_HAND_ATTEMPT_ID = prior.attemptId;
    if (prior.finalLineId === undefined) delete process.env.ELANOUS_HAND_FINAL_LINE_ID; else process.env.ELANOUS_HAND_FINAL_LINE_ID = prior.finalLineId;
    if (prior.nexusUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = prior.nexusUrl;
  }
});

test('CLI reuses a final already appended by NEXUS when its HTTP response is lost', async () => {
  const root = makeRoot();
  const missionId = '12345678-1234-4234-8234-123456789abc';
  const store = createMissionOutStore(root);
  const record = store.create({ missionId, agent: 'codex', prompt: 'finish task', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  const auth = createMissionLineStore(root).issue({ missionId, attemptId: 'attempt-lost-response', agent: 'codex', who: 'Codex', what: 'finish task' });
  const previous = { token: process.env.ELANOUS_HAND_TOKEN, attemptId: process.env.ELANOUS_HAND_ATTEMPT_ID, finalLineId: process.env.ELANOUS_HAND_FINAL_LINE_ID, agent: process.env.ELANOUS_HAND_AGENT, url: process.env.ELANOUS_NEXUS_URL };
  process.env.ELANOUS_HAND_TOKEN = auth.token;
  process.env.ELANOUS_HAND_ATTEMPT_ID = auth.attemptId;
  process.env.ELANOUS_HAND_FINAL_LINE_ID = auth.finalLineId;
  process.env.ELANOUS_HAND_AGENT = 'codex';
  process.env.ELANOUS_NEXUS_URL = 'http://nexus.test';
  const device = createFakeFetchDevice([{ url: 'http://nexus.test/v1/mission-lines', method: 'POST', response: async (request) => {
    const sent = JSON.parse(String(request.body)) as { lineId: string };
    await store.reply(missionId, 'final answer', true, {
      lineId: sent.lineId, attemptId: auth.attemptId, agent: 'codex', lineType: 'final', source: 'mission-reply', who: 'Codex', what: 'finish task',
    });
    return Response.json({ error: 'response lost after durable append' }, { status: 500 });
  } }]);
  try {
    const output: string[] = [];
    const cli = new Command();
    cli.exitOverride();
    cli.option('--config-dir <dir>');
    registerMissionOutCommand(cli, { stateRoot: () => root, write: (line) => output.push(line), error: (line) => output.push(line) });
    await cli.parseAsync(['node', 'eln', 'mission', 'reply', '--mission', missionId, '--done', 'final answer']);
    expect(JSON.parse(output[0]!)).toMatchObject({ missionId, accepted: true, sequence: 1, done: true });
    expect(store.replies(missionId).filter((event) => event.done)).toHaveLength(1);
    expect(store.replies(missionId)[0]).toMatchObject({ who: 'Codex', what: 'finish task' });
    expect(device.calls()).toHaveLength(1);
  } finally {
    if (previous.token === undefined) delete process.env.ELANOUS_HAND_TOKEN; else process.env.ELANOUS_HAND_TOKEN = previous.token;
    if (previous.attemptId === undefined) delete process.env.ELANOUS_HAND_ATTEMPT_ID; else process.env.ELANOUS_HAND_ATTEMPT_ID = previous.attemptId;
    if (previous.finalLineId === undefined) delete process.env.ELANOUS_HAND_FINAL_LINE_ID; else process.env.ELANOUS_HAND_FINAL_LINE_ID = previous.finalLineId;
    if (previous.agent === undefined) delete process.env.ELANOUS_HAND_AGENT; else process.env.ELANOUS_HAND_AGENT = previous.agent;
    if (previous.url === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = previous.url;
    device.restore();
  }
});

test('cancel is terminal and reply fails closed afterward', async () => {
  const store = createMissionOutStore(makeRoot(), { id: () => '12345678-1234-4234-8234-123456789abc' });
  const record = store.create({ agent: 'claude', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  expect(await store.cancel(record.missionId)).toMatchObject({ record: { status: 'cancelled' }, transitioned: true });
  await expect(store.reply(record.missionId, 'too late')).rejects.toThrow('실행 중이 아닙니다');
});

test('cancel that wins the state lock prevents result publication', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  writeFileSync(record.outputPath, 'private result');
  await store.cancel(record.missionId);
  expect(await store.complete(record.missionId)).toMatchObject({ status: 'cancelled' });
  expect(existsSync(record.targetOutputPath)).toBe(false);
  expect(existsSync(record.outputPath)).toBe(true);
});

test('completion that wins the state lock makes a later cancel a no-op', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  writeFileSync(record.outputPath, 'public result');
  const [completed, cancelled] = await Promise.all([store.complete(record.missionId), store.cancel(record.missionId)]);
  expect(completed.status).toBe('completed');
  expect(cancelled).toMatchObject({ transitioned: false, record: { status: 'completed' } });
  expect(existsSync(record.targetOutputPath)).toBe(true);
  expect(existsSync(record.outputPath)).toBe(false);
});

test('separate completion and cancel processes publish exactly one terminal outcome', async () => {
  const root = makeRoot();
  const id = '12345678-1234-4234-8234-123456789abc';
  const store = createMissionOutStore(root, { id: () => id });
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'race.tmp'), targetOutputPath: join(root, 'race.md') });
  writeFileSync(record.outputPath, 'race result');
  const barrier = join(root, 'start');
  const projectRoot = resolve(import.meta.dir, '../..');
  const childScript = [
    "import { existsSync, writeFileSync } from 'node:fs';",
    "import { createMissionOutStore } from './src/agent-mission/mission-out.js';",
    'const { MISSION_RACE_ACTION: action, MISSION_RACE_ROOT: root, MISSION_RACE_ID: id, MISSION_RACE_BARRIER: barrier, MISSION_RACE_READY: ready } = process.env;',
    "writeFileSync(ready, 'ready');",
    'while (!existsSync(barrier)) await new Promise((resolve) => setTimeout(resolve, 5));',
    'const store = createMissionOutStore(root);',
    "const result = action === 'complete' ? await store.complete(id) : await store.cancel(id);",
    'process.stdout.write(JSON.stringify(result));',
  ].join('\n');
  const startChild = (action: 'complete' | 'cancel') => {
    const ready = join(root, `${action}.ready`);
    const child = spawnMissionProcess(childScript, {
      cwd: projectRoot,
      env: { HOME: root, PATH: process.env.PATH ?? '', MISSION_RACE_ACTION: action, MISSION_RACE_ROOT: root, MISSION_RACE_ID: id, MISSION_RACE_BARRIER: barrier, MISSION_RACE_READY: ready },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    const closed = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveClose) => child.once('close', (code) => resolveClose({ code, stdout, stderr })));
    return { ready, closed };
  };
  const completion = startChild('complete');
  const cancellation = startChild('cancel');
  const readyDeadline = Date.now() + 8_000;
  while (Date.now() < readyDeadline && (!existsSync(completion.ready) || !existsSync(cancellation.ready))) await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
  expect(existsSync(completion.ready) && existsSync(cancellation.ready)).toBe(true);
  writeFileSync(barrier, 'go');
  const outcomes = await Promise.all([completion.closed, cancellation.closed]);
  expect(outcomes.map((outcome) => outcome.code)).toEqual([0, 0]);
  const final = store.read(id)!;
  expect(['completed', 'cancelled']).toContain(final.status);
  expect(existsSync(record.targetOutputPath)).toBe(final.status === 'completed');
  expect(existsSync(record.outputPath)).toBe(final.status === 'cancelled');
});

test('mission reply fails closed on a stale lock and reports its stale state', async () => {
  const root = makeRoot();
  const id = '12345678-1234-4234-8234-123456789abc';
  const store = createMissionOutStore(root, { id: () => id });
  store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const lockPath = join(root, 'agent-missions', `${id}.replies.jsonl.lock`);
  writeFileSync(lockPath, '2147483647\n');
  const stale = new Date(0);
  utimesSync(lockPath, stale, stale);
  await expect(store.reply(id, 'must not write')).rejects.toThrow('자동 회수하지 않았습니다');
  expect(store.lockStale(id)).toBe(true);
  expect(readFileSync(lockPath, 'utf8')).toBe('2147483647\n');
  expect(store.replies(id)).toEqual([]);
});

test('concurrent mission replies serialize sequence and append order', async () => {
  const root = makeRoot();
  const id = '12345678-1234-4234-8234-123456789abc';
  const store = createMissionOutStore(root, { id: () => id });
  store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const events = await Promise.all(Array.from({ length: 8 }, (_, index) => store.reply(id, `progress-${index}`)));
  expect(events.map((event) => event.sequence).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(store.replies(id).map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

test('agent discovery instructions identify progress and final push commands', () => {
  const missionId = '12345678-1234-4234-8234-123456789abc';
  const storeRoot = '/tmp/isolated mission store';
  const instructions = renderMissionAgentInstructions(missionId, storeRoot);
  expect(instructions).toContain(`eln --config-dir '${storeRoot}' mission reply --mission ${missionId} "<message>"`);
  expect(instructions).toContain(`eln --config-dir '${storeRoot}' mission reply --mission ${missionId} --done "<final answer>"`);
  expect(instructions).toContain(`eln --config-dir '${storeRoot}' mission status ${missionId} --json`);
});

test('mission reply accepts explicit mission ID without inherited context in test and prod roots', async () => {
  const originalContext = process.env.ELANOUS_MISSION_CONTEXT;
  const originalStateDir = process.env.ELANOUS_STATE_DIR;
  delete process.env.ELANOUS_MISSION_CONTEXT;
  delete process.env.ELANOUS_STATE_DIR;
  const roots = [
    { universe: 'test', root: makeRoot() },
    { universe: 'prod', root: join(makeRoot(), 'home', '.elanous') },
  ];
  try {
    for (const [index, { root }] of roots.entries()) {
      const id = `12345678-1234-4234-8234-123456789ab${index}`;
      const store = createMissionOutStore(root, { id: () => id });
      store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
      const output: string[] = [];
      const cli = new Command();
      cli.exitOverride();
      cli.option('--config-dir <dir>');
      registerMissionOutCommand(cli, { stateRoot: () => root, write: (line) => output.push(line), error: (line) => output.push(line) });
      await cli.parseAsync(['node', 'eln', '--config-dir', root, 'mission', 'reply', '--mission', id, 'child reply']);
      expect(JSON.parse(output[0]!)).toMatchObject({ missionId: id, accepted: true, sequence: 1, done: false });
      expect(store.replies(id)).toMatchObject([{ missionId: id, text: 'child reply', done: false }]);
    }
  } finally {
    if (originalContext === undefined) delete process.env.ELANOUS_MISSION_CONTEXT;
    else process.env.ELANOUS_MISSION_CONTEXT = originalContext;
    if (originalStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = originalStateDir;
  }
});

test('reply message format reserves ask, answer, and correct without rejecting extension kinds', async () => {
  const store = createMissionOutStore(makeRoot(), { id: () => '12345678-1234-4234-8234-123456789abc' });
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const ask = await store.reply(record.missionId, 'Which base?', false, { kind: 'ask', defaults: 'main', deadline: '2026-10-30T00:00:00Z' });
  const answer = await store.reply(record.missionId, 'Use main.', false, { kind: 'answer' });
  await expect(store.reply(record.missionId, 'Change scope.', false, { kind: 'correct', scope: 'src/agent-mission' })).rejects.toThrow('scope, stop, priority 가 필요');
  const correction = await store.reply(record.missionId, 'Stop and narrow to the CLI.', false, { kind: 'correct', scope: 'src/agent-mission', stop: true, priority: 'P0' });
  const extension = await store.reply(record.missionId, 'Future extension.', false, { kind: 'future-kind' });
  expect(ask).toMatchObject({ kind: 'ask', defaults: 'main', deadline: '2026-10-30T00:00:00Z' });
  expect(answer.kind).toBe('answer');
  expect(correction).toMatchObject({ kind: 'correct', scope: 'src/agent-mission', stop: true, priority: 'P0' });
  expect(extension.kind).toBe('future-kind');
});

test('ask deadline returns its default after expiry and consumes only the matching replyTo answer', async () => {
  const id = '12345678-1234-4234-8234-123456789abd';
  const store = createMissionOutStore(makeRoot(), { id: () => id });
  store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const expiredAsk = await store.reply(id, 'Pick a base: main or release.', false, { kind: 'ask', defaults: 'main', deadline: '1970-01-01T00:00:00.000Z' });
  expect(await waitForMissionAnswer(store, id, expiredAsk, 'main', { now: () => 1_000 })).toEqual({ text: 'main', usedDefault: true });
  const liveAsk = await store.reply(id, 'Should I continue?', false, { kind: 'ask', defaults: 'continue', deadline: '2099-01-01T00:00:00.000Z' });
  await store.reply(id, 'No, stop after the targeted repair.', false, { kind: 'answer', replyTo: liveAsk.sequence });
  expect(await waitForMissionAnswer(store, id, liveAsk, 'continue', { now: () => 1_000 })).toEqual({ text: 'No, stop after the targeted repair.', usedDefault: false });
});

test('non-hand CLI persists reply-to and rejects invalid sequences', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const mission = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'tmp'), targetOutputPath: join(root, 'out') });
  const ask = await store.reply(mission.missionId, 'Which branch?', false, { kind: 'ask', defaults: 'main', deadline: '2099-01-01T00:00:00.000Z' });
  const errors: string[] = [];
  const invoke = async (sequence: string) => {
    const cli = new Command();
    registerMissionOutCommand(cli, { stateRoot: () => root, write: () => {}, error: text => errors.push(text), emit: () => {} });
    await cli.parseAsync(['mission', 'reply', '--mission', mission.missionId, '--kind', 'answer', '--reply-to', sequence, 'feature'], { from: 'user' });
  };
  await invoke(String(ask.sequence));
  expect(createMissionOutStore(root).replies(mission.missionId).at(-1)).toMatchObject({ kind: 'answer', replyTo: ask.sequence, text: 'feature' });
  expect(await waitForMissionAnswer(store, mission.missionId, ask, 'main')).toEqual({ text: 'feature', usedDefault: false });
  const previousExitCode = process.exitCode;
  try {
    await invoke('0');
    expect(errors.join('')).toContain('--reply-to');
    expect(createMissionOutStore(root).replies(mission.missionId)).toHaveLength(2);
  } finally { process.exitCode = previousExitCode ?? 0; }
});

test('stateless CLI accepts two agent replies and status returns both pushed events', async () => {
  const root = makeRoot();
  const id = '12345678-1234-4234-8234-123456789abc';
  const store = createMissionOutStore(root, { id: () => id });
  store.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  const output: string[] = [];
  const cli = new Command();
  cli.exitOverride();
  registerMissionOutCommand(cli, { stateRoot: () => root, write: (line) => output.push(line), error: (line) => output.push(line) });
  await cli.parseAsync(['node', 'eln', 'mission', 'reply', id, 'halfway']);
  await cli.parseAsync(['node', 'eln', 'mission', 'reply', id, '--done', 'finished']);
  writeFileSync(store.read(id)!.outputPath, 'validated output');
  await store.complete(id);
  await cli.parseAsync(['node', 'eln', 'mission', 'status', id, '--json']);
  const status = JSON.parse(output.at(-1)!);
  expect(status).toMatchObject({ id, missionId: id, status: 'done', body: 'finished', artifacts: [store.read(id)!.targetOutputPath], result: 'finished' });
  expect(status.replies.map((event: { sequence: number; text: string; done: boolean }) => [event.sequence, event.text, event.done]))
    .toEqual([[1, 'halfway', false], [2, 'finished', true]]);
});

test('mission reply uses the matching mission context store before the CLI default root', async () => {
  const defaultRoot = makeRoot();
  const missionRoot = makeRoot();
  const id = '12345678-1234-4234-8234-123456789abc';
  const unrelatedId = '22345678-1234-4234-8234-123456789abc';
  const missionStore = createMissionOutStore(missionRoot, { id: () => id });
  const defaultStore = createMissionOutStore(defaultRoot, { id: () => unrelatedId });
  missionStore.create({ agent: 'codex', prompt: 'do work', cwd: '/repo', outputPath: '/tmp/result.tmp', targetOutputPath: '/tmp/result.md' });
  defaultStore.create({ agent: 'codex', prompt: 'other work', cwd: '/repo', outputPath: '/tmp/other.tmp', targetOutputPath: '/tmp/other.md' });
  const originalContext = process.env.ELANOUS_MISSION_CONTEXT;
  process.env.ELANOUS_MISSION_CONTEXT = JSON.stringify({ missionId: id, storeRoot: missionRoot });
  const output: string[] = [];
  const cli = new Command();
  cli.exitOverride();
  registerMissionOutCommand(cli, { stateRoot: () => defaultRoot, emit: () => {}, write: (line) => output.push(line), error: (line) => output.push(line) });
  try {
    await cli.parseAsync(['node', 'eln', 'mission', 'reply', id, '--done', 'reply in mission universe']);
    expect(JSON.parse(output[0]!)).toMatchObject({ missionId: id, accepted: true, sequence: 1, done: true });
    expect(missionStore.replies(id)).toMatchObject([{ missionId: id, text: 'reply in mission universe', done: true }]);
    expect(missionStore.read(id)).toMatchObject({ status: 'running', doneReceived: true });
    expect(defaultStore.read(id)).toBeNull();
    await cli.parseAsync(['node', 'eln', 'mission', 'reply', unrelatedId, '--done', 'reply in default universe']);
    expect(JSON.parse(output[1]!)).toMatchObject({ missionId: unrelatedId, accepted: true, done: true });
    expect(defaultStore.read(unrelatedId)).toMatchObject({ status: 'running', doneReceived: true });
  } finally {
    if (originalContext === undefined) delete process.env.ELANOUS_MISSION_CONTEXT;
    else process.env.ELANOUS_MISSION_CONTEXT = originalContext;
  }
});

test('run usage is available before required run options are provided', async () => {
  const output: string[] = [];
  const cli = new Command();
  cli.exitOverride();
  registerMissionOutCommand(cli, { stateRoot: makeRoot, write: (line) => output.push(line) });
  await cli.parseAsync(['node', 'eln', 'mission', 'run', '--usage']);
  expect(JSON.parse(output[0])).toMatchObject({ args: [], flags: expect.arrayContaining(['--agent codex|claude|agy|grok|subagent|acp-hq-relay', '--out <path>']) });
});

test('run accepts the agy ACP hand and still rejects unknown agents', async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const cli = new Command();
  cli.exitOverride();
  registerMissionOutCommand(cli, { stateRoot: makeRoot, write: (line) => output.push(line), error: (line) => errors.push(line) });
  await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'agy', '--prompt', missionContract, '--out', '/tmp/agy-dry.md', '--dry-run', '--json']);
  expect(JSON.parse(output[0])).toMatchObject({ agent: 'agy', resolved: true });
  process.exitCode = 0;
  await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'grok', '--prompt', missionContract, '--out', '/tmp/grok-dry.md', '--dry-run', '--json']);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ agent: 'grok', resolved: true });
  process.exitCode = 0;
  await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'gemini', '--prompt', 'x', '--out', '/tmp/agy-dry.md', '--dry-run']);
  expect(output.at(-1)).toBe('REFUSED: --agent: codex · claude · agy · grok · subagent · acp-hq-relay\n');
  expect(process.exitCode).toBe(2);
  process.exitCode = 0;
});

test('process runner captures spawn errors while the pid state write is pending', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  const fakeSpawn = (() => {
    const child = Object.assign(new EventEmitter(), { pid: 1234, stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })));
    return child;
  }) as unknown as typeof spawn;
  await expect(createProcessAgentRunner(root, fakeSpawn)(record, 'prompt')).rejects.toThrow('spawn ENOENT');
});

test('claude and codex subprocesses receive their own mission seat, not the parent seat', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const previous = process.env.ELANOUS_TRACK;
  process.env.ELANOUS_TRACK = 'PARENT-SEAT';
  try {
    for (const [agent, missionId] of [
      ['claude', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      ['codex', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
    ] as const) {
      const record = store.create({ missionId, agent, prompt: 'work', cwd: root, outputPath: join(root, `${agent}.tmp`), targetOutputPath: join(root, `${agent}.md`) });
      let actualCommand = '';
      let childTrack: string | undefined;
      const fakeSpawn = ((command: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
        actualCommand = command;
        childTrack = options.env?.ELANOUS_TRACK;
        const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), stdin: { end: () => undefined } });
        queueMicrotask(() => child.emit('close', 0));
        return child;
      }) as unknown as typeof spawn;
      expect(await createProcessAgentRunner(root, fakeSpawn)(record, 'prompt')).toEqual({ code: 0, stderr: '' });
      expect(actualCommand).toBe(agent);
      expect(childTrack).toBe(`MISSION-${missionId}`);
      expect(process.env.ELANOUS_TRACK).toBe('PARENT-SEAT');
    }
    expect(missionChildEnv(root, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', {}).ELANOUS_TRACK)
      .toBe('MISSION-cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previous;
  }
});

test('agent subprocess receives a paired mission ID and store root', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root, { id: () => '12345678-1234-4234-8234-123456789abc' });
  const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  let childEnv: NodeJS.ProcessEnv | undefined;
  const fakeSpawn = ((_command: string, _args: readonly string[], options: { env?: NodeJS.ProcessEnv }) => {
    childEnv = options.env;
    const child = Object.assign(new EventEmitter(), { pid: 1234, stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => child.emit('close', 0));
    return child;
  }) as unknown as typeof spawn;
  await expect(createProcessAgentRunner(root, fakeSpawn)(record, 'prompt')).resolves.toEqual({ code: 0, stderr: '' });
  expect(childEnv?.ELANOUS_STATE_DIR).toBe(root);
  expect(childEnv?.ELANOUS_STATE_DIR_SOURCE).toBeTruthy();
  expect(JSON.parse(childEnv?.ELANOUS_MISSION_CONTEXT ?? '{}')).toEqual({ missionId: record.missionId, storeRoot: root });
});

test('real run CLI exposes progress/final and fails closed when the agent omits its output file', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const fakeBin = join(root, 'bin');
  const fakeCodex = join(fakeBin, 'codex');
  const fakeEln = join(fakeBin, 'eln');
  const cliEntry = resolve(import.meta.dir, '../../bin/elanous.mjs');
  mkdirSync(fakeBin, { recursive: true });
  const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
  const runProcess = (args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> => new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [cliEntry, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolveRun({ code, stdout, stderr }));
});
  const readStatus = async (missionId: string): Promise<Record<string, unknown>> => {
    const record = store.read(missionId);
    if (!record) throw new Error(`mission disappeared: ${missionId}`);
    const replies = store.replies(missionId);
    return {
      id: missionId, missionId,
      status: record.status === 'completed' ? 'done' : record.status,
      ...(record.result !== undefined || record.pendingFinalReply !== undefined ? { body: record.result ?? record.pendingFinalReply } : {}),
      artifacts: record.status === 'completed' ? [target] : [],
      ...(record.result !== undefined ? { result: record.result } : {}),
      replies,
    };
  };
  const readCliStatus = async (missionId: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> => {
    const result = await runProcess(['mission', 'status', missionId, '--json'], env);
    if (result.code !== 0) throw new Error(result.stderr || `status exited ${String(result.code)}`);
    return JSON.parse(result.stdout) as Record<string, unknown>;
  };
  const waitForStatus = async (missionId: string, env: NodeJS.ProcessEnv, terminal: string): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 30_000;
    let latest: Record<string, unknown> | undefined;
    while (Date.now() < deadline) {
      const value = latest = await readStatus(missionId);
      if (value.status === terminal) return readCliStatus(missionId, env);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
    throw new Error(`미션이 ${terminal} 상태가 되지 않았습니다: ${JSON.stringify(latest)}`);
  };
  const waitForProgress = async (missionId: string): Promise<Record<string, unknown>> => {
    // ELAN-WORKDIR-CONTRACT: the fake codex's `eln mission reply` now reaches THIS tree's eln (the contract shim first on PATH) —
    // on main it reached the installed eln first on PATH (12-03 universe leak) · a cold tree eln start is slower under load
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const value = await readStatus(missionId);
      if ((value.replies as Array<{ text: string }>).some((event) => event.text === 'working')) return value;
      if (value.status !== 'running') throw new Error(`progress 전에 미션 종료: ${JSON.stringify(value)}`);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
    throw new Error('미션 진행 답변이 관측되지 않았습니다');
  };
  const target = join(root, 'result.md');
  // PR #53251: the worker measures the contract's core proof before completing.
  // open-rows.ts only measures `bun test <path>` refs containing a slash, so the proof
  // must name a file under a subdirectory of the mission's temporary checkout.
  mkdirSync(join(root, 'fixtures'), { recursive: true });
  writeFileSync(join(root, 'mission-proof-input.txt'), 'fixture ready');
  writeFileSync(join(root, 'fixtures', 'mission-proof.test.ts'), `import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('fixture is ready', () => expect(readFileSync('mission-proof-input.txt', 'utf8')).toBe('fixture ready'));\n`);
  const normalContract = missionContract.replace('bun test src/agent-mission/mission-out.test.ts', 'bun test fixtures/mission-proof.test.ts');
  const fakeCodexScript = [
    '#!/bin/sh',
    'output=""',
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = "--output-last-message" ]; then shift; output="$1"; fi',
    '  shift',
    'done',
    'prompt=$(cat)',
    'mission_id=$(printf "%s\\n" "$prompt" | sed -n \'s/.*mission reply --mission \\([0-9a-f-][0-9a-f-]*\\).*/\\1/p\' | head -1)',
    'store_root=$(printf "%s\\n" "$prompt" | sed -n "s/.*eln --config-dir \'\\(.*\\)\' mission reply --mission.*/\\1/p" | head -1)',
    'env -u ELANOUS_STATE_DIR -u ELANOUS_MISSION_CONTEXT -u ELANOUS_STATE_DIR_SOURCE eln --config-dir "$store_root" mission reply --mission "$mission_id" "working"',
    'while [ ! -f "$store_root/release-$mission_id" ] && [ -d "$store_root" ]; do sleep 0.05; done',
    'case "$prompt" in *missing-output*) env -u ELANOUS_STATE_DIR -u ELANOUS_MISSION_CONTEXT -u ELANOUS_STATE_DIR_SOURCE eln --config-dir "$store_root" mission reply --mission "$mission_id" --done "hidden final"; exit 0;; esac',
    'env -u ELANOUS_STATE_DIR -u ELANOUS_MISSION_CONTEXT -u ELANOUS_STATE_DIR_SOURCE eln --config-dir "$store_root" mission reply --mission "$mission_id" --done "final answer"',
    'printf %s "validated output" > "$output"',
  ].join('\n');
  writeFileSync(fakeCodex, fakeCodexScript, { mode: 0o755 });
  chmodSync(fakeCodex, 0o755);
  writeFileSync(fakeEln, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(cliEntry)} "$@"\n`, { mode: 0o755 });
  chmodSync(fakeEln, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(root, 'home'),
    ELANOUS_CONFIG_DIR: join(root, 'config'),
    ELANOUS_STATE_DIR: root,
    NODE_ENV: 'production',
    PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
    ELANOUS_FAST_ROUTER: '0',
    ELANOUS_NEXUS_URL: 'file:///mission-test-no-nexus',
    // CODEX-MISSION-NAMED: the run names its account — an unnamed codex home is refused before the start
    ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: join(root, 'codex-team'), CODEX_HOME: undefined, LLM_ACCOUNT_POLICY_PACK: undefined,
  };
  mkdirSync(join(root, 'codex-team'), { recursive: true });
  writeFileSync(join(root, 'codex-team', 'auth.json'), '{}');
  // Pin the fixture to a non-HTTP URL: no host-wide NEXUS discovery and the
  // local-ledger fallback is deterministic in parallel HQ sessions.

  const launched = await runProcess(['mission', 'run', '--agent', 'codex', '--prompt', 'normal\n' + normalContract, '--out', target, '--json'], env);
  expect(launched.code, launched.stderr + launched.stdout).toBe(0);
  const missionId = (JSON.parse(launched.stdout) as { missionId: string }).missionId;
  const running = await readStatus(missionId);
  expect(running.status).toBe('running');
  const withProgress = await waitForProgress(missionId);
  expect(withProgress.status).toBe('running');
  writeFileSync(join(root, `release-${missionId}`), 'continue');
  const completed = await waitForStatus(missionId, env, 'done');
  expect(completed).toMatchObject({ id: missionId, missionId, status: 'done', body: 'final answer', artifacts: [target], result: 'final answer' });
  expect(store.read(missionId)?.codexAccount).toEqual({ requested: 'team', used: 'team' });
  expect((completed.replies as Array<{ text: string; done: boolean }>).map((event) => [event.text, event.done]))
    .toEqual([['working', false], ['final answer', true]]);
  const logs = LogStore.openReadOnly(join(root, 'logs', 'logs.db'));
  try {
    const finalRows = logs.query({ exactCategories: ['agent-mission'], events: ['reply'], limit: 100 })
      .map((row) => JSON.parse(row.data ?? 'null') as { missionId?: string; done?: boolean; text?: string });
    expect(finalRows).toContainEqual(expect.objectContaining({ missionId, done: true, text: 'final answer' }));
  } finally { logs.close(); }

  const missing = await runProcess(['mission', 'run', '--agent', 'codex', '--prompt', 'missing-output\n' + normalContract, '--out', join(root, 'missing.md'), '--json'], env);
  expect(missing.code).toBe(0);
  const missingId = (JSON.parse(missing.stdout) as { missionId: string }).missionId;
  const missingRunning = await readStatus(missingId);
  expect(missingRunning.status).toBe('running');
  expect((missingRunning.replies as Array<{ done: boolean }>).some((event) => event.done)).toBe(false);
  await waitForProgress(missingId);
  writeFileSync(join(root, `release-${missingId}`), 'continue');
  const failed = await waitForStatus(missingId, env, 'failed');
  expect(failed).not.toHaveProperty('result');
  expect((failed.replies as Array<{ done: boolean }>).some((event) => event.done)).toBe(false);

}, 60_000);

test('agy handshake timeout -> codex completes same mission with two tried rows and one body.swapped', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'same mission', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: Array<{ agent: string; prompt: string; cwd: string; missionId: string }> = [];
  await runMissionOutWorker(root, record.missionId, async (r, prompt) => {
    calls.push({ agent: r.agent, prompt, cwd: r.cwd, missionId: r.missionId });
    if (r.agent === 'agy') return { code: 1, stderr: 'agy acp timeout-at-handshake: ACP handshake timeout', failureClass: 'timeout-at-handshake', turns: 0 };
    writeFileSync(r.outputPath, 'done');
    return { code: 0 };
  }, { bodyOrder: first => [first, 'codex'] });
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', tried: [{ body: 'agy', class: 'timeout-at-handshake' }, { body: 'codex', class: 'completed' }] });
  expect(calls.map(c => c.agent)).toEqual(['agy', 'codex']);
  expect(calls[1]).toMatchObject({ prompt: calls[0]!.prompt, cwd: root, missionId: record.missionId });
  const rows = readFileSync(join(root, 'agent-missions', `${record.missionId}.worker-events.jsonl`), 'utf8');
  expect(rows.split('\n').filter(line => line.includes('body.swapped'))).toHaveLength(1);
});

test('an asked body that cannot start is never replaced, and the door is not asked', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: string[] = [];
  let asked = 0;
  await runMissionOutWorker(root, record.missionId, async r => { calls.push(r.agent); return { code: 1, stderr: 'agy acp auth: Authentication required', failureClass: 'auth', turns: 0 }; },
    { nextBody: async () => { asked++; return { ok: true, body: { agent: 'codex' } }; } });
  expect({ calls, asked }).toEqual({ calls: ['agy'], asked: 0 });
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', agent: 'agy', error: expect.stringContaining('Authentication required'), tried: [{ body: 'agy', class: 'auth' }] });
});

test('an allowed replacement comes from the door and the record carries its real name and account', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', allowFallback: true, prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const seen: unknown[] = [];
  await runMissionOutWorker(root, record.missionId, async r => {
    seen.push([r.agent, r.account, r.doorChosen]);
    if (r.agent === 'agy') return { code: 1, stderr: 'Authentication required', failureClass: 'auth', turns: 0 };
    writeFileSync(r.outputPath, 'done');
    return { code: 0 };
  }, { nextBody: async (_root, tried) => tried.length === 1 && tried[0]!.agent === 'agy' ? { ok: true, body: { agent: 'codex', account: 'team', doorChosen: true } } : { ok: false, refused: 'none' } });
  expect(seen).toEqual([['agy', undefined, undefined], ['codex', 'team', true]]);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', agent: 'codex', requestedAgent: 'agy', account: 'team' });
});

test('a failure after a turn never swaps bodies', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: string[] = [];
  await runMissionOutWorker(root, record.missionId, async r => {
    calls.push(r.agent);
    return { code: 1, stderr: 'login failed', turns: 1 };
  });
  expect(calls).toEqual(['agy']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', tried: [{ body: 'agy', class: 'failed' }] });
  const events = readFileSync(join(root, 'agent-missions', `${record.missionId}.worker-events.jsonl`), 'utf8');
  expect(events).not.toContain('body.swapped');
});

test.each(['missing', 'expired', 'revoked'] as const)('a %s lease swaps bodies before spawning the rejected agent', async state => {
  const root = makeRoot();
  writeSyntheticMissionLease(root, 'codex');
  if (state === 'expired') writeSyntheticMissionLease(root, 'claude', { expiresAt: 0 });
  if (state === 'revoked') writeSyntheticMissionLease(root, 'claude', { revoked: true });
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      writeFileSync(record.outputPath, 'done');
      child.emit('close', 0);
    });
    return child;
  }) as unknown as typeof spawn;
  // A host without any native login (empty HOME) — only the leases decide.
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn, { PATH: '/bin', HOME: join(root, 'no-login-home') }), { bodyOrder: first => [first, 'codex'] });
  expect(commands).toEqual(['codex']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', tried: [{ body: 'claude', class: 'auth' }, { body: 'codex', class: 'completed' }] });
});

test('an unrelated runner exception is not a spawn failure', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  let calls = 0;
  await runMissionOutWorker(root, record.missionId, async () => { calls++; throw new Error('ENOENT saving state'); });
  expect(calls).toBe(1);
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('ENOENT saving state') });
});

test('worker retries a verified subprocess spawn failure on the next body', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { pid: 1234, stderr: new PassThrough(), stdin: { end: () => undefined } });
    if (commands.length === 1) queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })));
    else queueMicrotask(() => { writeFileSync(record.outputPath, 'done'); child.emit('close', 0); });
    return child;
  }) as unknown as typeof spawn;
  // Exercise the two fake subprocesses regardless of live fallback weights (ACP bypasses fakeSpawn).
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: first => [first, 'claude'] });
  expect(commands).toEqual(['codex', 'claude']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', tried: [{ body: 'codex', class: 'unavailable' }, { body: 'claude', class: 'completed' }] });
});

test('exhausted start failures retain the last reason and attempt every body only once', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: string[] = [];
  await runMissionOutWorker(root, record.missionId, async r => {
    calls.push(r.agent);
    return { code: 1, stderr: `${r.agent} unavailable`, turns: 0 };
  }, { bodyOrder: () => ['agy', 'codex', 'claude'] });
  expect(calls).toEqual(['agy', 'codex', 'claude']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', error: expect.stringContaining('claude unavailable'), tried: [
    { body: 'agy', class: 'unavailable' }, { body: 'codex', class: 'unavailable' }, { body: 'claude', class: 'unavailable' },
  ] });
});

// MISSION-AUTO-HARVEST C2 (#46686 r1): every body try records its structural end — exit code · provider work frames (turn.started is not
// work) · whether the result file was written — the HQ harvester judges «the provider never worked» from these, never from log words
test('a body try records code · provider items · result file — a codex 401 stream has zero items, a working run does not', async () => {
  const runs: Array<[string, string[], number]> = [
    ['codex 401', ['{"type":"thread.started"}', '{"type":"turn.started"}', '{"type":"error","message":"401 Unauthorized"}', '{"type":"turn.failed"}'], 1],
    ['worked then failed', ['{"type":"thread.started"}', '{"type":"turn.started"}', '{"type":"item.started"}', '{"type":"item.completed"}', '{"type":"turn.failed"}'], 1],
    ['a non-JSON line', ['{"type":"turn.started"}', 'panic: something'], 1],
  ];
  const seen: Array<Record<string, unknown>> = [];
  for (const [name, frames, code] of runs) {
    const root = makeLeasedRoot();
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'codex', prompt: name, cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const fakeSpawn = (() => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
      queueMicrotask(() => { child.stdout.write(`${frames.join('\n')}\n`); child.emit('close', code); });
      return child;
    }) as unknown as typeof spawn;
    await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: () => ['codex'] });
    const t = store.read(record.missionId)!.tried!.at(-1)!;
    seen.push({ name, code: t.code, items: t.items, output: t.output });
  }
  expect(seen).toEqual([
    { name: 'codex 401', code: 1, items: 0, output: false },
    { name: 'worked then failed', code: 1, items: 2, output: false },
    { name: 'a non-JSON line', code: 1, items: null, output: false },
  ]);
});

test('codex turn.started prevents body swap on subsequent authentication failure', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      if (command !== 'codex') {
        writeFileSync(record.outputPath, 'unexpected fallback');
        child.emit('close', 0);
        return;
      }
      child.stdout.write('{"type":"turn.started"}\n');
      child.stderr.write('authentication failed');
      child.emit('close', 1);
    });
    return child;
  }) as unknown as typeof spawn;
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn));
  expect(commands).toEqual(['codex']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', tried: [{ body: 'codex' }] });
});

for (const [initial, winner] of [['agy', 'codex'], ['codex', 'claude']] as const) {
  test(`${initial} to ${winner} swap sends exactly one authorized winner final to NEXUS`, async () => {
    const root = makeRoot();
    const store = createMissionOutStore(root);
    const record = store.create({ agent: initial, prompt: 'finish work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
    const previousUrl = process.env.ELANOUS_NEXUS_URL;
    process.env.ELANOUS_NEXUS_URL = 'http://nexus.test';
    const attempts: Array<{ agent: string; token?: string; attemptId?: string }> = [];
    const sent: Array<{ agent: string; attemptId: string; lineId: string }> = [];
    const device = createFakeFetchDevice([{ url: `http://127.0.0.1:${fakeClaimServer.port}/v1/brain/relay/mission-claim`, method: 'POST', response: () => Response.json({ ok: true }) },
      { url: `http://nexus.test/v1/missions/${record.missionId}/line`, method: 'POST', response: async request => {
      const input = JSON.parse(request.body!) as import('./mission-line.js').MissionLineInput;
      const token = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
      createMissionLineStore(root).authorize(input, token);
      sent.push(input);
      const reply = await store.reply(record.missionId, input.text, true, { lineId: input.lineId, attemptId: input.attemptId, agent: input.agent, lineType: 'final', source: input.source });
      return Response.json(reply);
    } }]);
    try {
      await runMissionOutWorker(root, record.missionId, async (attempt, _prompt, line) => {
        attempts.push({ agent: attempt.agent, token: line?.token, attemptId: line?.attemptId });
        if (attempt.agent === initial) return { code: 1, stderr: 'hand unavailable', turns: 0 };
        writeFileSync(attempt.outputPath, 'winner answer');
        return { code: 0 };
      }, { bodyOrder: first => first === 'agy' ? ['agy', 'codex', 'claude'] : ['codex', 'claude', 'agy'] });
      expect(attempts.map(a => a.agent)).toEqual([initial, winner]);
      expect(attempts[1]?.token).toBeTruthy();
      if (initial === 'codex') {
        expect(attempts[0]?.token).toBeTruthy();
        expect(attempts[0]?.token).not.toBe(attempts[1]?.token);
        expect(attempts[0]?.attemptId).not.toBe(attempts[1]?.attemptId);
      }
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ agent: winner, attemptId: attempts[1]?.attemptId });
      expect(store.read(record.missionId)?.status).toBe('completed');
      expect(store.replies(record.missionId).filter(row => row.done)).toMatchObject([{ agent: winner, attemptId: attempts[1]?.attemptId, lineId: sent[0]?.lineId }]);
    } finally {
      if (previousUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = previousUrl;
      device.restore();
    }
  });
}

for (const winnerWrites of [false, true]) {
  test(`startup fallback ${winnerWrites ? 'sends only winner output' : 'rejects stale failed output'}`, async () => {
    const root = makeRoot();
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
    const previousUrl = process.env.ELANOUS_NEXUS_URL;
    process.env.ELANOUS_NEXUS_URL = 'http://nexus.test';
    const sent: string[] = [];
    const calls: string[] = [];
    const device = createFakeFetchDevice([{ url: `http://127.0.0.1:${fakeClaimServer.port}/v1/brain/relay/mission-claim`, method: 'POST', response: () => Response.json({ ok: true }) },
      { url: `http://nexus.test/v1/missions/${record.missionId}/line`, method: 'POST', response: async request => {
      const input = JSON.parse(request.body!) as import('./mission-line.js').MissionLineInput;
      createMissionLineStore(root).authorize(input, request.headers.authorization?.replace(/^Bearer /, '') ?? '');
      sent.push(input.text);
      return Response.json(await store.reply(record.missionId, input.text, true, { lineId: input.lineId, attemptId: input.attemptId, agent: input.agent }));
    } }]);
    try {
      await runMissionOutWorker(root, record.missionId, async attempt => {
        calls.push(attempt.agent);
        if (attempt.agent === 'agy') {
          writeFileSync(attempt.outputPath, 'failed body output');
          return { code: 1, failureClass: 'timeout-at-handshake', stderr: 'ACP handshake timeout', turns: 0 };
        }
        if (winnerWrites) writeFileSync(attempt.outputPath, 'winner output');
        return { code: 0 };
      }, { bodyOrder: first => [first, 'codex'] });
      expect(calls).toEqual(['agy', 'codex']);
      expect(store.read(record.missionId)?.status).toBe(winnerWrites ? 'completed' : 'failed');
      expect(sent).toEqual(winnerWrites ? ['winner output'] : []);
      expect(store.replies(record.missionId).filter(row => row.done).map(row => row.text)).toEqual(winnerWrites ? ['winner output'] : []);
      expect(existsSync(record.targetOutputPath)).toBe(winnerWrites);
      if (winnerWrites) expect(readFileSync(record.targetOutputPath, 'utf8')).toBe('winner output');
    } finally {
      if (previousUrl === undefined) delete process.env.ELANOUS_NEXUS_URL; else process.env.ELANOUS_NEXUS_URL = previousUrl;
      device.restore();
    }
  });
}

test('startup fallback stops if failed output cannot be removed', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: string[] = [];
  await runMissionOutWorker(root, record.missionId, async attempt => {
    calls.push(attempt.agent);
    mkdirSync(attempt.outputPath);
    return { code: 1, failureClass: 'timeout-at-handshake', stderr: 'ACP handshake timeout', turns: 0 };
  });
  expect(calls).toEqual(['agy']);
  expect(store.read(record.missionId)?.status).toBe('failed');
  expect(store.replies(record.missionId).filter(row => row.done)).toHaveLength(0);
  expect(existsSync(record.targetOutputPath)).toBe(false);
});

test('unrecognized stdout frames before a failure keep turns unknown and never swap', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      child.stdout.write('{"type":"system","subtype":"init"}\n{"type":"user","message":"tool result"}\n');
      child.stderr.write('authentication failed');
      child.emit('close', 1);
    });
    return child;
  }) as unknown as typeof spawn;
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: first => [first, 'codex', 'agy'] });
  expect(commands).toEqual(['claude']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'failed', tried: [{ body: 'claude', class: 'failed' }] });
});

test('exhausted start failures skip headless correction reruns — each body runs once', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const calls: string[] = [];
  // a pending parent correction would otherwise rerun the last body
  const ledger = headlessCorrectionLedgerPath(root, record.missionId);
  mkdirSync(dirname(ledger), { recursive: true });
  writeFileSync(ledger, `${JSON.stringify({ type: 'mission.correction', lineId: 'c1', missionId: record.missionId, text: 'try again', scope: 'all', stop: false, priority: 'normal', actor: 'human', createdAt: new Date().toISOString() })}\n`);
  await runMissionOutWorker(root, record.missionId, async attempt => { calls.push(attempt.agent); return { code: 1, stderr: 'ACP handshake timeout', turns: 0 }; },
    { bodyOrder: first => [first, 'codex'] });
  expect(calls).toEqual(['agy', 'codex']);
  const result = store.read(record.missionId)!;
  expect(result.status).toBe('failed');
  expect(result.error).toContain('human intervention required');
});

test('a claude result frame alone is not proof of no turn — no swap', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      child.stdout.write('{"type":"system","subtype":"init"}\n{"type":"result","subtype":"error_during_execution","is_error":true}\n');
      child.stderr.write('authentication failed');
      child.emit('close', 1);
    });
    return child;
  }) as unknown as typeof spawn;
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: first => [first, 'codex', 'agy'] });
  expect(commands).toEqual(['claude']);
  expect(store.read(record.missionId)?.status).toBe('failed');
});

test('an unrecognized system subtype is not proof of no turn — no swap', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      child.stdout.write('{"type":"system","subtype":"init"}\n{"type":"system","subtype":"compact_boundary"}\n');
      child.stderr.write('authentication failed');
      child.emit('close', 1);
    });
    return child;
  }) as unknown as typeof spawn;
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: first => [first, 'codex', 'agy'] });
  expect(commands).toEqual(['claude']);
});

test('only system/init before an auth failure is a proven start failure — swaps', async () => {
  const root = makeLeasedRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const commands: string[] = [];
  const fakeSpawn = ((command: string) => {
    commands.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined } });
    queueMicrotask(() => {
      if (command === 'claude') { child.stdout.write('{"type":"system","subtype":"init"}\n'); child.stderr.write('not logged in'); child.emit('close', 1); return; }
      writeFileSync(record.outputPath, 'done');
      child.emit('close', 0);
    });
    return child;
  }) as unknown as typeof spawn;
  await runMissionOutWorker(root, record.missionId, createProcessAgentRunner(root, fakeSpawn), { bodyOrder: first => [first, 'codex', 'agy'] });
  expect(commands).toEqual(['claude', 'codex']);
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', tried: [{ body: 'claude', class: 'auth' }, { body: 'codex', class: 'completed' }] });
});

describe('mission launch working directory', () => {
  let cwd: string;
  let exitCode: typeof process.exitCode;
  let previousHq: string | undefined;
  beforeEach(() => {
    cwd = process.cwd();
    exitCode = process.exitCode;
    previousHq = process.env.ELANOUS_HQ_ROOT;
    process.env.ELANOUS_HQ_ROOT = makeRoot();
  });
  afterEach(() => {
    process.chdir(cwd);
    process.exitCode = exitCode ?? 0;
    if (previousHq === undefined) delete process.env.ELANOUS_HQ_ROOT;
    else process.env.ELANOUS_HQ_ROOT = previousHq;
  });

  test('only a seat-state directory enables HQ lint in the same temporary cwd', async () => {
    // preload-isolation.ts places tmpdir() under <repo>/.elanous-test when the runner's TMPDIR is inside ~/.elanous;
    // use /tmp so findElanousRepoRoot(cwd) does not walk up into the checkout.
    const outside = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'mission-out-outside-'));
    roots.push(outside);
    process.chdir(outside);
    const marker = join(process.env.ELANOUS_HQ_ROOT!, 'seat-state');
    async function launch() {
      const cli = new Command();
      let output = '';
      let errors = '';
      registerMissionOutCommand(cli, { write: text => { output += text; }, error: text => { errors += text; } });
      await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--prompt', 'Summarize this note.', '--out', 'result.md', '--dry-run', '--json']);
      return { output, errors };
    }
    expect(JSON.parse((await launch()).output).resolved).toBe(true);
    writeFileSync(marker, '');
    expect(JSON.parse((await launch()).output).resolved).toBe(true);
    rmSync(marker);
    mkdirSync(marker);
    expect(JSON.parse((await launch()).output).reason).toContain('PrinciplesRefusedError: principles-lint core-edge-proof @launch');
    expect(process.exitCode).toBe(1);
  });

  test('plain prompt outside the source tree reaches the worker even in a same-name package', async () => {
    const root = makeRoot();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'elanous' }));
    const cli = new Command();
    let started: string | undefined;
    let output = '';
    registerMissionOutCommand(cli, {
      stateRoot: () => root,
      startWorker: (_, id) => { started = id; return process.pid; },
      write: text => { output += text; },
    });
    process.chdir(root);
    await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--prompt', 'Summarize this note.', '--out', 'result.md', '--json']);
    expect(started).toBeDefined();
    expect(JSON.parse(output)).toMatchObject({ missionId: started, status: 'running' });
  });

  test('mission run still enforces the launch contract from a source subdirectory', async () => {
    const cli = new Command();
    let output = '';
    registerMissionOutCommand(cli, { write: text => { output += text; } });
    process.chdir(import.meta.dir);
    await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'codex', '--prompt', 'Summarize this note.', '--out', 'result.md', '--dry-run']);
    expect(output).toContain('REFUSED: PrinciplesRefusedError: principles-lint core-edge-proof @launch');
    expect(process.exitCode).toBe(1);
  });
});


test('durable multiple ask timeouts prefix published final report and survive reopening', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'out.tmp'), targetOutputPath: join(root, 'out.md') });
  const a = await store.reply(record.missionId, 'first?', false, { kind: 'ask', defaults: 'main', deadline: '1970-01-01T00:00:00.000Z' });
  const b = await store.reply(record.missionId, 'second?', false, { kind: 'ask', defaults: 'safe', deadline: '1970-01-01T00:00:00.000Z' });
  await Promise.all([waitForMissionAnswer(store, record.missionId, a, 'main'), waitForMissionAnswer(store, record.missionId, a, 'main')]);
  await waitForMissionAnswer(store, record.missionId, b, 'safe');
  expect(createMissionOutStore(root).replies(record.missionId).filter(e => e.kind === 'ask-timeout')).toHaveLength(2);
  await store.reply(record.missionId, 'late answer', false, { kind: 'answer', replyTo: a.sequence });
  expect(await waitForMissionAnswer(store, record.missionId, a, 'main', { now: () => 0 })).toEqual({ text: 'main', usedDefault: true });
  writeFileSync(record.outputPath, 'actual report');
  await store.reply(record.missionId, 'actual report', true);
  const done = await store.complete(record.missionId);
  expect(done.result).toBe('질문 미응답 · 기본값 main 로 진행\n질문 미응답 · 기본값 safe 로 진행\nactual report');
  expect(readFileSync(record.targetOutputPath, 'utf8')).toBe(done.result!);
});

test('ask gets a durable ten minute default deadline', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root, { now: () => new Date('2026-01-01T00:00:00Z') });
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'tmp'), targetOutputPath: join(root, 'out') });
  const ask = await store.reply(record.missionId, 'question', false, { kind: 'ask', defaults: 'yes' });
  expect(ask.deadline).toBe('2026-01-01T00:10:00.000Z');
});


test('deadline-boundary correction retains all metadata and persists final timeout notices before completion', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  const record = store.create({ agent: 'agy', prompt: 'work', cwd: root, outputPath: join(root, 'tmp'), targetOutputPath: join(root, 'out') });
  const ask = await store.reply(record.missionId, 'question', false, { kind: 'ask', defaults: 'main', deadline: '1970-01-01T00:00:00.000Z' });
  await store.reply(record.missionId, 'change course', false, { kind: 'correct', replyTo: ask.sequence, scope: 'branch', stop: false, priority: 'high', lineId: '11111111-aaaa-4bbb-8ccc-000000000002' });
  expect(await waitForMissionAnswer(store, record.missionId, ask, 'main', { now: () => 0 })).toEqual({ text: 'change course', usedDefault: false, kind: 'correct', scope: 'branch', stop: false, priority: 'high', lineId: '11111111-aaaa-4bbb-8ccc-000000000002' });
  const second = await store.reply(record.missionId, 'another question', false, { kind: 'ask', defaults: 'safe', deadline: '1970-01-01T00:00:00.000Z' });
  await waitForMissionAnswer(store, record.missionId, second, 'safe', { now: () => 0 });
  const final = await store.reply(record.missionId, 'result', true);
  const expected = '질문 미응답 · 기본값 safe 로 진행\nresult';
  expect(final.text).toBe(expected);
  expect(createMissionOutStore(root).replies(record.missionId).find(e => e.done)?.text).toBe(expected);
  writeFileSync(record.outputPath, 'result');
  expect((await store.complete(record.missionId)).result).toBe(expected);
});

test('MISSION-AGENT-GROK: --agent accepts grok and scrubGrokBillingEnv shuts the xAI key door', async () => {
  const { scrubGrokBillingEnv, GROK_MISSION_ARGS } = await import('./mission-out.js');
  const env: Record<string, string | undefined> = { XAI_API_KEY: 'a', GROK_API_KEY: 'b', GROK_CODE_XAI_API_KEY: 'c', PATH: '/bin' };
  scrubGrokBillingEnv(env);
  expect(env).toEqual({ PATH: '/bin', GROK_DISABLE_API_KEY_AUTH: '1' });
  expect([...GROK_MISSION_ARGS]).toEqual(['-p', '--output-format', 'stream-json', '--always-approve']);
});

test('CODEX-MISSION-RUNS-ITS-MODEL: a codex mission nobody named a model for is started on the policy model, also when it goes on', async () => {
  const root = makeLeasedRoot(), store = createMissionOutStore(root), home = join(root, 'codex-home');
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'auth.json'), '{}');
  const seen: string[][] = [];
  const fakeSpawn = ((_command: string, given: readonly string[]) => {
    seen.push([...given]);
    const child = Object.assign(new EventEmitter(), { pid: 1234, stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined }, kill: () => true });
    setTimeout(() => child.emit('close', 0), 5);
    return child;
  }) as unknown as typeof spawn;
  const ports = { accounts: () => [{ account: 'team', homes: [home] }], pace: () => ({}), hasLogin: () => true, home: () => root };
  const session = { id: 'thread-1', home, account: null };
  for (const continues of [undefined, { missionId: 'prior', session }]) {
    const record = store.create({ agent: 'codex', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md'), ...(continues ? { continues } : {}) });
    await createProcessAgentRunner(root, fakeSpawn, { HOME: root, PATH: '/bin', CODEX_HOME: home }, ports)(record, 'prompt');
  }
  const started = ['exec', '-m', codexMissionModel('team')!, '-c', 'model_reasoning_effort="high"'];
  expect(seen.map(a => a.slice(0, 5))).toEqual([started, started]);
  expect(seen[1]!.slice(-3)).toEqual(['resume', 'thread-1', '-']);
});

test('a mission asked for one model stops when another answers, and records the one that did', async () => {
  const root = makeLeasedRoot(), store = createMissionOutStore(root);
  const record = store.create({ agent: 'claude', model: 'claude-opus-5-5', prompt: 'do work', cwd: root, outputPath: join(root, 'result.tmp'), targetOutputPath: join(root, 'result.md') });
  let args: readonly string[] = [], killed = 0;
  const fakeSpawn = ((_command: string, given: readonly string[]) => {
    args = given;
    const child = Object.assign(new EventEmitter(), { pid: 1234, stdout: new PassThrough(), stderr: new PassThrough(), stdin: { end: () => undefined }, kill: () => { killed++; child.emit('close', null); return true; } });
    setTimeout(() => child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-5' } })}\n`), 20);
    return child;
  }) as unknown as typeof spawn;
  await expect(createProcessAgentRunner(root, fakeSpawn)(record, 'prompt')).rejects.toThrow('mission-model-mismatch: claude-opus-5-5 was asked for and claude-sonnet-5 answered');
  expect(args.slice(0, 2)).toEqual(['--model', 'claude-opus-5-5']); expect(killed).toBe(1);
  expect(store.read(record.missionId)?.answeredModel).toBe('claude-sonnet-5');
});

test('mission run refuses identical unnamed goals until completion', async () => {
  const root = makeRoot();
  const store = createMissionOutStore(root);
  let starts = 0;
  const launch = async (prompt: string) => {
    let output = '';
    const cli = new Command();
    const exit = process.exitCode;
    registerMissionOutCommand(cli, { stateRoot: () => root, startWorker: () => { starts++; return process.pid; }, write: text => { output += text; }, error: () => {} });
    try {
      await cli.parseAsync(['node', 'eln', 'mission', 'run', '--agent', 'agy', '--prompt', prompt, '--workdir', root, '--out', join(root, 'result'), '--json']);
      return JSON.parse(output);
    } finally { process.exitCode = exit ?? 0; }
  };
  const first = await launch(`First goal\n${missionContract}`);
  expect(first.status).toBe('running');
  const duplicate = await launch(`First goal\n${missionContract}`);
  expect(duplicate).toMatchObject({ refused: true, missionId: first.missionId });
  expect(starts).toBe(1);
  const other = await launch(`Different goal\n${missionContract}`);
  expect(other.status).toBe('running');
  const record = store.read(first.missionId)!;
  writeFileSync(record.outputPath, 'finished');
  await store.complete(first.missionId);
  expect((await launch(`First goal\n${missionContract}`)).status).toBe('running');
  expect(starts).toBe(3);
});

test('mission run keeps identical file prompts independent across real server workdirs', async () => {
  const root = makeRoot();
  const projectRoot = resolve(import.meta.dir, '../..');
  const promptFile = join(root, 'summarize.prompt');
  const repoA = join(root, 'repository-a');
  const repoB = join(root, 'repository-b');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  writeFileSync(promptFile, 'Summarize this repository.');
  const wrapper = join(root, 'mission-entry.mjs');
  writeFileSync(wrapper, [
    `const { Command } = await import(${JSON.stringify(import.meta.resolve('commander'))});`,
    `const { registerMissionOutCommand } = await import(${JSON.stringify(new URL('./mission-out.ts', import.meta.url).href)});`,
    'const cli = new Command();',
    "registerMissionOutCommand(cli, { stateRoot: () => process.env.MISSION_REAL_STATE, startWorker: () => process.pid, write: text => process.stdout.write(text), error: text => process.stderr.write(text) });",
    'await cli.parseAsync(process.argv);',
  ].join('\n'));
  const launch = async (workdir: string, out: string) => {
    const startedAt = Date.now();
    const child = await simCli(['mission', 'run', '--agent', 'agy', '--prompt-file', promptFile, '--workdir', workdir, '--out', out, '--json'], {
      mode: 'spawn', entrypoint: wrapper, injectTestFlag: false, stateRoot: root, cwd: projectRoot,
      allowPaths: [['mission', 'run']], env: { HOME: root, MISSION_REAL_STATE: root },
    });
    return { result: JSON.parse(child.stdout), elapsedMs: Date.now() - startedAt, stderr: child.stderr, exitCode: child.exitCode };
  };
  const independent = await Promise.all([
    launch(repoA, join(repoA, 'result.md')),
    launch(repoB, join(repoB, 'result.md')),
  ]);
  expect(independent.map(run => run.result.status).sort()).toEqual(['running', 'running']);
  expect(independent.every(run => Number.isFinite(run.elapsedMs))).toBe(true);
  const duplicate = await launch(repoA, join(repoA, 'duplicate.md'));
  expect(duplicate.exitCode).toBe(1);
  expect(duplicate.result).toMatchObject({ refused: true, reason: 'A mission with this goal is already running' });
  expect(duplicate.result.missionId).toBe(independent[0]!.result.missionId);
});
