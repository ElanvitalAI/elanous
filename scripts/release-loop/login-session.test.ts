import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDailyDesktopVisit } from './desktop-daily.js';
import { desktopReleasePolicy } from './desktop-build-node.js';
import { jobEnded, LOGIN_SESSION_CHILD_ENV, plainEnv, runInLoginSession, type LaunchctlResult, type LoginSessionDeps } from './login-session.js';

const folders: string[] = [];
const folder = () => { const f = mkdtempSync(join(tmpdir(), 'login-session-')); folders.push(f); return f; };
afterEach(() => { for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true }); });

const ok = (stdout = ''): LaunchctlResult => ({ status: 0, stdout, stderr: '' });
const no = (stderr = 'Could not find service'): LaunchctlResult => ({ status: 113, stdout: '', stderr });

/** A launchd that runs the job file for real (its command, folder and settings) outside the caller. */
function launchd(o: { session?: string; loggedIn?: boolean; lose?: boolean; hang?: boolean; already?: 'running' | 'ended' | 'starting' } = {}) {
  const calls: string[] = [];
  let plist = '', loaded = o.already !== undefined, alive = o.already === 'running';
  const launchctl = (args: string[]): LaunchctlResult => {
    calls.push(args.map(a => a.split('/').at(-1)).join(' '));
    if (args[0] === 'managername') return ok(`${o.session ?? 'System'}\n`);
    if (args[0] === 'print' && /^gui\/\d+$/.test(args[1]!)) return o.loggedIn === false ? no() : ok('domain');
    if (args[0] === 'print') return loaded ? ok(alive ? '\tpid = 42\n\tlast exit code = (never exited)\n' : o.already === 'starting' ? '\tstate = spawn scheduled\n\tlast exit code = (never exited)\n' : '\tstate = not running\n\tlast exit code = 0\n') : no();
    if (args[0] === 'bootout') { loaded = false; alive = false; return ok(); }
    if (args[0] === 'bootstrap') {
      plist = readFileSync(args[2]!, 'utf8');
      loaded = true;
      return ok();
    }
    if (args[0] === 'kickstart') {
      alive = !!o.hang;
      const strings = (part: string) => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
      const [program, ...rest] = strings(plist.match(/<array>(.*)<\/array>/s)![1]!);
      const block = plist.match(/<dict>(<key>PATH.*?|<key>HOME.*?)<\/dict>/s)![1]!;
      const keys = [...block.matchAll(/<key>([^<]*)<\/key>/g)].map(m => m[1]!);
      const env = Object.fromEntries(strings(block).map((v, i) => [keys[i]!, v]));
      if (!o.lose && !o.hang) {
        const r = spawnSync(program!, rest, { env, encoding: 'utf8' });
        writeFileSync(plist.match(/StandardOutPath<\/key><string>([^<]*)/)![1]!, r.stdout + r.stderr);
      }
      return ok();
    }
    return no();
  };
  let log = '';
  const deps: LoginSessionDeps = { launchctl, platform: 'darwin', pollMs: 1, write: t => { log += t; },
    env: { PATH: process.env.PATH, ELANOUS_RELEASE_STEP_RECEIPT: '/scene/r.json', ELANOUS_FEED_TOKEN: 'scene-secret', APPLE_SIGN_KEYCHAIN_PASSWORD: 'scene-secret' } };
  return { calls, deps, plist: () => plist, log: () => log };
}
function script(body: string): string { const f = join(folder(), 'job.ts'); writeFileSync(f, body); return f; }
const job = (file: string, args: string[] = []) => ({ name: 'scene-0.0.1', script: file, args, timeoutMs: 60_000 });

