import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerRailWatch } from '../../../cli/land-rail-watch-cli.js';
import { RUNTIME_TOOLS_REPO_DIR } from '../../../kit/pregate-runtime/drift.js';
import { preparePregate } from '../../../kit/pregate-runtime/install.js';

test('rail-watch detects same-build pregate edits once per incident and rearms after recovery', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'pregate-watch-'));
  const previous = process.exitCode;
  try {
    const repo = join(stateRoot, 'repo');
    const tools = join(repo, RUNTIME_TOOLS_REPO_DIR);
    const runtimeDir = join(stateRoot, 'runtime');
    const path = join(runtimeDir, 'pregate.py');
    mkdirSync(tools, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(tools, 'pregate.py'), 'pass');
    git('add', '.');
    git('-c', 'user.name=SimKit', '-c', 'user.email=test@example.org', 'commit', '-qm', 'rail');
    const sha = git('rev-parse', 'HEAD');
    preparePregate(repo, runtimeDir, sha)();
    const inbox: string[] = [];
    const tick = async () => {
      process.exitCode = 0;
      const land = new Command().exitOverride();
      registerRailWatch(land, () => ({
        stateRoot, installedSha: () => sha, now: () => new Date(0), runSmokes: () => [],
        landedBetween: () => [], post: () => {}, recipients: [],
      }), async () => ({ repo, runtimeDir, notify: message => inbox.push(message) }));
      await land.parseAsync(['rail-watch', '--json'], { from: 'user' });
      return process.exitCode;
    };
    expect(await tick()).toBe(0);
    writeFileSync(path, 'edit');
    expect(await tick()).toBe(1);
    expect(await tick()).toBe(1);
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toContain('drift');
    writeFileSync(path, 'pass');
    expect(await tick()).toBe(0);
    writeFileSync(path, 'edit');
    expect(await tick()).toBe(1);
    expect(inbox).toHaveLength(2);
  } finally {
    process.exitCode = previous ?? 0;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
