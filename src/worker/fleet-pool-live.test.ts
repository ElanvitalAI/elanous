import { expect, test } from 'bun:test';
import { runCliBody } from './fleet-pool-cli-body.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLiveWorld, runFleetPool, shortHost } from './fleet-pool-live.js';
import { loadFleetPoolPolicy, placeTask } from './fleet-pool.js';

test('the live world reads per-host login facts again and never admits a held CLI', async () => {
  const policy = loadFleetPoolPolicy();
  const capacity = { ramTotalMb: 16384, ramFreeMb: 8192, cpus: 4, load1: 0 };
  let held = true;
  let clock = 0;
  const world = createLiveWorld({
    hosts: ['worker-a'], universe: 'prod', policy, goingAwayDir: '/nonexistent',
    probe: async () => capacity,
    cliProbe: async () => [
      { cli: 'claude', payer: 'claude' },
      { cli: 'agy', payer: 'agy', reason: held ? 'gatekeeper' : undefined },
    ],
    now: () => clock,
  });
  const placement = () => placeTask({ bodies: world.bodies(), avoid: new Set(), loads: new Map(), payerLive: 0, gate: null, policy,
    env: { taskId: 't', description: 't', prompt: 't', payer: 'agy', universe: 'prod', bodies: ['hetero-cli'] } });
  await world.refresh(new Set());
  expect(world.bodies().filter((b) => b.kind === 'hetero-cli' && b.online).map((b) => b.cli)).toEqual(['claude']);
  expect(placement()).toEqual({ kind: 'wait', reason: 'gatekeeper' });
  held = false;
  clock += 1;
  await world.refresh(new Set(['worker-a']));
  expect(placement()).toMatchObject({ kind: 'run', body: { ...capacity, cli: 'agy', payer: 'agy', cliProbe: { at: 1 } } });
});

test('the live runner passes the prompt verbatim to the selected CLI command', async () => {
  const policy = loadFleetPoolPolicy();
  const prompt = "two lines\nwith 'quotes' and $(exit 1)";
  const body = { id: 'worker-a/claude', host: 'worker-a', kind: 'hetero-cli', cli: 'claude', payer: 'claude', universe: 'prod', online: true } as const;
  const command = [process.execPath, '-e', 'process.stdout.write(process.argv.at(-1))', '--'];
  const state = mkdtempSync(join(tmpdir(), 'fleet-cli-state-'));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    const result = await runCliBody({ taskId: 'task', description: 'task', prompt, payer: null, universe: 'prod' },
      body, { signal: new AbortController().signal, attempt: 1, heartbeat() {}, checkpoint() {} },
      { ...policy.cliCommands, claude: command }, true, 1000);
    expect(result).toMatchObject({ ok: true, output: prompt });
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
    rmSync(state, { recursive: true, force: true });
  }
});

test('a successful prompt delivers a workspace containing its generated file', async () => {
  const state = mkdtempSync(join(tmpdir(), 'fleet-cli-state-'));
  const previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  try {
    const policy = loadFleetPoolPolicy();
    const body = { id: 'worker-a/claude', host: 'worker-a', kind: 'hetero-cli', cli: 'claude', payer: 'claude', universe: 'prod', online: true } as const;
    const command = [process.execPath, '-e', "await Bun.write('generated.txt', process.argv.at(-1)); console.log(process.cwd())", '--'];
    const result = await runCliBody({ taskId: 'artifact', description: 'artifact', prompt: 'generated content', payer: null, universe: 'prod' },
      body, { signal: new AbortController().signal, attempt: 1, heartbeat() {}, checkpoint() {} },
      { ...policy.cliCommands, claude: command }, true, 1000);
    expect(result.ok).toBe(true);
    expect(await Bun.file(join(result.output.trim(), 'generated.txt')).text()).toBe('generated content');
    expect(result.workspace).toBe(result.output.trim());
  } finally {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
    rmSync(state, { recursive: true, force: true });
  }
});

test('live step tasks retain shape-policy placement on joined pod and hand-tab bodies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-step-join-'));
  try {
    const host = shortHost(hostname());
    const universe = 'fixture';
    const joinFile = join(root, 'join.json');
    writeFileSync(joinFile, JSON.stringify(['pod', 'hand-tab', 'in-process'].map((kind) =>
      ({ id: kind, host, kind, universe, online: true, free_slots: kind === 'in-process' ? 2 : 1 }))));
    const report = await runFleetPool({ hosts: [], universe, joinFile, goingAwayDir: root, tasks: [
      { id: 'heavy', shape: 'heavy', steps: 1, stepSec: 0 },
      { id: 'interactive', shape: 'interactive', steps: 1, stepSec: 0 },
    ] });
    expect(report.perTask.map(({ taskId, body }) => [taskId, body]).sort()).toEqual([
      ['heavy', 'pod'], ['interactive', 'hand-tab'],
    ]);
    expect(report.notes.map((note) => note.summary).sort()).toEqual([
      'task crashed on hand-tab: no live hand-tab port in this run',
      'task crashed on pod: no live pod port in this run',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 40_000);
