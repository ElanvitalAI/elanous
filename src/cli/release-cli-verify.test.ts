import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_VERIFY_RAIL_ACTOR, prepareRelease, PUBLIC_REPO_ABSENT, readVerifyDocsResult, runReleaseInstaller, verifyRelease, verifySelfUpdateEnv, releaseNotesPageUrl, type Runner } from './release-cli.js';
import { liveRailDoor } from '../kit/stage-ledger/rail-live.js';

// 상태 왕복 가짜 — memory add 로 받은 nonce 를 search 가 돌려주고, logs 는 «지금» 쓰인 행을 낸다.
let lastNonce = '';
function stateOk(a: readonly string[]): { status: number; stdout: string; stderr: string } {
  if (String(a[0]).endsWith('/nexus-first-run.ts')) return { status: 0, stdout: JSON.stringify({ ok: true,
    versionLine: `0.1.1 ${'a'.repeat(40)}`, health: 200, healthOk: true, app: 200,
    testUniverse: true, pid: 12345, ownPidStopped: true, forcedKill: false, exitCode: 0 }), stderr: '' };
  if (a[0] === 'nexus' && a[1] === '--status') return { status: 0, stdout: '  status    not running\n', stderr: '' };
  if (a[0] === 'memory' && a[1] === 'add') { lastNonce = String(a[3]).replace('release-verify-', ''); return { status: 0, stdout: 'saved', stderr: '' }; }
  if (a[0] === 'memory' && a[1] === 'search') return { status: 0, stdout: `match release-verify-${lastNonce}`, stderr: '' };
  if (a[0] === 'logs') return { status: 0, stdout: `{"_meta":{}}\n{"id":2,"ts_ms":${Date.now()}}\n`, stderr: '' };
  return { status: 0, stdout: '', stderr: '' };
}

// 노트 페이지 확인 curl(-w %{http_code}) 가짜 — 기본 200.
const notesCurl = (a: readonly string[], code = '200') => (a.includes('-w') ? { status: 0, stdout: code, stderr: '' } : null);

