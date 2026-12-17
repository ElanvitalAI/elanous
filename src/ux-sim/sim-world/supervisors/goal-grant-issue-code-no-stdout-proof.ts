import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { grantDbPath } from '../../../kit/compute-grant/cli.js';
import { qrPng, qrText } from '../../../kit/compute-grant/qr.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const cli = (args: string[], stdinText?: string) => simCli(['--config-dir', root, ...args], {
    mode: 'spawn', stateRoot: root, configRoot: root, stdinText,
    allowPaths: [['secret', 'set'], ['grant', 'class'], ['grant', 'share']],
    env: { HOME: root, NODE_ENV: 'development' },
  });
  const secret = 'SIM_GRANT_MANAGEMENT';
  const setup = await cli(['secret', 'set', secret, '--stdin'], crypto.randomUUID() + '\n');
  if (setup.exitCode) return { ok: false, diff: 'fixture-secret' };
  const until = new Date();
  until.setUTCFullYear(until.getUTCFullYear() + 1);
  const store = new GrantStore(grantDbPath(root));
  const codes = () => store.grants().flatMap(g => store.codes(g.id));
  const failures: string[] = [];
  try {
    for (const verb of ['class', 'share']) {
      const args = verb === 'class'
        ? ['grant', verb, '--workspace', 'default', '--secret', secret, '--per-seat-limit', '1', '--valid-until', until.toISOString().split('T')[0]!]
        : ['grant', verb, store.grants()[0]!.id];
      args.push('--seats', '1');
      for (const mode of ['default', 'json', 'print', 'print-json']) {
        const json = mode.includes('json');
        const print = mode.includes('print');
        const flags = [...args];
        const custom = join(root, verb + '-' + mode + '.txt');
        const png = custom + '.png';
        if (mode !== 'default') flags.push('--code-out', custom);
        if (json) flags.push('--json');
        if (print) flags.push('--print-code');
        if (mode === 'json') flags.push('--qr-png', png);
        const before = new Set(codes().map(c => c.code));
        const { exitCode, stdout, stderr } = await cli(flags);
        const fresh = codes().filter(c => !before.has(c.code));
        const check = (pass: boolean, name: string) => { if (!pass) failures.push(verb + '-' + mode + '-' + name); };
        if (exitCode || fresh.length !== 1) {
          check(false, 'issue');
          if (!store.grants().length) return { ok: false, diff: failures.join(',') };
          continue;
        }
        const { code, grant_id: id } = fresh[0]!;
        check(stdout.includes(code) === print && !stderr.includes(code) &&
          ![...before].some(previous => stdout.includes(previous) || stderr.includes(previous)), 'streams');
        if (!print) check(!/[█▀▄]|\/g\/|elanous:\/\/grant\//.test(stdout + stderr), 'private-output');
        const path = mode === 'default' ? join(root, 'compute-grant', 'codes', id + '.txt') : custom;
        if (!existsSync(path)) { check(false, 'missing-file'); continue; }
        const contents = readFileSync(path, 'utf8');
        const [value, link] = contents.trim().split('\n');
        check(value === code && !!link?.endsWith('/g/' + code), 'contents');
        check(process.platform === 'win32' || (statSync(path).mode & 0o777) === 0o600, 'permissions');
        check(stdout.includes(id) && (json || stdout.includes(path)), 'metadata');
        if (json) {
          try {
            const view = JSON.parse(stdout);
            check(view.codeFile === path && (print ? view.code === code && view.link === link : !('code' in view) && !('link' in view)), 'fields');
          } catch { check(false, 'parse'); }
        }
        if (link) {
          check(stdout.includes(qrText(link)) === (print && !json) && !stderr.includes(qrText(link)), 'terminal-qr');
          if (mode === 'json') check(existsSync(png) && readFileSync(png).equals(qrPng(link)), 'png');
        }
        if (mode === 'default') {
          const grantsBefore = store.grants().length;
          const collision = await cli([...args, '--code-out', path]);
          check(collision.exitCode !== 0 && collision.stderr.includes('code-file-exists') && collision.stderr.includes('--code-out') &&
            !collision.stdout.includes(code) && !collision.stderr.includes(code) &&
            readFileSync(path, 'utf8') === contents && store.grants().length === grantsBefore && codes().length === before.size + 1, 'collision');
          if (verb === 'share') {
            // A second default share on the same grant gets its own file; the first stays as it was.
            const known = new Set(codes().map(c => c.code));
            const again = await cli(args);
            const next = codes().filter(c => !known.has(c.code));
            const second = join(root, 'compute-grant', 'codes', id + '-2.txt');
            check(again.exitCode === 0 && next.length === 1 && existsSync(second) &&
              readFileSync(second, 'utf8').startsWith(next[0]!.code + '\n') && readFileSync(path, 'utf8') === contents &&
              again.stdout.includes(second) && !again.stdout.includes(next[0]!.code) && !again.stderr.includes(next[0]!.code), 'second-default');
          }
        }
      }
    }
    ctx.recorder.event('grant-issue-output', { failures });
    return failures.length ? { ok: false, diff: failures.join(',') } : { ok: true };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GRANT-ISSUE-CODE-NO-STDOUT-PROOF', title: 'Issue class and share codes privately', run,
}];
