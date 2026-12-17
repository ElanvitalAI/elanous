import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = '1234567890123456789012345678901234567890';
const cases = [
  ['C1', ['ok', 'ok'], 'push:a check:a prepare:a pull:a'],
  ['C2', ['unshallow', 'ok'], 'push:a check:a push:b check:b prepare:b pull:b'],
  ['C2-exhausted', ['unshallow', 'push'], 'push:a check:a push:b alarm prepare:hq'],
  ['E1', ['stale'], 'push:a check:a alarm prepare:hq'],
  ['U1', ['push', 'ok'], 'push:a push:b check:b prepare:b pull:b'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-HEAVY-STEPS-REMOTE',
  title: 'Release prepare retries remote mirrors before alarming and running on HQ',
  async run(ctx) {
    for (const [id, faults, expected] of cases) {
      const out = join(ctx.universeRoot, id);
      const names = ['a', 'b'].slice(0, faults.length);
      const facts = resolveFacts({ actors: [], ledger: null, tagSchema: null, hqHost: 'hq',
        policy: { hosts: Object.fromEntries(['hq', ...names].map(host => [host, { roles: ['gate'], registryHealth: 'ready' }])) } });
      const hosts = hostsFor('full-gate', { facts, capacity: null });
      const trace: string[] = [];
      const success = { status: 0, stdout: '', stderr: '' };
      const exec: Exec = (cmd, args, input) => {
        const host = args[4]?.split(':')[0] ?? '';
        const fault = faults[names.indexOf(host)];
        if (cmd === 'git' && args[2] === 'push') {
          trace.push(`push:${host}`);
          return fault === 'push' ? { ...success, status: 1, stderr: 'mirror push failed' } : success;
        }
        if (cmd === 'ssh' && input) {
          if (input.includes('worktree remove')) return success;
          if (!/cat-file -e "\$S\^\{commit\}".*PREPARE_REMOTE_MIRROR_STALE.*exit 3[^]*worktree add[^]*bun bin\/elanous.mjs release prepare --version "\$V" --source "\$S"/u.test(input)) {
            throw new Error('Missing cut check before prepare');
          }
          trace.push(`check:${host}`);
          if (fault === 'stale') return { ...success, status: 3, stdout: 'PREPARE_REMOTE_MIRROR_STALE' };
          if (fault === 'unshallow') return { ...success, status: 1, stderr: 'fatal: unshallow failed' };
          trace.push(`prepare:${host}`);
          return { ...success, stdout: 'PREPARE_REMOTE_OK=/scratch/prep' };
        }
        if (cmd === 'rsync' || (cmd === 'bun' && args.join(' ') === `bin/elanous.mjs release prepare --version 0.4.11 --source ${sha} --out ${out}`)) {
          trace.push(cmd === 'rsync' ? `pull:${args.at(-2)?.split(':')[0]}` : 'prepare:hq');
          const dest = args.at(-1)!;
          mkdirSync(dest, { recursive: true });
          writeFileSync(join(dest, 'release.json'), JSON.stringify({ sourceCommit: sha }));
          return success;
        }
        throw new Error(`Unexpected command ${cmd}`);
      };
      const result = prepareRemote({ version: '0.4.11', sha, out, hosts, mirror: '~/mirror', repo: ctx.universeRoot, exec,
        log: line => { if (line.startsWith('PREPARE_HQ_ALARM HQ last resort:')) trace.push('alarm'); } });
      const pass = result.ok && trace.join(' ') === expected;
      ctx.recorder.event('release.prepare', { id, pass, trace, attempts: result.attempts });
      if (!pass) return simWorldFailure(id, JSON.stringify({ expected, trace, result }));
    }
    return { ok: true };
  },
}];