test('from cron the script runs once in the login session: exit code, output and settings come back, no secret goes along', async () => {
  const s = launchd();
  const file = script(`console.log('arg', process.argv[2], process.env.ELANOUS_RELEASE_STEP_RECEIPT, process.env.${LOGIN_SESSION_CHILD_ENV}, process.env.ELANOUS_FEED_TOKEN); process.exit(7);`);
  expect(await runInLoginSession(job(file, ['a b & c']), s.deps)).toBe(7);
  expect(s.log()).toContain('arg a b & c /scene/r.json 1 undefined');
  expect(s.plist() + s.log() + s.calls.join('\n')).not.toContain('scene-secret');
  // Only this job is taken down.
  expect(s.calls.filter(c => c.startsWith('bootout'))).toEqual([expect.stringMatching(/^bootout ai\.elanous\.release-login\.scene-0\.0\.1\.[0-9a-f]{12}$/)]);
});

test('the login session and a machine that is not a Mac go on themselves', async () => {
  const aqua = launchd({ session: 'Aqua' });
  expect(await runInLoginSession(job('/none'), aqua.deps)).toBeNull();
  expect(aqua.calls).toEqual(['managername']);
  expect(await runInLoginSession(job('/none'), { ...aqua.deps, platform: 'linux' })).toBeNull();
});

test('a job that dies without an exit code, or outlives its limit, is a failure and is taken down', async () => {
  const lost = launchd({ lose: true });
  await expect(runInLoginSession(job('/none'), lost.deps)).rejects.toThrow(/«System».*ended without an exit code/);
  const hung = launchd({ hang: true });
  await expect(runInLoginSession({ ...job('/none'), timeoutMs: 20 }, hung.deps)).rejects.toThrow(/limit and was stopped/);
  for (const s of [lost, hung]) expect(s.calls.at(-1)).toMatch(/^bootout /);
});

