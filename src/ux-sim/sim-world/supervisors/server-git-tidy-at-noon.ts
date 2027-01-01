import { mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { serverNoonTidy } from '../../../hq/server-noon-tidy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVER-GIT-TIDY-AT-NOON',
  title: 'Server repository noon housekeeping core',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'server-repo');
    const state = join(ctx.universeRoot, 'ledger');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[], input?: string): string => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', input });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(['init', '-q']);
    git(['config', '--local', 'maintenance.auto', 'false']);
    const tree = git(['mktree'], '');
    const commit = git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', tree], 'unreachable\n');
    const pack = join(repo, '.git', 'objects', 'pack', 'pack');
    for (let i = 0; i < 60; i++) {
      const oid = git(['hash-object', '-w', '--stdin'], `object-${i}`);
      git(['pack-objects', pack], `${oid}\n${i === 0 ? `${commit}\n${tree}\n` : ''}`);
    }
    // The sentinel exists only inside the pack that the real repack will replace.
    const { unlinkSync } = await import('node:fs');
    unlinkSync(join(repo, '.git', 'objects', commit.slice(0, 2), commit.slice(2)));
    // Exercise the production scheduler's CLI in an isolated universe; the OS cron daemon itself is not simulated here.
    const install = spawnSync(process.execPath, ['-e', `import {installServerNoonSchedule} from './src/hq/server-noon-schedule.ts';
import {spawnSync} from 'node:child_process';
const run=(args)=>{const r=spawnSync(process.execPath,['-e',"import {Command} from 'commander'; import {registerScheduleCommands} from './src/cli/schedule-cli.ts'; const p=new Command(); registerScheduleCommands(p); await p.parseAsync(JSON.parse(process.env.SIM_ARGS),{from:'user'});"],{encoding:'utf8',env:{...process.env,SIM_ARGS:JSON.stringify(['schedule',...args])}});return {status:r.status,stdout:r.stdout,stderr:r.stderr};};
const x={host:'msb1',expectedHost:'msb1',home:process.env.HOME,bun:process.execPath,run};
console.log(installServerNoonSchedule(x)); console.log(installServerNoonSchedule(x));`], {
      cwd: join(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: ctx.universeRoot, NODE_ENV: 'test', ELANOUS_STATE_DIR: join(ctx.universeRoot, 'schedule-state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    if (install.status !== 0 || install.stdout.trim() !== 'installed\nalready-installed') return { ok: false, diff: `isolated schedule installer ${ctx.universeRoot}: ${install.stderr.replaceAll('\n', ' ')} ${install.stdout}` };
    const scheduled = readFileSync(join(ctx.universeRoot, 'schedule-state', 'crontab'), 'utf8').trim().split('\n');
    if (scheduled.length !== 1 || !scheduled[0]?.startsWith('0 12 * * * nice -n 10 ') || !scheduled[0].includes('/source/elanous-agent/scripts/server-noon-tidy.ts')) return { ok: false, diff: `unexpected scheduled entry: ${JSON.stringify(scheduled)}` };
    const noon = new Date(2026, 11, 24, 12, 0);
    const quiet = serverNoonTidy(repo, state, new Date(2026, 11, 24, 6, 0));
    const result = serverNoonTidy(repo, state, noon);
    const duplicate = serverNoonTidy(repo, state, noon);
    const lines = readFileSync(join(state, 'ledger.jsonl'), 'utf8').trim().split('\n');
    const row = JSON.parse(lines[0]!);
    const wrong: string[] = [];
    if (quiet !== null) wrong.push('06:00 must not run');
    if (result?.before !== 60) wrong.push(`before packs: ${result?.before}`);
    if (!result || result.after >= 60 || result.seconds < 0 || result.freeBytes <= 0) wrong.push(`measurement: ${JSON.stringify(result)}`);
    if (lines.length !== 1 || row.before !== 60 || row.after !== result?.after) wrong.push('ledger before/after');
    if (duplicate !== null) wrong.push('duplicate noon run');
    if (git(['cat-file', '-t', commit]) !== 'commit') wrong.push('unreachable commit lost');
    if (git(['config', '--local', '--get', 'maintenance.auto']) !== 'false') wrong.push('maintenance.auto changed');
    ctx.recorder.event('server-noon-tidy-core', { result, wrong });
    return wrong.length ? { ok: false, diff: wrong.join(' | ') } : { ok: true };
  },
}];
