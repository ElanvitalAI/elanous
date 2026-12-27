import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveElanImplementWorld } from '../../../kit/elan-implement/live.js';
import type { SimWorldScenario } from '../types.js';

export function installFakeGit(bin: string, log: string): string {
  mkdirSync(bin, { recursive: true });
  writeFileSync(log, '');
  const git = join(bin, 'git');
  const quotedLog = `'${log.replaceAll("'", `'"'"'`)}'`;
  writeFileSync(git, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${quotedLog}\nexit 0\n`);
  chmodSync(git, 0o755);
  return git;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50805',
  title: 'The live subagent door refuses a PR worktree without a worker',
  async run(ctx) {
    const root = join(ctx.universeRoot, `corefix-50805-${ctx.seed}`);
    const bin = join(root, 'bin');
    const log = join(root, 'git.log');
    installFakeGit(bin, log);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}:${oldPath ?? ''}`;
    try {
      const world = await liveElanImplementWorld(root, 'DSP');
      const result = await world.doors.subagent.start({ cell: 'M5-SUBAGENT-BODY-DOOR', version: '0.4.27', pr: 24, brief: 'Repair the branch', branch: 'fleet/body-door', head: 'a'.repeat(40) });
      const calls = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('fetch ') || line.startsWith('worktree ')).join(' | ');
      const failures: string[] = [];
      if (!('refused' in result)) failures.push(`C1: expected explicit refusal without a worker, observed ${JSON.stringify(result)}`);
      if (!('refused' in result) || calls) failures.push(`E1: expected refusal without checkout, observed result=${JSON.stringify(result)} git=${JSON.stringify(calls)}`);
      if (!('refused' in result)) failures.push(`U1: expected the live subagent door to refuse, observed ${JSON.stringify(result)}`);
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    }
  },
}];