test('a bootstrap race returns LoginJobBusy without touching the winning receipt', async () => {
  const dir = folder();
  const receipt = join(dir, 'success.receipt.json');
  const child = script(`import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(receipt)}, 'winner');`);
  let loaded = false, bootstraps = 0;
  const launchctl = (args: string[]): LaunchctlResult => {
    if (args[0] === 'managername') return ok('System\n');
    if (args[0] === 'print' && /^gui\/\d+$/.test(args[1]!)) return ok('domain');
    if (args[0] === 'print') {
      if (bootstraps < 2) return no();
      return loaded ? ok('\tpid = 42\n\tlast exit code = (never exited)\n') : no();
    }
    if (args[0] === 'bootstrap') {
      bootstraps++;
      if (bootstraps === 2) return { status: 36, stdout: '', stderr: 'Service already exists' };
      loaded = true;
      const plist = readFileSync(args[2]!, 'utf8');
      const array = plist.match(/<key>ProgramArguments<\/key><array>(.*?)<\/array>/s)?.[1];
      expect(array).toBeDefined();
      const program = [...array!.matchAll(/<string>(.*?)<\/string>/gs)].map(m => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
      const result = spawnSync(program[0]!, program.slice(1), { encoding: 'utf8' });
      expect(result.status).toBe(0);
      return ok();
    }
    if (args[0] === 'kickstart') return ok();
    if (args[0] === 'bootout') { loaded = false; return ok(); }
    return no();
  };
  let starts = 0;
  const deps: LoginSessionDeps = { launchctl, platform: 'darwin', pollMs: 1, write: () => {}, env: { PATH: process.env.PATH } };
  const run = () => runInLoginSession({ ...job(child), beforeStart: () => { starts++; } }, deps);
  const results = await Promise.allSettled([run(), run()]);
  expect(results.filter(r => r.status === 'fulfilled').map(r => r.value)).toEqual([0]);
  expect(results.filter(r => r.status === 'rejected').map(r => (r.reason as Error).constructor.name)).toEqual(['LoginJobBusy']);
  expect(readFileSync(receipt, 'utf8')).toBe('winner');
  expect(starts).toBe(1);
  expect(bootstraps).toBe(2);
});

test('a second copy is refused and the running one is left alone; an ended leftover is cleared first', async () => {
  // «starting»: launchd holds the job but has not given it a process yet.
  for (const already of ['running', 'starting'] as const) {
    const twice = launchd({ already });
    let cleared = false;
    await expect(runInLoginSession({ ...job('/none'), beforeStart: () => { cleared = true; } }, twice.deps)).rejects.toThrow(/already running/);
    expect([twice.calls.some(c => /^boot/.test(c)), cleared]).toEqual([false, false]);
  }
  const left = launchd({ already: 'ended' });
  expect(await runInLoginSession(job(script('process.exit(0)')), left.deps)).toBe(0);
});

test('nobody logged in, or a job that is still outside the login session, fails with the session name and starts nothing', async () => {
  const out = launchd({ loggedIn: false });
  await expect(runInLoginSession(job('/none'), out.deps)).rejects.toThrow(/«System».*nobody is logged in/);
  const again = launchd({ session: 'Background' });
  await expect(runInLoginSession(job('/none'), { ...again.deps, env: { [LOGIN_SESSION_CHILD_ENV]: '1' } })).rejects.toThrow(/«Background».*still outside/);
  for (const s of [out, again]) expect(s.calls.some(c => /^boot/.test(c))).toBe(false);
});

test('only a recorded end is an end: no answer from launchctl, or no process yet, is not', () => {
  expect(jobEnded({ status: null, stdout: '', stderr: '' })).toBe(false);
  expect(jobEnded(ok('\tstate = spawn scheduled\n\tlast exit code = (never exited)\n'))).toBe(false);
  expect(jobEnded(ok('\tstate = running\n\tpid = 9\n\tlast exit code = 1\n'))).toBe(false);
  expect(jobEnded(ok('\tstate = not running\n\tlast exit code = 3\n'))).toBe(true);
});

test('names that look like a secret stay behind', () => {
  expect(plainEnv({ PATH: 'p', ELANOUS_STATE_DIR: 's', ELANOUS_X_TOKEN: 't', ELANOUS_Y_KEY: 'k', OPENAI_API_KEY: 'o', OTHER: 'x' })).toEqual({ PATH: 'p', ELANOUS_STATE_DIR: 's' });
});

test('the Mac visit of the release runs in the login session; a refusal leaves the Mac failure receipt; Windows stays put', async () => {
  const dir = folder(), receipt = join(dir, 'desktop-build.receipt.json'), cut = join(dir, 'cut.sha');
  writeFileSync(cut, 'a'.repeat(40));
  const args = ['desktop-build', '0.0.1', dir, cut], quiet = { logError: () => {} };
  const visit = (body: string, s = launchd()) => runDailyDesktopVisit(script(`import { existsSync, writeFileSync } from 'node:fs';
    const old = existsSync('${receipt}'); const write = (o: string) => writeFileSync('${receipt}', JSON.stringify({ outcome: o, old, args: process.argv.slice(2) }));\n${body}`), args, receipt, s.deps, quiet);
  const read = () => JSON.parse(readFileSync(receipt, 'utf8'));
  writeFileSync(receipt, JSON.stringify({ outcome: 'ok', from: 'an earlier attempt' }));
  expect(await visit(`write('ok');`)).toBe(0);
  expect(read()).toEqual({ outcome: 'ok', old: false, args: ['--daily', ...args] });
  expect(await visit(`write('fail'); process.exit(1);`)).toBe(1);
  expect(read()).toMatchObject({ outcome: 'fail', old: false }); // the job's own receipt stands
  writeFileSync(join(dir, 'verify.rc'), '0');
  // Dies before its receipt, or says 0 without one: this attempt fails and says so; the earlier receipt is not left standing.
  writeFileSync(receipt, JSON.stringify({ outcome: 'ok', from: 'an earlier attempt' }));
  writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: '0.0.1', tag: 'v0.0.1', sourceCommit: 'a'.repeat(40), distDir: join(dir, 'dist'), publicRepo: 'scene/scene' }));
  for (const code of [137, 0]) {
    expect(await visit(`process.exit(${code});`)).toBe(1);
    expect(read()).toMatchObject({ outcome: 'fail', causeKind: 'mac-signing', cause: `Mac signing job exited ${code} without a receipt` });
  }
  // A second copy leaves the running job's receipt alone.
  writeFileSync(receipt, '{"from":"the running job"}');
  expect(await visit('', launchd({ already: 'running' }))).toBe(1);
  expect(read()).toEqual({ from: 'the running job' });
  expect(await runDailyDesktopVisit('/none', args, receipt, launchd({ loggedIn: false }).deps, quiet)).toBe(1);
  const failed = JSON.parse(readFileSync(receipt, 'utf8'));
  expect([failed.outcome, failed.causeKind]).toEqual(['fail', 'mac-signing']);
  expect(failed.cause).toContain('«System»): nobody is logged in');
  const windows = launchd();
  await runDailyDesktopVisit('/none', ['desktop-win-sign', '0.0.1', dir, cut], join(dir, 'desktop-win-sign.receipt.json'), windows.deps,
    { ...quiet, sign: async () => { throw new Error('scene'); } });
  expect(windows.calls).toEqual([]);
});

