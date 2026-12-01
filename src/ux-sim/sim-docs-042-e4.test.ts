import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSimCommands } from '../cli/sim-cli.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';

const docsWorldPath = join(import.meta.dir, '../../docs/examples/simulation-kit/worlds/night-train-world.yaml');
const scenarioPath = join(import.meta.dir, '../../scenarios/ux-sim/night-train-dead-pid-lock.yaml');

test.skipIf(process.platform !== 'darwin')('SIM-DOCS-042-TCHPOOL1-E4: fresh checkout without pre-existing .elanous-test passes quickstart validate/create-yaml/run and fails closed on missing YAML or invalid test root', async () => {
  const freshParent = mkdtempSync(join(tmpdir(), 'sim-docs-042-fresh-'));
  const freshTestRoot = join(freshParent, '.elanous-test');
  const prevTestRoot = getTestStateRoot();
  const prevExitCode = process.exitCode;
  const output: string[] = [];
  const errors: string[] = [];
  const oldLog = console.log;
  const oldError = console.error;
  console.log = (...args: unknown[]) => output.push(args.join(' '));
  console.error = (...args: unknown[]) => errors.push(args.join(' '));
  const invoke = async (...args: string[]) => {
    process.exitCode = 0;
    const program = new Command();
    program.exitOverride();
    registerSimCommands(program);
    await program.parseAsync(['sim', 'world', ...args], { from: 'user' });
  };
  try {
    expect(existsSync(freshTestRoot)).toBe(false);
    setTestStateRoot(freshTestRoot);

    // 1) Quickstart step 1: validate (does not create .elanous-test yet).
    await invoke('validate', docsWorldPath);
    expect(process.exitCode).toBe(0);
    const validated = JSON.parse(output.at(-1)!) as { world: string; devices: string[] };
    expect(validated).toMatchObject({ world: 'night-train', devices: ['fake-clock'] });
    expect(existsSync(freshTestRoot)).toBe(false);

    // 2) Quickstart step 2: create-yaml auto-creates missing .elanous-test safely (0o700) without ENOENT.
    await invoke('create-yaml', docsWorldPath);
    expect(process.exitCode).toBe(0);
    expect(existsSync(join(freshTestRoot, 'sim', 'worlds', 'night-train', 'world.json'))).toBe(true);
    expect(statSync(freshTestRoot).mode & 0o777).toBe(0o700);

    // 3) Quickstart step 3: run night-train scenario → green pass with expected observations & unmeasured fidelity.
    await invoke('run', 'night-train', scenarioPath);
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({
      pass: true,
      verdict: 'green',
      devices: ['fake-clock'],
      observations: [
        { event: 'live-pid-lock', verdict: 'already-running' },
        { event: 'dead-pid-lock', verdict: 'ready' },
      ],
      fidelity: [{ deviceId: 'fake-clock', verdict: 'unmeasured', failedRecordingIds: [] }],
    });

    // 4) Failure path: duplicate create-yaml fails closed with exitCode 2.
    await invoke('create-yaml', docsWorldPath);
    expect(process.exitCode).toBe(2);
    expect(errors.at(-1)).toContain('already exists');

    // 5) Cleanup: destroy-yaml removes night-train world cleanly.
    await invoke('destroy-yaml', 'night-train');
    expect(process.exitCode).toBe(0);
    expect(existsSync(join(freshTestRoot, 'sim', 'worlds', 'night-train'))).toBe(false);

    // 6) Failure path: missing world YAML file fails closed with exitCode 2.
    await invoke('create-yaml', join(freshParent, 'missing-world.yaml'));
    expect(process.exitCode).toBe(2);
    expect(errors.at(-1)).toContain('ENOENT');

    // 7) Failure path: non-directory file at .elanous-test fails closed (never overwritten).
    const fileTrap = join(freshParent, 'not-a-dir');
    writeFileSync(fileTrap, 'trap');
    setTestStateRoot(fileTrap);
    await invoke('create-yaml', docsWorldPath);
    expect(process.exitCode).toBe(2);
    expect(errors.at(-1)).toContain('not a directory');

    // 8) Failure path: missing parent directory of testRoot fails closed (non-recursive mkdir).
    setTestStateRoot(join(freshParent, 'missing-parent', '.elanous-test'));
    await invoke('create-yaml', docsWorldPath);
    expect(process.exitCode).toBe(2);
    expect(errors.at(-1)).toContain('ENOENT');
  } finally {
    console.log = oldLog;
    console.error = oldError;
    setTestStateRoot(prevTestRoot ?? null);
    process.exitCode = prevExitCode ?? 0;
    rmSync(freshParent, { recursive: true, force: true });
  }
});
