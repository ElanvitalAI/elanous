// LANDINGS-WITHOUT-A-COMMAND: the real `land kpi` door reads landing attribution and shell telemetry.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDINGS-WITHOUT-A-COMMAND',
  title: 'Landing KPI reports attribution and command kinds, and refuses unreadable telemetry',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const now = new Date();
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 10000 });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.test');
    const commit = (pr: number, body: string) => {
      const stamp = new Date(now.getTime() - (3 - pr + 123) * 1_000).toISOString();
      process.env.GIT_AUTHOR_DATE = stamp; process.env.GIT_COMMITTER_DATE = stamp;
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.test', 'commit', '--allow-empty', '-qm', `landing (#${pr})\n\n${body}`);
      delete process.env.GIT_AUTHOR_DATE; delete process.env.GIT_COMMITTER_DATE;
      return git('rev-parse', 'HEAD');
    };
    const hand = commit(123, 'Seat: HAND-1\nRuntime: eln\nBody: hand\nLand-Path: train');
    const claude = commit(124, 'Seat: CLAUDE-OP\nRuntime: claude-code\nBody: claude-op\nLand-Path: train');
    const harness = commit(125, 'Seat: TA-1\nRuntime: harness\nBody: subagent\nLand-Path: train');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    mkdirSync(join(repo, 'land-graph'), { recursive: true });
    writeFileSync(join(repo, 'land-graph/train.jsonl'), [
      { at: now.toISOString(), pr: 123, head: hand, mergeSha: hand, event: 'train.landed' },
      { at: now.toISOString(), pr: 124, head: claude, mergeSha: claude, event: 'train.landed' },
      { at: now.toISOString(), pr: 125, head: harness, mergeSha: harness, event: 'train.landed' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const audit = join(repo, 'audit');
    mkdirSync(audit, { recursive: true });
    const day = now.toISOString().slice(0, 10);
    writeFileSync(join(audit, `shell-${day}.ndjson`), [
      { type: 'run', ts: now.toISOString(), command: ['git', 'status'], outcome: 'exit', exitCode: 0 },
      { type: 'run', ts: now.toISOString(), command: ['claude', '--version'], outcome: 'exit', exitCode: 0 },
      { type: 'run', ts: now.toISOString(), command: ['bun', 'test'], outcome: 'exit', exitCode: 0 },
      { type: 'run', ts: now.toISOString(), command: ['git', 'log'], outcome: 'exit', exitCode: 0 },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const entry = `import { Command } from 'commander'; import { registerLandCommands } from ${JSON.stringify(resolve('src/cli/land-graph-cli.ts'))}; import { stateDirSourceForChild } from ${JSON.stringify(resolve('src/instance/state-dir-source.ts'))}; if (process.env.ELANOUS_STATE_DIR_SOURCE !== 'explicit' || process.env.ELANOUS_STATE_DIR !== process.env.ELANOUS_FED_GIT_DIR || stateDirSourceForChild(process.env.ELANOUS_STATE_DIR!) !== 'explicit') throw new Error('Incorrect child state root provenance'); const p = new Command(); registerLandCommands(p); await p.parseAsync(['node', 'sim-cli', 'land', 'kpi']);`;
    const run = (root: string, auditRoot = audit) => spawnSync('bun', ['-e', entry], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, ELANOUS_FED_GIT_DIR: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_AUDIT_ROOT: auditRoot },
    });
    const first = run(repo);
    const second = run(repo);
    const missing = run(join(ctx.universeRoot, 'absent'), join(ctx.universeRoot, 'absent-audit'));
    ctx.recorder.event('landing.kpi', { first: first.stdout, second: second.stdout, missing: missing.stdout });
    const expected = 'Landings today: 3 · system landings: 3 · command-free landings: 1 · required-command landings: 2 · commands per hour by kind: bun 1.0/h, claude 1.0/h, git 2.0/h';
    const unavailable = 'Landings today: UNMEASURED · system landings: UNMEASURED · command-free landings: UNMEASURED · required-command landings: UNMEASURED · commands per hour by kind: UNMEASURED';
    if (first.status !== 0 || first.stdout.trim() !== expected || second.status !== 0 || second.stdout.trim() !== expected)
      return simWorldFailure(JSON.stringify({ first: { status: first.status, stdout: first.stdout, stderr: first.stderr }, second: { status: second.status, stdout: second.stdout, stderr: second.stderr } }), expected);
    if (missing.status !== 0 || missing.stdout.trim() !== unavailable) return simWorldFailure(missing.stdout, unavailable);
    return { ok: true };
  },
}];
