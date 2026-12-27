// SIM-RUNNER-WALL-CAP — a hung scene process is killed at the wall cap and becomes an infra-error row, never an endless spin
// (12-16: 4 sim-world-runner processes per remote gate slot spun at 120% CPU for 1h45, host load 317).
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runPackInSandbox, runSimWorlds, SIM_WORLD_PACK_KILL_MS } from './kernel.js';
import { SIM_WORLD_IDS } from './types.js';
import { parseSimKitPolicy } from '../simkit/policy.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'sim-wall-cap-'));
  roots.push(root);
  return root;
}

const request = { world: 'memory', seed: 1, engine: 'legacy', only: 'HANG', runDir: '', packRoot: '', expectFile: '', expectBaseFile: null } as never;

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await Bun.sleep(50); }
  return check();
}

describe('SIM-RUNNER-WALL-CAP', () => {
  test('a runner that never settles is killed at the cap and rejects with the wall-cap reason', async () => {
    const root = scratch();
    const hang = join(root, 'hang-runner.ts');
    // the 12-16 shape: an awaited promise that never resolves while the event loop stays busy
    writeFileSync(hang, 'setInterval(() => {}, 5);\nawait new Promise(() => {});\n');
    const error = await runPackInSandbox(request, root, {}, 400, hang).then(() => null, (e: Error) => e);
    expect(error?.message).toContain('sandbox runner killed at wall cap 400ms');
    expect(error?.message).toContain('memory/HANG');
  });

  test('sandbox runner receives config as an argument, not the retired environment variable', async () => {
    const root = scratch();
    const runner = join(root, 'config-runner.ts');
    writeFileSync(runner, `if (process.env.ELANOUS_CONFIG_DIR !== undefined) throw new Error('retired env leaked');\n`
      + `if (process.argv.at(-2) !== '--config-dir' || process.argv.at(-1) !== ${JSON.stringify(join(root, 'config'))}) throw new Error('config argument missing');\n`
      + `console.log(JSON.stringify({ rows: [], events: [] }));\n`);
    const out = await runPackInSandbox(request, root, { ELANOUS_CONFIG_DIR: join(root, 'wrong') }, 30_000, runner, join(root, 'config'));
    expect(out.rows).toEqual([]);
  });

  test('a runner that finishes inside the cap is not touched', async () => {
    const root = scratch();
    const quick = join(root, 'quick-runner.ts');
    writeFileSync(quick, 'console.log(JSON.stringify({ rows: [], events: [] }));\n');
    const out = await runPackInSandbox(request, root, {}, 30_000, quick);
    expect(out.rows).toEqual([]);
  });

  test('the kit cap is a policy value (simkit.yaml run.scene_kill_ms) and below the kernel default', () => {
    const policy = parseSimKitPolicy(readFileSync('graphs/policies/simkit.yaml', 'utf8'));
    const raw = parseYaml(readFileSync('graphs/policies/simkit.yaml', 'utf8')) as { run: { scene_kill_ms: number } };
    expect(policy.run.sceneKillMs).toBe(raw.run.scene_kill_ms);
    expect(policy.run.sceneKillMs).toBeLessThanOrEqual(SIM_WORLD_PACK_KILL_MS);
  });

  test('the cap kills the whole runner group — a grandchild the runner forked dies too', async () => {
    const root = scratch();
    const pidFile = join(root, 'grandchild.pid');
    const hang = join(root, 'forking-runner.ts');
    writeFileSync(hang, `import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\n`
      + `const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n`
      + `writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));\nsetInterval(() => {}, 5);\n`);
    const error = await runPackInSandbox(request, root, {}, 1_500, hang).then(() => null, (e: Error) => e);
    expect(error?.message).toContain('wall cap');
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    expect(await until(() => !alive(grandchild), 3_000)).toBe(true);
  });

  test('a parent ended by SIGTERM (no exit hook by default in Node) takes its live runner down with it', async () => {
    const root = scratch();
    const runnerPidFile = join(root, 'runner.pid');
    const hang = join(root, 'pid-runner.ts');
    writeFileSync(hang, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(runnerPidFile)}, String(process.pid));\nsetInterval(() => {}, 5);\n`);
    const parentFile = join(root, 'parent.ts');
    writeFileSync(parentFile, `import { runPackInSandbox } from ${JSON.stringify(join(process.cwd(), 'src/ux-sim/sim-world/kernel.ts'))};\n`
      + `await runPackInSandbox(${JSON.stringify(request)}, ${JSON.stringify(root)}, {}, 600000, ${JSON.stringify(hang)});\n`);
    const parent = spawn(process.execPath, [parentFile], { stdio: 'ignore' });
    expect(await until(() => existsSync(runnerPidFile), 15_000)).toBe(true);
    const runner = Number(readFileSync(runnerPidFile, 'utf8'));
    expect(alive(runner)).toBe(true);
    const ended = new Promise<string | null>((done) => parent.once('exit', (_code, signal) => done(signal)));
    parent.kill('SIGTERM');
    expect(await ended).toBe('SIGTERM');
    expect(await until(() => !alive(runner), 3_000)).toBe(true);
  }, 30_000);

  test('runSimWorlds turns a capped pack into infra-error rows naming the wall cap', async () => {
    const root = scratch();
    const packs = join(root, 'packs');
    mkdirSync(packs);
    const module = 'src/ux-sim/sim-world/wall-cap-hang-fixture.ts';
    writeFileSync(join(packs, 'sim-world-memory.yaml'), `schema: 1\nworld: memory\nscenarios:\n  - { id: WALL-CAP-HANG, module: ${module} }\n`);
    for (const world of SIM_WORLD_IDS.filter((id) => id !== 'memory')) writeFileSync(join(packs, `sim-world-${world}.yaml`), `schema: 1\nworld: ${world}\nscenarios: []\n`);
    writeFileSync(join(packs, 'sim-world-expect.json'), JSON.stringify({ schema: 1, entries: { 'memory/WALL-CAP-HANG': { expect: 'green', greenSince: '2026-12-16', reason: 'fixture' } } }));
    const summary = await runSimWorlds({ worldId: 'memory', seed: 1, engine: 'legacy', only: 'WALL-CAP-HANG', expectBaseFile: null, stateRoot: root,
      runId: 'cap', packRoot: packs, isolate: 'sandbox', packKillMs: 1_500 });
    expect(summary.ok).toBe(false);
    expect(summary.scenarios.map((row) => [row.scenario, row.verdict])).toEqual([['WALL-CAP-HANG', 'infra-error']]);
    expect(summary.scenarios[0]!.diffFirstLine).toContain('wall cap 1500ms');
  }, 30_000);
});

test('JOB-OVERRUN-REAPER: the pack kill constant equals simkit.yaml run.pack_kill_ms (the reaper measures sim-runner jobs against it)', async () => {
  const { readFileSync } = await import('node:fs');
  const { parse } = await import('yaml');
  const { SIM_WORLD_PACK_KILL_MS } = await import('./kernel.js');
  const doc = parse(readFileSync(new URL('../../../graphs/policies/simkit.yaml', import.meta.url), 'utf8')) as { run: { pack_kill_ms: number } };
  expect(doc.run.pack_kill_ms).toBe(SIM_WORLD_PACK_KILL_MS);
});

test('JOB-OVERRUN-REAPER: a sandbox runner registers one sim-runner job row — in an isolated registry, never the real one', async () => {
  const root = scratch();
  const registry = join(root, 'job-registry');
  const prior = process.env.ELANOUS_JOB_REGISTRY_ROOT;
  process.env.ELANOUS_JOB_REGISTRY_ROOT = registry;
  try {
    const quick = join(root, 'quick-runner.ts');
    writeFileSync(quick, 'console.log(JSON.stringify({ rows: [], events: [] }));\n');
    await runPackInSandbox({ world: 'memory', only: 'QUICK', seed: 1, engine: 'legacy' } as never, root, {}, 30_000, quick);
  } finally { if (prior === undefined) delete process.env.ELANOUS_JOB_REGISTRY_ROOT; else process.env.ELANOUS_JOB_REGISTRY_ROOT = prior; }
  const rows = readFileSync(join(registry, 'res', 'reaper', 'registry.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; job: string; pgid: number; pid: number });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'sim-runner', job: expect.stringContaining('memory/QUICK') });
  expect(rows[0]!.pgid).toBe(rows[0]!.pid);
});
