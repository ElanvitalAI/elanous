import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareRemote, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-SERVERS-SAME-BUILD-ERROR-STOPS-THE-RELEASE',
  title: 'Two matching build failures stop remote preparation',
  async run(ctx) {
    const cases = [
      { name: 'compiler', lines: ['src/a.ts: error TS2322: wrong type', 'src/a.ts: error TS2322: wrong type'], stop: true },
      { name: 'test', lines: ['(fail) widgets > works', '(fail) widgets > works'], stop: true },
      { name: 'volatile', lines: ['/tmp/elanous-prepare-abc/src/a.ts: error TS2322 at 12:34:56 (12ms)', '/tmp/elanous-prepare-def/src/a.ts: error TS2322 at 13:35:57 (99ms)'], stop: true },
      { name: 'different', lines: ['error TS2322: wrong type', 'error TS2345: wrong argument'], stop: false },
      { name: 'disk', lines: ['error: no space left on device', 'error: no space left on device'], stop: false },
      { name: 'connection', lines: ['error: connection lost', 'error: connection lost'], stop: false },
      { name: 'recovery', lines: ['error TS2322: wrong type'], stop: false },
      { name: 'prebuild', lines: ['error: install failed', 'error: install failed'], stop: true, prebuild: true },
      { name: 'a158', lines: ['A158 Nexus: first run\nerror: health', 'A158 Nexus: first run\nerror: health'], stop: true, a158: true },
    ];
    for (const c of cases) {
      const out = join(ctx.universeRoot, c.name, 'prep');
      const logs: string[] = []; const asked: string[] = [];
      const exec: Exec = (cmd, args, input) => {
        if (cmd === 'ssh') {
          if (input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
          const host = args[4]!; asked.push(host); const i = Number(host.slice(-1)) - 1;
          return i < c.lines.length
            ? { status: 1, stdout: `PREPARE_REMOTE_DIR=/remote/${host}\n`, stderr: c.prebuild ? '' : 'PREPARE_REMOTE_BUILD_STARTED=1\n' }
            : { status: 0, stdout: `PREPARE_REMOTE_DIR=/remote/${host}\nPREPARE_REMOTE_OK=/remote/${host}/prep\n`, stderr: '' };
        }
        if (cmd === 'rsync') {
          const source = args.at(-2)!; const dest = args.at(-1)!;
          if (source.endsWith('/full.log')) writeFileSync(dest, c.lines[Number(source[1]) - 1]!);
          else { mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'release.json'), '{}'); }
          return { status: 0, stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${cmd}`);
      };
      const result = prepareRemote({ version: '0.4.31', sha: 'a'.repeat(40), out, hosts: ['h1', 'h2', 'h3'], mirror: '/mirror', exec, log: l => logs.push(l) });
      if (result.ok === c.stop || asked.length !== (c.stop ? 2 : c.lines.length + 1)) return simWorldFailure(c.name, JSON.stringify({ result, asked }));
      if (c.stop && !c.prebuild && !c.a158 && (!JSON.stringify(result).includes('h1 and h2') || !JSON.stringify(result).includes(c.lines[1]!) || !logs.some(l => l.includes('h1 and h2') && l.includes(c.lines[1]!)))) return simWorldFailure(c.name, JSON.stringify({ result, logs }));
      if (c.name === 'recovery' && (result.failedBuilds?.[0]?.host !== 'h1' || !result.failedBuilds[0].detail.includes('log='))) return simWorldFailure(c.name, JSON.stringify(result));
      ctx.recorder.event('release.prepare', { name: c.name, result, asked, logs });
    }
    return { ok: true };
  },
}];