describe('release verify — 공개 주소로 끝까지', () => {
  test('verify fails a successful installer when Nexus first-run health/app or PID receipt fails', async () => {
    const lines: string[] = [];
    const run: Runner = (c, a) => {
      if (String(a[0]).endsWith('/nexus-first-run.ts')) return { status: 0, stdout: JSON.stringify({
        ok: false, health: 200, healthOk: true, app: 404, testUniverse: true, pid: 12345,
        ownPidStopped: true, forcedKill: false, exitCode: 0 }), stderr: '' };
      if (c === 'curl') return notesCurl(a) ?? { status: 0, stdout: 'installer', stderr: '' };
      if (a[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' };
      return stateOk(a);
    };
    const result = await verifyRelease({ version: '0.1.1', log: line => lines.push(line) }, run);
    expect(result.ok).toBe(false);
    expect(result.nexusFirstRun?.app).toBe(404);
    expect(lines.some(line => line.includes('A158 nexus health=200') && line.includes('FAIL'))).toBe(true);
  });

  test('prepare cannot skip mandatory first startup verification', async () => {
    await expect(prepareRelease({ version: '0.3.25', skipE2e: true })).rejects.toThrow('A158');
  });
  test('verify stops its daemon and releases the default loopback port before cleanup', async () => {
    const daemon = createServer();
    await new Promise<void>((resolve, reject) => {
      daemon.once('error', reject);
      daemon.listen(0, '127.0.0.1', () => resolve());
    });
    const address = daemon.address();
    if (!address || typeof address === 'string') throw new Error('test daemon did not bind a TCP port');
    const port = address.port;
    let stopCalled = false;
    let daemonClosed: Promise<void> | undefined;
    const runner: Runner = (command, args) => {
      if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--stop') {
        stopCalled = true;
        daemonClosed = new Promise<void>((resolve, reject) => daemon.close((error) => error ? reject(error) : resolve()));
        return { status: 0, stdout: 'stopping\n', stderr: '' };
      }
      if (command.endsWith('/bin/elanous') && args[0] === 'nexus' && args[1] === '--status')
        return { status: 0, stdout: '  status    not running\n', stderr: '' };
      if (command === 'curl') return notesCurl(args) ?? { status: 0, stdout: 'installer', stderr: '' };
      if (args[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' };
      return stateOk(args);
    };
    try {
      const verified = await verifyRelease({ version: '0.1.1', log: () => {} }, runner);
      expect(verified.daemonStopped).toBe(true);
      expect(stopCalled).toBe(true);
      await daemonClosed;
      const portProbe = createServer();
      await new Promise<void>((resolve, reject) => {
        portProbe.once('error', reject);
        portProbe.listen(port, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
    } finally {
      if (daemon.listening) await new Promise<void>((resolve) => daemon.close(() => resolve()));
    }
  });

  test('prepare와 verify의 로컬 설치기는 명시적 동의 --yes를 전달한다', async () => {
    const calls: Array<{ command: string; args: readonly string[]; input?: string }> = [];
    const runner: Runner = (command, args, _cwd, options) => {
      calls.push({ command, args, input: options?.input });
      return { status: 0, stdout: '', stderr: '' };
    };
    runReleaseInstaller('local installer', '/tmp/prepare-home', {}, runner);
    expect(calls[0]).toEqual({ command: 'bash', args: ['-s', '--', '--yes', '--no-modify-path', '--no-setup'], input: 'local installer' });

    const verifyCalls: Array<{ command: string; args: readonly string[] }> = [];
    const verifyRunner: Runner = (command, args) => {
      verifyCalls.push({ command, args });
      if (command === 'curl') return notesCurl(args) ?? { status: 0, stdout: 'installer', stderr: '' };
      return args[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(args);
    };
    await verifyRelease({ version: '0.1.1', log: () => {} }, verifyRunner);
    expect(verifyCalls.find((call) => call.command === 'bash')).toEqual({ command: 'bash', args: ['-s', '--', '--yes', '--no-modify-path', '--no-setup'] });
  });

  test('prepare preserves all public export leak diagnostics', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-leaks-'));
    const repoRoot = join(root, 'repo');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const markers = Array.from({ length: 80 }, (_, i) => `marker src/example-${i}.ts:${i + 1}`).join('\n');
    let exportArgs: readonly string[] = [];
    const runner: Runner = (command, args) => {
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 1, stdout: '', stderr: 'remote: Repository not found.' };
        if (args[0] === 'worktree' && args[1] === 'add') {
          mkdirSync(join(root, 'out', 'source'), { recursive: true });
          writeFileSync(join(root, 'out', 'source', 'package.json'), JSON.stringify({ version: '0.1.1' }));
        }
        return { status: 0, stdout: 'fixture\n', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        exportArgs = args;
        return { status: 1, stdout: '', stderr: markers };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out: join(root, 'out'), repoRoot, log: () => {} }, runner)).rejects.toThrow(markers);
      expect(exportArgs).toContain('--all');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('RELEASE-PUBLIC-CLONE-STOP: a DNS failure on the public clone stops prepare — never a new public history', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-clone-dns-'));
    const repoRoot = join(root, 'repo');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const calls: string[] = [];
    const runner: Runner = (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 128, stdout: '', stderr: "fatal: unable to access 'https://github.com/ElanvitalAI/elanous.git/': Could not resolve host: github.com" };
        if (args[0] === 'worktree' && args[1] === 'add') {
          mkdirSync(join(root, 'out', 'source'), { recursive: true });
          writeFileSync(join(root, 'out', 'source', 'package.json'), JSON.stringify({ version: '0.1.1' }));
        }
        return { status: 0, stdout: 'fixture\n', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        mkdirSync(String(args[args.indexOf('--out') + 1]), { recursive: true });
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out: join(root, 'out'), repoRoot, log: () => {} }, runner))
        .rejects.toThrow('새 이력으로 시작하지 않는다');
      expect(calls.some((c) => c.startsWith('git init'))).toBe(false);
      expect(PUBLIC_REPO_ABSENT.test('remote: Repository not found.')).toBe(true);
      expect(PUBLIC_REPO_ABSENT.test('Could not resolve host: github.com')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each(['installer', 'Nexus'])('prepare %s failure preserves diagnostics in the node log and error', async (failure) => {
    const root = mkdtempSync(join(tmpdir(), 'release-prepare-installer-failure-'));
    const repoRoot = join(root, 'repo');
    const out = join(root, 'out');
    mkdirSync(join(repoRoot, 'node_modules'), { recursive: true });
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ version: '0.1.1' }));
    const git = (...args: string[]) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
    expect(git('init', '-q').status).toBe(0);
    expect(git('config', 'user.name', 'Fixture').status).toBe(0);
    expect(git('config', 'user.email', 'fixture@example.invalid').status).toBe(0);
    expect(git('add', 'package.json').status).toBe(0);
    expect(git('commit', '-qm', 'fixture').status).toBe(0);
    const stderrTail = 'installer-failure-'.repeat(70).slice(-1_000);
    const log: string[] = [];
    const runner: Runner = (command, args, cwd) => {
      if (command === 'git') {
        if (args[0] === 'clone') return { status: 1, stdout: '', stderr: 'remote: Repository not found.' };
        const result = spawnSync(command, [...args], { cwd, encoding: 'utf8' });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr };
      }
      if (command === 'bun' && args[0] === 'scripts/public-export.ts') {
        const exportDir = String(args[args.indexOf('--out') + 1]);
        mkdirSync(join(exportDir, 'scripts'), { recursive: true });
        mkdirSync(join(exportDir, 'apps', 'pwa'), { recursive: true });
        writeFileSync(join(exportDir, 'scripts', 'uninstall.sh'), '#!/bin/bash\n');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === 'bun' && args[0] === 'bin/elanous.mjs') {
        mkdirSync(join(cwd, 'apps', 'pwa', 'out'), { recursive: true });
        writeFileSync(join(cwd, 'apps', 'pwa', 'out', 'index.html'), '<html></html>');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command === 'bun' && String(args[0]).endsWith('scripts/release-build.ts')) {
        const distDir = String(args[args.indexOf('--out') + 1]);
        mkdirSync(distDir, { recursive: true });
        const files = ['elanous.tgz', 'install.sh', 'install.ps1'].map((name) => {
          const body = `fixture ${name}`;
          writeFileSync(join(distDir, name), body);
          return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
        });
        writeFileSync(join(distDir, 'SHA256SUMS'), files.map((file) => `${file.sha256}  ${file.name}`).join('\n') + '\n');
        return { status: 0, stdout: JSON.stringify({ files }), stderr: '' };
      }
      if (command === 'bash' && args[0] === '-s') return { status: failure === 'installer' ? 1 : 0, stdout: '', stderr: `prefix${stderrTail}` };
      if (command === 'bash') return { status: 0, stdout: '', stderr: '' };
      if (failure === 'Nexus' && args[0] === '--version') {
        const commit = runner('git', ['rev-parse', 'HEAD'], join(out, 'public')).stdout.trim();
        return { status: 0, stdout: `0.1.1 ${commit}`, stderr: '' };
      }
      if (String(args[0]).endsWith('nexus-first-run.ts')) return { status: 1, stdout: '{"ok":false,"error":"health timeout"}', stderr: '' };
      if (args[0] === '--version') return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    };
    try {
      await expect(prepareRelease({ version: '0.1.1', source: 'HEAD', out, repoRoot, log: (line) => log.push(line) }, runner))
        .rejects.toThrow(failure === 'Nexus' ? '로컬 끝까지 실패 — A158 Nexus: health timeout' : `설치 stderr tail «${stderrTail}»`);
      expect(log.some((line) => line.includes(`설치 stderr tail «${stderrTail}»`))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('고정 버전이면 download/v<버전> 설치기를 받고, --version 이 그 버전으로 시작해야 ok', async () => {
    const urls: string[] = [];
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const run: Runner = (c, a) => {
      calls.push({ command: c, args: a });
      if (c === 'curl') { const n = notesCurl(a); if (n) return n; urls.push(String(a[1])); return { status: 0, stdout: 'echo installer', stderr: '' }; }
      if (a[0] === '--version') return { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' };
      return stateOk(a);
    };
    const r = await verifyRelease({ version: '0.1.1', log: () => {} }, run);
    expect(urls).toEqual(['https://github.com/ElanvitalAI/elanous/releases/download/v0.1.1/install.sh']);
    expect(r.ok).toBe(true);
    expect(r.daemonStopped).toBe(true);
    expect(r.steps?.daemonStop).toBe(0);
    expect(calls.find((call) => call.command === 'bash' && call.args[0] === '-s')?.args).toContain('--no-setup');
    expect(calls.some((call) => call.args[0] === 'nexus' && call.args[1] === '--stop')).toBe(true);
    expect(calls.some((call) => call.args[0] === 'nexus' && call.args[1] === '--status')).toBe(true);
    const wrong: Runner = (c, a) => (c === 'curl' && notesCurl(a) ? notesCurl(a)! : a[0] === '--version' ? { status: 0, stdout: `0.1.0 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(a));
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, wrong)).ok).toBe(false);
  });

  test('검증 환경은 물려받은 ELANOUS_*·XDG_* 를 걷는다 — 상태 왕복이 운영 저장소에 쓰지 않게', async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const saved = { s: process.env.ELANOUS_STATE_DIR, x: process.env.XDG_DATA_HOME };
    process.env.ELANOUS_STATE_DIR = '/real/state'; process.env.XDG_DATA_HOME = '/real/xdg';
    try {
      const run: Runner = (c, a, cwd, o) => { if (o?.env) seen.push(o.env); return c === 'curl' ? (notesCurl(a) ?? { status: 0, stdout: 'x', stderr: '' }) : a[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}`, stderr: '' } : stateOk(a); };
      await verifyRelease({ version: '0.1.1', log: () => {} }, run);
    } finally {
      if (saved.s === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.s;
      if (saved.x === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = saved.x;
    }
    expect(seen.length).toBeGreaterThan(3);
    for (const env of seen) { expect(env.ELANOUS_STATE_DIR).toBeUndefined(); expect(env.XDG_DATA_HOME).toBeUndefined(); expect(env.HOME).toContain('elanous-release-verify-'); }
  });

  test('--version 이 맞아도 상태 왕복(기억 · 로그)이 안 되면 ok 가 아니다', async () => {
    const base: Runner = (c, a) => (c === 'curl' ? (notesCurl(a) ?? { status: 0, stdout: 'echo installer', stderr: '' }) : a[0] === '--version' ? { status: 0, stdout: `0.1.1 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a));
    const noMemory: Runner = (c, a, cwd, o) => (a[0] === 'memory' && a[1] === 'search' ? { status: 0, stdout: 'no matches', stderr: '' } : base(c, a, cwd, o));
    const oldLogs: Runner = (c, a, cwd, o) => (a[0] === 'logs' ? { status: 0, stdout: '{"id":1,"ts_ms":1}\n', stderr: '' } : base(c, a, cwd, o));
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, base)).ok).toBe(true);
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, noMemory)).ok).toBe(false);
    expect((await verifyRelease({ version: '0.1.1', log: () => {} }, oldLogs)).ok).toBe(false);
    // 빈 HOME — 데몬이 한 번도 안 떠 로그 스토어가 없다(📏 09-25 이 맥 실측). 실패도 통과도 아니고 «안 쟀다»고 말한다.
    const lines: string[] = [];
    const noStore: Runner = (c, a, cwd, o) => (a[0] === 'logs' ? { status: 1, stdout: '', stderr: 'elanous logs: 열 수 있는 로그 스토어 없음 — scope={"registeredStores":0,"unopenedStores":0}' } : base(c, a, cwd, o));
    expect((await verifyRelease({ version: '0.1.1', log: (l) => lines.push(l) }, noStore)).ok).toBe(true);
    expect(lines.join('\n')).toContain('로그 왕복 안 잼');
  });
});

describe('release verify — 노트 페이지가 문서 사이트에 있나(🅕 09-27 · 0.2.2 노트 누락)', () => {
  test('정식 판은 docs 노트 페이지가 200 이어야 ok · 없으면 경로를 말한다 · 선행 판은 안 잰다', async () => {
    const pages: string[] = [];
    const mk = (code: string): Runner => (c, a) => {
      if (c === 'curl' && a.includes('-w')) { pages.push(String(a[a.length - 1])); return { status: 0, stdout: code, stderr: '' }; }
      if (c === 'curl') return { status: 0, stdout: 'echo installer', stderr: '' };
      return a[0] === '--version' ? { status: 0, stdout: `0.2.2 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a);
    };
    const ok = await verifyRelease({ version: '0.2.2', log: () => {} }, mk('200'));
    expect(ok.ok).toBe(true);
    expect(ok.notesPage).toBe('ok');
    expect(pages).toEqual(['https://docs.elanous.ai/releases/0-2-2/']);
    const lines: string[] = [];
    const missing = await verifyRelease({ version: '0.2.2', log: (l) => lines.push(l) }, mk('404'));
    expect(missing.ok).toBe(false);
    expect(missing.notesPage).toBe('missing');
    expect(lines.join('\n')).toContain('release/public/docs/releases/0.2.2.md');
    expect(releaseNotesPageUrl('0.3.0-rc.1')).toBeNull();
  });

  test('explicit early verification defers the notes check without reporting a page success', async () => {
    let pageRequests = 0;
    const runner: Runner = (c, a) => {
      if (c === 'curl' && a.includes('-w')) { pageRequests++; return { status: 0, stdout: '404', stderr: '' }; }
      if (c === 'curl') return { status: 0, stdout: 'echo installer', stderr: '' };
      return a[0] === '--version' ? { status: 0, stdout: `0.2.2 261121_0855 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a);
    };
    const early = await verifyRelease({ version: '0.2.2', deferNotesCheck: true, log: () => {} }, runner);
    expect(early.ok).toBe(true);
    expect(early.notesPage).toBe('deferred');
    expect(pageRequests).toBe(0);
    const final = await verifyRelease({ version: '0.2.2', log: () => {} }, runner);
    expect(final.ok).toBe(false);
    expect(final.notesPage).toBe('missing');
    expect(pageRequests).toBe(1);
  });

  test('RELEASE-TAIL-VERIFY-NOTES: isolated self-update carries rail actor (no rc=2 refusal) and notes page honors docs-result.json (local & remote)', async () => {
    const saved = { a: process.env.ELANOUS_ACTOR, t: process.env.ELANOUS_TRACK, s: process.env.ELANOUS_SEAT };
    delete process.env.ELANOUS_ACTOR;
    delete process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_SEAT;
    const tmp = mkdtempSync(join(tmpdir(), 'verify-tail-notes-'));
    try {
      let selfUpdateEnv: NodeJS.ProcessEnv | undefined;
      let otherEnv: NodeJS.ProcessEnv | undefined;
      const runWithCode = (code: string): Runner => (c, a, _cwd, o) => {
        if (a[0] === 'self-update') selfUpdateEnv = o?.env;
        else if (a[0] === '--version') otherEnv = o?.env;
        if (c === 'curl' && a.includes('-w')) return { status: 0, stdout: code, stderr: '' };
        if (c === 'curl') return { status: 0, stdout: 'echo installer', stderr: '' };
        return a[0] === '--version' ? { status: 0, stdout: `0.4.4 261204_0600 ${'a'.repeat(40)}\n`, stderr: '' } : stateOk(a);
      };

      // 1. Post-publish on gcp1 (pagesHost=local): docs rc=0, notes not yet landed on origin/main, live 404 → deferred (ok=true)
      const docsReceiptPath = join(tmp, 'docs-result.json');
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      }));
      const deferredLines: string[] = [];
      const deferred = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: (l) => deferredLines.push(l) }, runWithCode('404'));
      expect(deferred.ok).toBe(true);
      expect(deferred.notesPage).toBe('deferred');
      expect(deferredLines.join('\n')).toContain('보류(docs rc=0 (local)');
      expect(deferredLines.join('\n')).toContain('release/public/docs/releases/0.4.4.md');

      // Verify rail actor isolation: only self-update gets ELANOUS_ACTOR, never base first-run calls, and liveRailDoor accepts it non-interactively
      expect(selfUpdateEnv?.ELANOUS_ACTOR).toBe(DEFAULT_VERIFY_RAIL_ACTOR);
      expect(selfUpdateEnv?.ELANOUS_WHY).toBe('release verify 0.4.4');
      expect(selfUpdateEnv?.ELANOUS_STATE_DIR).toBeUndefined();
      expect(otherEnv?.ELANOUS_ACTOR).toBeUndefined();

      const railStateRoot = join(tmp, 'rail-state');
      const incidents: string[] = [];
      const bareRefused = await liveRailDoor(
        { kind: 'self-update', door: 'self-update' },
        async () => ({ value: 'ran', rc: 0 }),
        { stateRoot: railStateRoot, host: 'gcp1', terminal: { tty: false, user: null }, env: otherEnv ?? {}, incident: (i) => incidents.push(i.key) },
      );
      expect(bareRefused.refused).toBe(true);
      expect(incidents.length).toBe(1);

      const accepted = await liveRailDoor(
        { kind: 'self-update', door: 'self-update' },
        async () => ({ value: 'ran', rc: 0 }),
        { stateRoot: railStateRoot, host: 'gcp1', terminal: { tty: false, user: null }, env: selfUpdateEnv ?? {}, incident: (i) => incidents.push(i.key) },
      );
      expect(accepted.refused).toBe(false);
      expect(incidents.length).toBe(1);

      // Caller rail actor (e.g. ELANOUS_TRACK=REL) propagates cleanly into verifySelfUpdateEnv
      const inherited = verifySelfUpdateEnv({ HOME: '/tmp/h' }, '0.4.4', { ELANOUS_TRACK: 'REL' });
      expect(inherited.ELANOUS_ACTOR).toBe('REL');

      // 2. Live 200 always wins as 'ok' regardless of docs receipt
      const liveOk = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('200'));
      expect(liveOk.ok).toBe(true);
      expect(liveOk.notesPage).toBe('ok');

      // 3. Fail-closed: docs rc!=0 + 404 → missing (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 1, notesSourcePresent: false, pagesRegistered: false,
      }));
      const docsFailed = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(docsFailed.ok).toBe(false);
      expect(docsFailed.notesPage).toBe('missing');

      // 4. Fail-closed: source + pages.json WERE on main, docs rc=0, yet live 404 → broken deploy (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.4', pagesHost: 'local', rc: 0, notesSourcePresent: true, pagesRegistered: true,
      }));
      const brokenDeploy = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(brokenDeploy.ok).toBe(false);
      expect(brokenDeploy.notesPage).toBe('missing');

      // 5. Fail-closed: version mismatch or corrupt receipt + 404 → missing (ok=false)
      writeFileSync(docsReceiptPath, JSON.stringify({
        version: '0.4.3', pagesHost: 'minim5', rc: 0, notesSourcePresent: false, pagesRegistered: false,
      }));
      const staleReceipt = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(staleReceipt.ok).toBe(false);
      expect(staleReceipt.notesPage).toBe('missing');

      writeFileSync(docsReceiptPath, '{bad json');
      expect(readVerifyDocsResult(docsReceiptPath)).toBeNull();
      const corruptReceipt = await verifyRelease({ version: '0.4.4', docsResultPath: docsReceiptPath, log: () => {} }, runWithCode('404'));
      expect(corruptReceipt.ok).toBe(false);
      expect(corruptReceipt.notesPage).toBe('missing');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      if (saved.a === undefined) delete process.env.ELANOUS_ACTOR; else process.env.ELANOUS_ACTOR = saved.a;
      if (saved.t === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = saved.t;
      if (saved.s === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = saved.s;
    }
  });

});
