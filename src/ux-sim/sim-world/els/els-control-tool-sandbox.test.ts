// ELN-TUI-ELSCONTROL-TOOL — the E-TUI-ELSCONTROL-TOOL scene through the real `sim world run` CLI (sandboxed pack runner),
// not only the inline kernel. Its fake els door is a real unix-socket server; on darwin the network-zero profile used to
// deny that bind too, so the CLI reported infra-error («Failed to listen at …/ctl.sock») while the inline test passed.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { darwinNetworkZeroProfile, sandboxedRunnerCommand, simWorldUnixSocketDir } from '../../world.js';

const sandboxUsable = (() => { try { sandboxedRunnerCommand(tmpdir(), process.cwd()); return true; } catch { return false; } })();
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const track = (dir: string) => { roots.push(dir); return dir; };

const seeds = [1, 2, 3, 4, 5]; // 출처: #41167 — ELN-TUI-ELSCONTROL-TOOL doneCriterion «시드 1~5 · --engine both».
const PROBE_TIMEOUT_MS = 10_000; // 출처: #41167 — one sandbox-exec probe child (bun boot + one socket) on a loaded host.
const CLI_TIMEOUT_MS = 60_000; // 출처: #41167 — kernel-cli.test.ts per-call allowance for a real CLI child.
const TEST_TIMEOUT_MS = 300_000; // 출처: #41167 — five real CLI runs (both engines each) on a loaded gate host.

// One child inside the darwin profile: bind <dir>/ctl.sock, dial it once, print OK or the error code.
const probe = (dir: string) => spawnSync('/usr/bin/sandbox-exec', ['-p', darwinNetworkZeroProfile(), process.execPath, '-e', `
  const net = require('node:net'); const p = require('node:path').join(${JSON.stringify(dir)}, 'ctl.sock');
  const s = net.createServer((c) => c.end('hi\\n'));
  s.on('error', (e) => { console.log('DENIED ' + e.code); process.exit(0); });
  s.listen(p, () => { const c = net.connect(p); c.on('data', () => { console.log('OK'); s.close(); c.destroy(); });
    c.on('error', (e) => { console.log('DENIED ' + e.code); process.exit(0); }); });`], { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS });

describe('darwin network-zero profile — unix sockets only under sim-world socket dirs', () => {
  test.skipIf(process.platform !== 'darwin')('a simWorldUnixSocketDir socket binds and answers; any other tmpdir socket is still denied', () => {
    expect(probe(track(simWorldUnixSocketDir('probe'))).stdout.trim()).toBe('OK');
    expect(probe(track(mkdtempSync(join(tmpdir(), 'els-ctl-sim-')))).stdout.trim()).toBe('DENIED EPERM');
  });

  test.skipIf(process.platform !== 'darwin')('IP network stays denied under the same profile', () => {
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', darwinNetworkZeroProfile(), process.execPath, '-e',
      "fetch('https://example.com').then(() => { console.log('OPEN'); process.exit(3); }).catch(() => console.log('BLOCKED'))"],
    { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS });
    expect(result.stdout.trim()).toBe('BLOCKED');
  });
});

describe('sim world run els --only E-TUI-ELSCONTROL-TOOL --engine both — real CLI, sandboxed runner', () => {
  test.skipIf(!sandboxUsable)('seeds 1-5 × legacy/graph all pass (no infra-error from the sandbox)', async () => {
    const root = track(mkdtempSync(join(tmpdir(), 'els-control-cli-')));
    const verdicts: string[] = [];
    for (const seed of seeds) {
      const runId = `ec-cli-${seed}`;
      const result = await simCli(['sim', 'world', 'run', 'els', '--only', 'E-TUI-ELSCONTROL-TOOL', '--engine', 'both', '--seed', String(seed),
        '--run-id', runId], { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: CLI_TIMEOUT_MS });
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.verdict}${row.verdict === 'pass' ? '' : ` ${row.diffFirstLine}`}`);
      expect({ seed, exitCode: result.exitCode, ok: summary.ok }).toEqual({ seed, exitCode: 0, ok: true });
    }
    expect(verdicts).toEqual(seeds.flatMap((seed) => [`legacy:${seed}:pass`, `graph:${seed}:pass`]));
  }, TEST_TIMEOUT_MS);
});