test('login-session desktop retry preserves the successful child receipt and output when the next build fails', async () => {
  const dir = folder(), policy = desktopReleasePolicy(), version = '0.4.25', commit = 'a'.repeat(40);
  const receipt = join(dir, 'desktop-build.receipt.json'), output = join(dir, 'desktop-build.output.json');
  const cut = join(dir, 'cut.sha'), marker = join(dir, 'fail');
  writeFileSync(cut, commit); writeFileSync(join(dir, 'verify.rc'), '0');
  writeFileSync(join(dir, 'cli-version.rc'), '0');
  writeFileSync(join(dir, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit,
    distDir: join(dir, policy.cli_dir), publicRepo: 'scene/release' }));
  const child = script(`import { existsSync } from 'node:fs';
    import { runDailyDesktopCli } from ${JSON.stringify(join(import.meta.dir, 'desktop-daily.ts'))};
    process.exitCode = await runDailyDesktopCli(process.argv.slice(3), ${JSON.stringify(receipt)}, {
      build: async () => { if (existsSync(${JSON.stringify(marker)})) throw new Error('Mac signing failed');
        return { outcome: 'ok', assetsDir: '/assets', assets: [], signing: 'mac-developer-id-notarized/windows-unsigned' }; },
      macFeed: async () => ({ outcome: 'ok', verdict: 'pass' })
    });`);
  const args = ['desktop-build', version, dir, cut];
  expect(await runDailyDesktopVisit(child, args, receipt, launchd().deps)).toBe(0);
  const beforeReceipt = readFileSync(receipt, 'utf8'), beforeOutput = readFileSync(output, 'utf8');
  expect(JSON.parse(beforeReceipt).outcome).toBe('ok');
  expect(JSON.parse(beforeOutput).outcome).toBe('ok');
  writeFileSync(marker, 'fail');
  expect(await runDailyDesktopVisit(child, args, receipt, launchd().deps)).toBe(1);
  expect(readFileSync(receipt, 'utf8')).toBe(beforeReceipt);
  expect(readFileSync(output, 'utf8')).toBe(beforeOutput);
});

