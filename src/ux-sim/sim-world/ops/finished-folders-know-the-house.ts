import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

/** `~/.elanous` is a link at the headquarters. The clean-up of finished work folders reads there which missions ended and which still run.
 *  Under the real folder it took the house for a test and read an empty record beside the hands: a running mission was unknown to it. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINISHED-FOLDERS-KNOW-THE-HOUSE', title: 'The preview of the folder clean-up names the ended mission and keeps the running one under either name of the operating house; a test house names none',
  run: async ({ universeRoot, recorder }) => {
    mkdirSync(join(universeRoot, 'home'), { recursive: true });
    const home = realpathSync(join(universeRoot, 'home')), link = join(home, '.elanous'), real = join(home, '.elanous-hqstate'), test = join(home, 'a-test-house');
    for (const dir of [join(real, 'agent-missions'), test, join(home, 'work'), join(home, 'hands/HANDONE/worktrees'), join(home, 'fleet-work/batch')]) mkdirSync(dir, { recursive: true });
    symlinkSync(real, link);
    const repo = join(home, 'source'), hq = join(home, 'hq.git'), ended = join(home, 'fleet-work/batch/ended'), running = join(home, 'hands/HANDONE/worktrees/running');
    const git = (...args: string[]): void => { execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' }); };
    mkdirSync(repo); git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'work.txt'), 'work\n'); git('add', 'work.txt'); git('commit', '-qm', 'work'); git('init', '-q', '--bare', hq); git('remote', 'add', 'origin', hq); git('push', '-q', 'origin', 'HEAD:refs/heads/main');
    for (const [tree, status] of [[ended, 'completed'], [running, 'running']] as const) {
      git('worktree', 'add', '-q', '--detach', tree, 'HEAD');
      writeFileSync(join(real, 'agent-missions', `${status}.json`), JSON.stringify({ cwd: tree, status, updatedAt: new Date().toISOString() }));
    }
    const probe = join(home, 'work/probe.ts'), from = (path: string) => JSON.stringify(join(REPO, path));
    writeFileSync(probe, `import { handWorktreeAgeGc } from ${from('src/kit/hand-workspace/cli.ts')};
import { liveHandWtAgeDeps } from ${from('src/kit/reap/hand-wt-age.ts')};
const lines: string[] = [], write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((text: unknown) => { lines.push(String(text)); return true; }) as never; console.log = (line: unknown) => { lines.push(String(line)); };
await handWorktreeAgeGc({ json: true, hqHost: 'headquarters' }, { root: ${JSON.stringify(join(home, 'hands'))}, host: 'headquarters',
  deps: { ...liveHandWtAgeDeps, now: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), freeMb: () => 50_000, busyPaths: () => [] } });
const r = JSON.parse(lines.join(''));
write('RESULT ' + JSON.stringify({ apply: r.apply, removed: [...r.removed].sort() }) + '\\n'); process.exit(0);`);
    const ask = (stateDir: string): unknown => {
      const env: Record<string, string | undefined> = { ...process.env, HOME: home };
      for (const key of Object.keys(env)) if (/^ELANOUS_/u.test(key)) delete env[key];
      Object.assign(env, { ELANOUS_STATE_DIR: stateDir, ELANOUS_STATE_DIR_SOURCE: 'explicit' });
      const run = Bun.spawnSync([process.execPath, probe], { cwd: join(home, 'work'), env });
      const line = run.stdout.toString().split('\n').find(l => l.startsWith('RESULT '));
      return line ? JSON.parse(line.slice('RESULT '.length)) : run.stderr.toString().slice(-600);
    };
    const r = { link: ask(link), realFolder: ask(real), testHouse: ask(test) }, stay = existsSync(ended) && existsSync(running);
    recorder.event('houses', { ...r, stay });
    const house = { apply: false, removed: [ended] };
    return { ok: stay && JSON.stringify([r.link, r.realFolder]) === JSON.stringify([house, house]) && JSON.stringify(r.testHouse) === JSON.stringify({ apply: false, removed: [running] }), diff: JSON.stringify({ ...r, stay }) };
  },
}];
