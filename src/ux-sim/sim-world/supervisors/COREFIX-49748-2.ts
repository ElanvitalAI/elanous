import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../../../cli/land-graph-cli.js';
import * as lane from '../../../land-graph/rtcu-rehearsal-lane.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49748-2', title: 'Every retained-lock response stops remaining guest work before unlock',
  async run(ctx) {
    const args = replay(ctx.universeRoot, 137, ['{"id":"install","result":"needs-human","ms":1}']);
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
    const errors: string[] = [];
    const errorSpy = spyOn(console, 'error').mockImplementation((...values: unknown[]) => { errors.push(values.map(String).join(' ')); });
    const exitCode = process.exitCode;
    const invoke = async (head: string) => {
      const output: string[] = [];
      const command = new Command('land');
      registerWinReceiptCommands(command, { root: ctx.universeRoot, repo }, line => output.push(line));
      await command.parseAsync(['win-receipt', 'rehearsal', String(args.pr), '--head', head, '--scenario', args.scenario], { from: 'user' });
      return output.length ? JSON.parse(output.join('')) as { result: string; reason: string } : undefined;
    };
    try {
    const dir = join(ctx.universeRoot, 'rtcu-rehearsal');
    const lock = join(dir, 'rehearsal.lock');
    const guidance = /inspect.*stop remaining work.*(?:before|then).*?(?:clearing|remove)/i;
    mkdirSync(lock, { recursive: true });
    const blocked = await invoke(head);
    assert.equal(blocked?.result, 'blocked');
    assert.match(blocked?.reason ?? '', guidance);
    rmdirSync(lock);
    const failed = await invoke(head);
    assert.equal(failed?.result, 'fail', errors.join(' '));
    assert.match(failed?.reason ?? '', guidance);
    rmdirSync(lock);
    assert.equal(await invoke('invalid'), undefined);
    assert.match(errors.join(' '), guidance);
    const journals = readdirSync(dir).filter(name => name.startsWith('run-'));
    const saved = journals.map(name => JSON.parse(readFileSync(join(dir, name, 'lane.json'), 'utf8')) as { reason: string });
    assert(saved.some(journal => /scenario arguments/.test(journal.reason) && guidance.test(journal.reason))); 
    return { ok: true };
    } finally { spy.mockRestore(); errorSpy.mockRestore(); process.exitCode = exitCode ?? 0; }
  },
}];
