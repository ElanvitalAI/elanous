import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import * as lane from '../../../land-graph/rtcu-rehearsal-lane.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

const lines = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'].map(id => JSON.stringify({
  id, result: 'pass', ms: 1, sha256: '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e',
  ...(id === 'doctor' ? { rc: 0 } : {}),
  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } } : {}),
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49748-1', title: 'Two successful rehearsals retain both journals',
  async run(ctx) {
    const args = replay(ctx.universeRoot, 136, lines);
    const hosts = args.hosts.map(h => ({ ...h, tags: [...h.tags, 'cloud:azure', 'arch:x86_64', 'lane:rtcu-rehearsal'] }));
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo);
    const git = (...argv: string[]) => execFileSync('git', argv, { cwd: repo, encoding: 'utf8', env: { ...process.env,
      GIT_AUTHOR_NAME: 'Simulation', GIT_AUTHOR_EMAIL: 'simulation@example.invalid',
      GIT_COMMITTER_NAME: 'Simulation', GIT_COMMITTER_EMAIL: 'simulation@example.invalid' } }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'sample'), 'base');
    git('add', 'sample'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    writeFileSync(join(repo, 'sample'), 'change');
    git('commit', '-qam', 'change');
    const head = git('rev-parse', 'HEAD');
    const original = lane.runRehearsal;
    const spy = spyOn(lane, 'runRehearsal').mockImplementation(input => original({ ...input, hosts, transport: args.transport }));
    try {
      for (let i = 0; i < 2; i++) {
        const output: string[] = [];
        const command = new Command('land');
        registerWinReceiptCommands(command, { root: ctx.universeRoot, repo }, line => output.push(line));
        await command.parseAsync(['win-receipt', 'rehearsal', String(args.pr), '--head', head, '--scenario', args.scenario], { from: 'user' });
        assert.equal(JSON.parse(output.join('')).result, 'pass');
      }
    } finally { spy.mockRestore(); }
    const dir = join(ctx.universeRoot, 'rtcu-rehearsal');
    const journals = readdirSync(dir).filter(name => name.startsWith('run-')).map(name =>
      JSON.parse(readFileSync(join(dir, name, 'lane.json'), 'utf8')) as { result: string; rounds: { result: string }[] });
    assert.equal(journals.length, 2);
    for (const journal of journals) {
      assert.equal(journal.result, 'pass');
      assert.deepEqual(journal.rounds.map(r => r.result), ['pass', 'pass', 'pass']);
    }
    return { ok: true };
  },
}];
