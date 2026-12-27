// RAIL-INSTALL-BOX: one install step cannot take a server down. Real bash, real git; only ssh is a local shell and bun/eln are stand-ins.
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResourceFacts } from '../resource-facts/types.js';
import { boxedStep, createRailInstallDevice, remoteStepScript, worldRailTargets } from './rail-world-install.js';

const top = mkdtempSync(join(tmpdir(), 'rail-box-'));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const URL = 'https://example.invalid/r.git';
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A server: its own home, a git config that maps the GitHub URL to a mirror on its disk, and an ssh that runs the step there. */
function server(name: string, mirror: 'shallow' | 'relative' | 'none') {
  const home = join(top, name), bin = join(home, 'bin'), src = join(home, 'src'), pin = join(home, 'pin');
  for (const dir of [bin, src, pin]) mkdirSync(dir, { recursive: true });
  git(src, 'init', '-q');
  for (let i = 0; i < 4; i++) { writeFileSync(join(src, `f${i}`), String(i)); git(src, 'add', '.'); git(src, 'commit', '-qm', String(i)); }
  const sha = git(src, 'rev-parse', 'HEAD');
  git(home, 'clone', '-q', '--bare', '--depth', '1', `file://${src}`, 'mirror.git');
  writeFileSync(join(home, 'gitconfig'), mirror !== 'none' ? `[url "${mirror === 'relative' ? './mirror.git' : `${home}/mirror.git`}"]\n\tinsteadOf = ${URL}\n[protocol "file"]\n\tallow = always\n` : '');
  git(pin, 'init', '-q'); git(pin, 'remote', 'add', 'origin', URL);
  writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bin, 'eln'), `#!/bin/sh\necho ${sha}\n`, { mode: 0o755 });
  const ssh = join(home, 'ssh');
  writeFileSync(ssh, `#!/bin/bash\ncd '${home}'; export HOME='${home}' PATH='${bin}':"$PATH" GIT_CONFIG_GLOBAL='${home}/gitconfig' GIT_TRACE='${home}/trace' GIT_TERMINAL_PROMPT=0\nexec bash -c "\${@: -1}"\n`, { mode: 0o755 });
  const install = () => createRailInstallDevice('hq', pin, undefined, { sshCommand: ssh })({ host: 'spot-1', sha, env: {} });
  return { sha, install, trace: () => readFileSync(join(home, 'trace'), 'utf8') };
}
const step = (argv: [string, ...string[]], ms: number, edit: (a: string[]) => void = () => {}) => {
  const boxed = [...boxedStep(argv, ms)] as [string, ...string[]];
  edit(boxed);
  const r = spawnSync('/bin/sh', ['-c', remoteStepScript(boxed)], { encoding: 'utf8' });
  return { rc: r.status, out: r.stdout.trim(), over: /RAIL_BOX over (.*)/.exec(r.stderr)?.[1] ?? null };
};

/** A step that starts too many processes, for these tests. It ends by itself when nothing stops it (12-23 a loop without an end left 4,800 on HQ):
 *  no new process after 4 s or 300, and each lives 15 s — even when the test or the code under test dies. */
const marked = (n: number) => `sleep 15.${n}${process.pid}`;
const runaway = (one: string) => `end=$((SECONDS+4)); n=0; while [ $n -lt 300 ] && [ $SECONDS -lt $end ]; do ${one} & n=$((n+1)); sleep 0.02; done`;

describe.skipIf(process.platform === 'win32')('RAIL-INSTALL-BOX', () => {
  test.each(['shallow', 'relative'] as const)('a server that reads GitHub from a shallow mirror on its disk (%s path): git does not call itself', async kind => {
    const s = server(kind, kind);
    const r = await s.install();
    if (kind === 'shallow') expect(r).toMatchObject({ ok: true, installedSha: s.sha }); // a relative path stops at the next step, whose folder is another
    expect(s.trace().split('\n').filter(l => /run_command: .*git.* fetch/.test(l)).length).toBe(0); // 12-23: hundreds
  }, 60_000);

  test('a server that reads GitHub itself still takes only what it needs', async () => {
    const s = server('direct', 'none');
    expect((await s.install()).ok).toBe(false); // example.invalid does not answer
    expect(s.trace()).toMatch(/git clone --no-checkout --filter=blob:none/);
  }, 60_000);

  test('a step that keeps starting processes is ended on the server, with every process it started', () => {
    const mark = marked(1);
    const r = step(['bash', '-c', runaway(mark)], 60_000, a => { a[5] = '20'; });
    expect(r).toMatchObject({ rc: 125 });
    expect(r.over).toMatch(/^processes \d+ of 20$/);
    expect(spawnSync('pgrep', ['-f', mark]).status).toBe(1);
  }, 30_000);

  test('children that outlive the step stay under the limits, and none is left behind', () => {
    const mark = marked(2), alive = () => spawnSync('pgrep', ['-f', mark]).status === 0;
    const r = step(['bash', '-c', `(${runaway(mark)}) >/dev/null 2>&1 & exit 0`], 60_000, a => { a[5] = '20'; });
    expect(r.over).toMatch(/^processes \d+ of 20$/);
    expect(alive()).toBe(false);
    expect(step(['bash', '-c', `${mark} >/dev/null 2>&1 & echo done; exit 3`], 60_000)).toEqual({ rc: 3, out: 'done', over: null });
    expect(alive()).toBe(false);
  }, 40_000);

  test('a limit reached while the old checkout is being saved is reported as the limit', async () => {
    const dir = join(top, 'saving'), ssh = join(dir, 'ssh');
    mkdirSync(dir); git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', URL);
    writeFileSync(ssh, `#!/bin/sh\ncase "$*" in *porcelain*) echo 'RAIL_BOX over time 27 s' >&2; exit 125;; *) echo .git;; esac\n`, { mode: 0o755 });
    const r = await createRailInstallDevice('hq', dir, undefined, { sshCommand: ssh })({ host: 'spot-1', sha: 'a'.repeat(40), env: {} });
    expect(r).toMatchObject({ ok: false, detail: 'git failed (125) · over the install limit: time 27 s', limit: 'time 27 s' });
  });

  test('a step over its time or its memory is ended too, and the reason reaches HQ', () => {
    expect(step(['sleep', '20'], 5000)).toMatchObject({ rc: 125, over: 'time 2 s' });
    expect(step(['sleep', '20'], 60_000, a => { a[6] = '0'; }).over).toMatch(/^memory \d+ of 0 MB$/);
  }, 30_000);

  test('a step inside the limits keeps its output and its exit code', () => {
    expect(step(['sh', '-c', 'echo "a  b"; exit 7'], 30_000)).toEqual({ rc: 7, out: 'a  b', over: null });
    expect(step(['sh', '-c', 'exit 255'], 30_000).rc).toBe(254);
  }, 30_000);

  test('one server is passed by and the others go on; HQ is never passed by', () => {
    const facts = { hosts: ['hq', 'a', 'b'].map(host => ({ host, source: 'ledger', health: 'healthy', paid: false, hq: host === 'hq' })) } as unknown as ResourceFacts;
    const said: string[] = [];
    expect(worldRailTargets(facts, 'hq', undefined, h => said.push(h), ['a', 'hq'])).toEqual(['hq', 'b']);
    expect(worldRailTargets(facts, 'hq', 'hq a b', h => said.push(h), ['a', 'hq'])).toEqual(['hq', 'b']);
    expect(said).toEqual(['a', 'a']);
  });
});