/** The real `desktop-mac-sign-check.ts`, started as the release graph starts it; only the machine's own commands are stand-ins. */
function realCheck(codesign: number) {
  const dir = folder(), bin = join(dir, 'bin'), cwd = join(dir, 'release-0.0.1'), policy = desktopReleasePolicy().mac_sign;
  mkdirSync(bin); mkdirSync(cwd);
  const say = `import { appendFileSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'; import { spawnSync } from 'node:child_process';
    const a = process.argv.slice(2), child = process.env.${LOGIN_SESSION_CHILD_ENV} === '1', dir = '${dir}';
    appendFileSync(dir + '/calls', JSON.stringify({ by: child ? 'job' : 'caller', cwd: process.cwd(), secret: 'scene-password' === process.env.APPLE_SIGN_KEYCHAIN_PASSWORD, call: '%' + ' ' + a.slice(0, 2).join(' ') }) + '\\n');\n`;
  const values = [[policy.identity_secret, `${policy.identity_prefix} Scene (SIM0000001)`], [policy.keychain_secret, '/scene/release.keychain-db'],
    [policy.notary_profile_secret, 'scene'], [policy.keychain_password_secret, 'scene-password']];
  const commands: Record<string, string> = {
    launchctl: `const job = dir + '/job';
      if (a[0] === 'managername') console.log(child ? 'Aqua' : 'System');
      else if (a[0] === 'print' && a[1].split('/').length > 2) { if (!existsSync(job)) process.exit(113); console.log('last exit code = 0'); }
      else if (a[0] === 'bootout') rmSync(job);
      else if (a[0] === 'bootstrap') {
        const p = readFileSync(a[2], 'utf8'); writeFileSync(dir + '/plist', p); writeFileSync(job, '');
        const strings = (x) => [...x.matchAll(/<string>([^<]*)</g)].map(m => m[1].replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
        const env = p.match(/EnvironmentVariables<[/]key><dict>(.*?)<[/]dict>/s)[1], names = [...env.matchAll(/<key>([^<]*)</g)].map(m => m[1]);
        const [program, ...rest] = strings(p.match(/<array>(.*?)<[/]array>/s)[1]);
        const r = spawnSync(program, rest, { cwd: strings(p.split('WorkingDirectory')[1])[0], env: Object.fromEntries(strings(env).map((v, i) => [names[i], v])), encoding: 'utf8' });
        writeFileSync(strings(p.split('StandardOutPath')[1])[0], r.stdout + r.stderr);
      }`,
    eln: `console.log(${JSON.stringify(values.map(([k, v]) => `export ${k}='${v}'`).join('\n'))});`,
    security: `if (a[0] === 'find-identity') console.log('  1) ABCD "${values[0]![1]}"');`,
    codesign: `process.exit(${codesign});`,
  };
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(join(dir, `${name}.ts`), say.replace("'%'", `'${name}'`) + body);
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(dir, `${name}.ts`)}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  // The gate runs on Linux: the caller believes it is on a Mac, as cron on HQ is.
  writeFileSync(join(dir, 'mac.ts'), `Object.defineProperty(process, 'platform', { value: 'darwin' });`);
  const r = spawnSync(process.execPath, ['--preload', join(dir, 'mac.ts'), join(import.meta.dir, 'desktop-mac-sign-check.ts')], { cwd, encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, APPLE_SIGN_KEYCHAIN_PASSWORD: 'scene-password' } });
  const calls = readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { by: string; cwd: string; secret: boolean; call: string });
  return { code: r.status, text: r.stdout + r.stderr, plist: readFileSync(join(dir, 'plist'), 'utf8'), calls, cwd: realpathSync(cwd) };
}

test('the real signing check, started outside the login session, signs in the job, in the release folder, and brings the result back', () => {
  const good = realCheck(0);
  expect([good.code, good.text]).toEqual([0, expect.stringContaining('this session («Aqua») can sign the Mac app')]);
  const signing = good.calls.filter(c => !c.call.startsWith('launchctl'));
  expect(signing.map(c => c.call.split(' ')[0])).toEqual(['eln', 'security', 'security', 'security', 'codesign']);
  // Every signing command ran in the job, in the caller's folder, and without the password in its settings.
  expect(new Set(signing.map(c => `${c.by} ${realpathSync.native(c.cwd)} ${c.secret}`))).toEqual(new Set([`job ${good.cwd} false`]));
  expect(good.plist).not.toContain('scene-password');
  const bad = realCheck(1);
  expect([bad.code, bad.text]).toEqual([1, expect.stringContaining('the identity is not usable from the signing keychain')]);
  expect(bad.text).not.toContain('scene-password');
}, 30_000);
