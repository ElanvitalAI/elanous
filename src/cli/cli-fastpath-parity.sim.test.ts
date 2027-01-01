import { afterAll, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMissionOutStore } from '../agent-mission/mission-out.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const repo = resolve(import.meta.dir, '../..');
const scratch = mkdtempSync(join(tmpdir(), 'cli-fastpath-parity-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const timeoutMs = 30_000; // 출처: 내부 문서 `CLI-LIGHT` §S full-tree startup, with CI headroom

async function withStateRoot(prefix: string, fn: (stateRoot: string) => Promise<void>): Promise<void> {
  const stateRoot = mkdtempSync(join(scratch, prefix));
  try {
    await fn(stateRoot);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

async function run(args: string[], stateRoot: string, full = false, injectTestFlag = true, enableLogs = false) {
  const env = { HOME: stateRoot, XDG_CONFIG_HOME: join(stateRoot, '.config'), ELANOUS_TEST_HOME: stateRoot, NO_COLOR: '1',
    ELANOUS_FAST_ROOT: full ? '0' : undefined, NODE_ENV: enableLogs ? undefined : 'test' };
  const result = await simCli(args, {
    mode: 'spawn', cwd: repo, stateRoot, timeoutMs, injectTestFlag, env, allowPaths: [args.slice(0, 2)],
  });
  return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
}

function samples(root: string) {
  const directory = join(root, 'cli-spawn');
  return readdirSync(directory).flatMap(name => readFileSync(join(directory, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
}

for (const [args, expected] of [
  [['job', 'status', 'unknown', '--json'], 0],
  [['job', 'submit', '-h'], 0],
  [['bus', 'post', '--help'], 0],
  [['bus', 'post', '--as', 'CLAUDE-OP', 'denied fixture'], 1],
  [['world', 'facts', 'get', 'hosts.pregate', '--json'], 0],
  [['mission', 'status', 'unknown'], 1],
  [['mission', 'reply', 'unknown', 'fixture'], 1],
  [['brain', 'status', '--json'], 0],
  [['msg', 'thread', 'unknown'], 2],
  // A successful utterance includes a freshly generated ID. Compare help and
  // observable validation byte-for-byte; the import sim separately writes stdin.
  [['self', 'utterance', '-h'], 0],
  [['self', 'utterance', '--origin', 'unknown'], 1],
] as const) {
  test(`${args.join(' ')} · stdout, stderr and status agree`, () => withStateRoot('route-', async (stateRoot) => {
    // The msg root deliberately keeps all root flags on its index parser.
    const injectTestFlag = args[0] !== 'msg';
    // Prime the explicit test root so one-time config materialization appears
    // in neither side's output.
    if (injectTestFlag) await run(['cli', 'kpi', '--json'], stateRoot);
    const full = await run([...args], stateRoot, true, injectTestFlag);
    const light = await run([...args], stateRoot, false, injectTestFlag);
    expect(light).toEqual(full);
    expect(light.exitCode).toBe(expected);
    expect(samples(stateRoot).slice(-2).map(row => row.route)).toEqual(['full', 'light']);
  }), timeoutMs * 3);
}

test('an unknown subcommand stays on index', () => withStateRoot('unknown-', async (stateRoot) => {
  const result = await run(['bus', 'unknown'], stateRoot);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("unknown command 'unknown'");
  expect(samples(stateRoot).map(row => row.route)).toEqual(['full']);
}), timeoutMs);

test('mission reply persists a mission.reply event in the light universe logs.db', () => withStateRoot('mission-', async (stateRoot) => {
  const store = createMissionOutStore(stateRoot);
  const record = store.create({ agent: 'codex', prompt: 'fixture', cwd: stateRoot,
    outputPath: join(stateRoot, 'draft'), targetOutputPath: join(stateRoot, 'out') });
  const result = await run(['mission', 'reply', record.missionId, 'progress fixture'], stateRoot, false, true, true);
  expect(result.exitCode).toBe(0);
  expect(store.replies(record.missionId)).toMatchObject([{ text: 'progress fixture' }]);
  const db = new Database(join(stateRoot, 'logs', 'logs.db'), { readonly: true });
  try {
    expect(db.query("SELECT data FROM logs WHERE category = 'mission.reply' AND event = 'reply'").all())
      .toEqual([{ data: expect.stringContaining(record.missionId) }]);
  } finally { db.close(); }
  expect(samples(stateRoot).map(row => row.route)).toEqual(['light']);
}), timeoutMs);

test('three isolated spawn rows produce the KPI and route hint on both lanes', () => withStateRoot('kpi-', async (stateRoot) => {
  await run(['cli', 'kpi', '--json'], stateRoot);
  const directory = join(stateRoot, 'cli-spawn');
  mkdirSync(directory, { recursive: true });
  const at = new Date().toISOString();
  const file = join(directory, at.slice(0, 10).replaceAll('-', '') + '.jsonl');
  // 출처: CLI-SPAWN-KPI contract scene, two full spawns and one light spawn.
  const fixture = [
    { at, route: 'full', argv: ['job', 'status'], wallMs: 800, cpuMs: 1000, rssMb: 340 },
    { at, route: 'full', argv: ['job', 'status'], wallMs: 1000, cpuMs: 1000, rssMb: 340 },
    { at, route: 'light', argv: ['bus', 'post'], wallMs: 50, cpuMs: 50, rssMb: 40 },
  ].map(row => JSON.stringify(row)).join('\n') + '\n';
  const args = ['cli', 'kpi', '--window', '2'];
  writeFileSync(file, fixture);
  const full = await run(args, stateRoot, true);
  expect(samples(stateRoot)).toHaveLength(4);
  writeFileSync(file, fixture);
  const light = await run(args, stateRoot);
  expect(light).toEqual(full);
  expect(light).toEqual({ exitCode: 0, stderr: '', stdout:
    'cli: 90/h spawns · full 60/h · light 30/h · CPU 61.5 s/h · p50 boot full 900ms / light 50ms · top full: job status 60/h\nroute candidate: job status\n' });
  expect(samples(stateRoot).at(-1)).toMatchObject({ route: 'light', argv: ['cli', 'kpi'] });
  console.log(light.stdout.trimEnd());
}), timeoutMs * 3);
