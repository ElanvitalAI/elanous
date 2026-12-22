import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  mkdirSync(repo, { recursive: true }); mkdirSync(bin, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
  writeFileSync(join(repo, 'code.ts'), 'export const x = 1;\n'); git('add', '.'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  writeFileSync(join(repo, 'code.test.ts'), "import { expect, test } from 'bun:test'; import { x } from './code'; test('head value', () => expect(x).toBe(2));");
  writeFileSync(join(repo, 'code.ts'), 'export const x = 2;\n'); git('add', '.'); git('commit', '-qm', 'head');
  const head = git('rev-parse', 'HEAD');
  // The remote command really runs the generated script, with a synthetic bun executable.
  writeFileSync(join(bin, 'bun'), '#!/bin/sh\nif [ "$1" = test ]; then exec "$SIM_BUN" "$@"; fi\nprintf "stdout diagnostic\\n"\nprintf "stderr TS2322 diagnostic\\n" >&2\nexit "$SIM_EXIT"\n', { mode: 0o755 });
  const policy = parse(readFileSync('graphs/policies/pregate-light.yaml', 'utf8')) as { failure_tail_chars: number };
  for (const [index, exit] of [1, 0].entries()) {
    const job = { schema: 1, key: `scene-${index}`, kind: 'pregate-light', by: 'sim', params: { pr: String(ctx.seed * 10 + index), head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: DEFAULT_HOSTS[0]!.host };
    const result = runPregateLightJob(job, { stateRoot: root, seatState: root, timeoutMs: 30000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: (_head, script) => {
      const r = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SIM_BUN: process.execPath, SIM_EXIT: String(exit) } });
      return { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    } });
    if (!('receiptPath' in result) || !result.receiptPath) return { ok: false, reason: 'missing receipt', diff: JSON.stringify(result) };
    const receipt = JSON.parse(readFileSync(result.receiptPath, 'utf8'));
    if (exit) {
      const raw = readFileSync(join(receipt.rawDir, 'changed-tsc.raw'), 'utf8');
      const summary = JSON.parse(readFileSync(join(receipt.rawDir, 'SUMMARY.json'), 'utf8'));
      if (receipt.failure !== 'changed-tsc' || !raw.includes('stdout diagnostic') || !raw.includes('stderr TS2322') || raw.length > policy.failure_tail_chars || receipt.failureTail !== raw || summary.failureTail !== raw) return { ok: false, reason: 'missing stage output', diff: JSON.stringify(receipt) };
    } else if (receipt.status !== 'LIGHT_PASS_NOT_FULL_GATE' || receipt.failureTail !== undefined) return { ok: false, reason: 'green behavior changed', diff: JSON.stringify(receipt) };
  }
  return { ok: true };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'PREGATE-RECEIPT-TSC-OUTPUT', title: 'Failing remote stage output survives in the receipt', run }];
