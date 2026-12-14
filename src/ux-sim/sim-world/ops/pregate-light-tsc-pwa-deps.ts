import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { remoteInstallPwa, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { remoteScript } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-LIGHT-TSC-PWA-DEPS',
  title: 'Light pregate installs PWA deps and keeps TypeScript output',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const bin = join(ctx.universeRoot, 'bin');
    const stateRoot = join(ctx.universeRoot, 'state');
    const seatState = join(ctx.universeRoot, 'seat');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(bin);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'src/model.ts'), 'export interface Model { id: string }\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/model.ts'), 'export interface Model { id: string; required: string }\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'required exported field');
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '--detach', base);
    writeFileSync(join(repo, 'src/main-only.ts'), 'export const fromMain = true;\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'advance main independently');
    const main = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', main);
    git(repo, 'checkout', '--detach', head);
    const installPwa = remoteInstallPwa(loadJobKinds(), 'pregate-light');
    const remote = remoteScript({ mirror: '/fake/mirror', commit: head, fetchShas: [], argv: ['bun', '-e', 'x'], installPwa });
    if (!installPwa || !remote.includes('(cd apps/pwa && bun install) >>"$W/setup.log" 2>&1 || infra bun-install-pwa'))
      return { ok: false, diff: 'fresh host PWA install missing' };
    const bun = join(bin, 'bun');
    writeFileSync(bun, '#!/bin/sh\nif [ "$1" = install ]; then mkdir -p apps/pwa/node_modules; exit 0; fi\nif [ "$1" = run ]; then [ -f src/main-only.ts ] && [ "$TSC_BASE_REF" = "$(git rev-parse refs/remotes/origin/main)" ] || exit 2; if [ -d apps/pwa/node_modules ]; then printf "[tsc-gate] PASS full repository and PWA clean\\n"; exit 0; fi; printf "PWA deps missing\\n" >&2; exit 1; fi\nexit 1\n');
    chmodSync(bun, 0o755);
    const job = (pr: number): Job => ({ schema: 1, key: `sim-${pr}`, kind: 'pregate-light', by: 'SimKit', params: { pr: String(pr), head }, status: 'running', attempt: 1, host: 'sim-host', submittedAt: '2026-12-09T00:00:00Z', queuedAt: '2026-12-09T00:00:00Z', updatedAt: '2026-12-09T00:00:00Z' });
    const run = (pr: number, install: boolean) => runPregateLightJob(job(pr), {
      stateRoot, seatState, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: (_head, script) => {
        if (install) {
          const setup = spawnSync(bun, ['install'], { cwd: repo });
          if (setup.status !== 0) throw new Error('fake install failed');
        }
        const r = spawnSync('node', ['-e', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
        return { kind: 'done' as const, rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
      },
    });
    const green = run(51001, true);
    const greenDir = join(seatState, 'RES/evidence/PREGATE-GREEN', `51001-${head.slice(0, 12)}-sim-host`);
    const receipt = JSON.parse(readFileSync(join(greenDir, 'receipt.json'), 'utf8'));
    const raw = readFileSync(join(greenDir, 'changed-tsc.raw'), 'utf8');
    const step = receipt.steps.find((s: { name: string }) => s.name === 'changed-tsc');
    if ('busy' in green || green.rc !== 0 || receipt.head !== head || step?.exit !== 0 || step.tree !== 'main-merge' ||
        git(repo, 'rev-parse', 'HEAD') !== head || raw !== '[tsc-gate] PASS full repository and PWA clean\n' || receipt.rawSha256['changed-tsc.raw'] !== createHash('sha256').update(raw).digest('hex'))
      return { ok: false, diff: 'promoted GREEN measurement or raw output missing' };
    // Remove the installed dependency marker to model another fresh pregate host.
    rmSync(join(repo, 'apps/pwa/node_modules'), { recursive: true, force: true });
    const red = run(51002, false);
    const redDir = join(seatState, 'RES/evidence/PREGATE-RED', `51002-${head.slice(0, 12)}-sim-host`);
    if ('busy' in red || red.rc !== 1 || readFileSync(join(redDir, 'changed-tsc.raw'), 'utf8') !== 'PWA deps missing\n')
      return { ok: false, diff: 'RED receipt missing changed-tsc.raw diagnosis' };
    ctx.recorder.event('pregate-light', { green: green.rc, red: red.rc, pwaInstall: installPwa });
    return { ok: true };
  },
}];
