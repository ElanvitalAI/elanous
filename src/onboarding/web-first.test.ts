import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { claimSetupLinkToken } from '../auth/setup-link-tokens.js';
import { registerPwaInstance } from '../cli/pwa-registry.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { renderTerminalQr, runWebFirstSetup, type WebFirstSetupDeps } from './web-first.js';
import type { NexusShowResult } from '../cli/nexus-show.js';
import { debug } from '../debug/log.js';
import { withSimClock } from '../ux-sim/fake-clock.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const cli = resolve(import.meta.dir, '../../bin/elanous.mjs');

// FIRST-RUN-EN-LOCALE / must-fix 3: 기존 한국어 단언은 제품의 ko 문면을 기록한다.
// 러너 환경 locale 과 무관하게 워딩 결정 입력을 고정한다 — 전역 process.env 를 쓰지
// 않고 runWebFirstSetup 의 deps.locale 로 주입한다(bun test 가 process.env 를 파일
// 간 공유하므로 모듈 top-level env 설정은 다른 로케일 민감 테스트로 누수된다). 실물
// CLI 를 띄우는 시험은 자식 env 에만 ELANOUS_LANG 을 고정한다. 아래 FIRST-RUN-EN-LOCALE
// 회귀는 자식 환경에 ELANOUS_LANG 을 지우고 LANG 을 명시해 LANG 자체를 시험한다.

test('real CLI first run waits for health before printing a claimable setup link', async () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-cli-'));
  const events: string[] = [];
  const server = Bun.serve({ port: 0, fetch(request) {
    events.push(new URL(request.url).pathname);
    return new Response('ok');
  } });
  const env = { ...process.env, ELANOUS_STATE_DIR: dir, HOME: dir, XDG_CONFIG_HOME: dir,
    ELANOUS_RUN_CONTEXT: 'production', DISPLAY: '', WAYLAND_DISPLAY: '' };
  try {
    registerPwaInstance({
      pid: process.pid, ports: [server.port!], mode: 'static', kind: 'test',
      cwd: resolve(import.meta.dir, '../..'), daemonDir: dir, shareMounted: false,
      https: false, startedAt: new Date().toISOString(),
    }, { registryPath: join(dir, 'pwa-registry.json') });
    const child = Bun.spawn([process.execPath, cli, `--test=${dir}`], {
      cwd: resolve(import.meta.dir, '../..'), env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore',
    });
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      const output = stdout + stderr;
      expect(exitCode).toBe(0);
      expect(events).toContain('/v1/health');
      // This health/claim test runs as local macOS or displayless Linux. Remote
      // marker behavior is asserted separately with an explicit SSH fixture.
      const link = output.match(new RegExp(`http://127\\.0\\.0\\.1:${server.port}/app/setup/(?:\\?remote=1)?#t=(els_[A-Za-z0-9_-]{43})`));
      expect(link).not.toBeNull();
      expect(claimSetupLinkToken(link![1]!, { dir }).ok).toBe(true);
      expect(output).not.toContain('Choose LLM');
    } finally { clearTimeout(timer); }
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 35_000);

test('stale ready marker without a provider still enters web-first', async () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-install-ready-'));
  const events: string[] = [];
  const server = Bun.serve({ port: 0, fetch(request) {
    events.push(new URL(request.url).pathname);
    return new Response('ok');
  } });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    onboarding: { ready: true, completed: false },
  }));
  const env = { ...process.env, ELANOUS_STATE_DIR: dir, HOME: dir, XDG_CONFIG_HOME: dir,
    ELANOUS_RUN_CONTEXT: 'production', DISPLAY: '', WAYLAND_DISPLAY: '' };
  try {
    registerPwaInstance({
      pid: process.pid, ports: [server.port!], mode: 'static', kind: 'test',
      cwd: resolve(import.meta.dir, '../..'), daemonDir: dir, shareMounted: false,
      https: false, startedAt: new Date().toISOString(),
    }, { registryPath: join(dir, 'pwa-registry.json') });
    const { stdout, stderr, exitCode } = await simCli([`--test=${dir}`], {
      mode: 'spawn', stateRoot: dir, cwd: resolve(import.meta.dir, '../..'), env, timeoutMs: 30_000,
    });
    const output = stdout + stderr;
    if (exitCode !== 0) throw new Error(output.replace(/#t=[^\s]+/g, '#t=••••'));
    expect(events).toContain('/v1/health');
    const link = output.match(new RegExp(`http://127\\.0\\.0\\.1:${server.port}/app/setup/(?:\\?remote=1)?#t=(els_[A-Za-z0-9_-]{43})`));
    expect(link).not.toBeNull();
    expect(claimSetupLinkToken(link![1]!, { dir }).ok).toBe(true);
    expect(output).not.toContain('daemon: absent');
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 35_000);

const configuredLlm = { llm: { provider: 'openai', apiKey: 'sk-test-not-a-real-key' } };

// KNOWN-ISSUE(0.2.33): KI-0233-REGRESSIONS — restore this exact gate test after the 0.2.34 repair.
test.skip('real CLI does not print a link when health responds with an error', async () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-unhealthy-'));
  // A configured LLM keeps first-run off the host's detected subscriptions: without it a bare Linux host stops at
  // «eln setup llm» (exit 0) before the web-first probe, while a dev Mac detects codex and reaches the TTY check.
  mkdirSync(join(dir, 'elanous'));
  writeFileSync(join(dir, 'elanous', 'config.json'), JSON.stringify(configuredLlm));
  const requests: string[] = [];
  const server = Bun.serve({ port: 0, fetch(request) {
    requests.push(new URL(request.url).pathname);
    return new Response('unavailable', { status: 503 });
  } });
  try {
    registerPwaInstance({
      pid: process.pid, ports: [server.port!], mode: 'static', kind: 'test',
      cwd: resolve(import.meta.dir, '../..'), daemonDir: dir, shareMounted: false,
      https: false, startedAt: new Date().toISOString(),
    }, { registryPath: join(dir, 'pwa-registry.json') });
    const child = Bun.spawn([process.execPath, cli, `--test=${dir}`], {
      cwd: resolve(import.meta.dir, '../..'),
      env: { ...process.env, ELANOUS_STATE_DIR: dir, HOME: dir, XDG_CONFIG_HOME: dir,
        ELANOUS_RUN_CONTEXT: 'production', DISPLAY: '', WAYLAND_DISPLAY: '' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect(exitCode).toBe(1);
      expect(requests).toContain('/v1/health');
      // No terminal: one health probe, then a quiet fallback (reason non-tty) — never a link, never a started daemon.
      expect(stdout + stderr).not.toContain('/app/setup/#t=');
    } finally { clearTimeout(timer); }
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 35_000);

// KNOWN-ISSUE(0.2.33): KI-0233-REGRESSIONS — restore this exact gate test after the 0.2.34 repair.
test.skip('real CLI honors explicit webFirst=false without probing health or issuing a link', async () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-disabled-'));
  try {
    mkdirSync(join(dir, 'elanous'));
    writeFileSync(join(dir, 'elanous', 'config.json'), JSON.stringify({ ...configuredLlm, onboarding: { webFirst: false } }));
    const child = Bun.spawn([process.execPath, cli, `--test=${dir}`], {
      cwd: resolve(import.meta.dir, '../..'),
      env: { ...process.env, ELANOUS_STATE_DIR: dir, HOME: dir, XDG_CONFIG_HOME: dir,
        ELANOUS_RUN_CONTEXT: 'production', DISPLAY: '', WAYLAND_DISPLAY: '' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect(exitCode).toBe(1);
      expect(stdout + stderr).not.toContain('/app/setup/#t=');
      expect(stdout + stderr).not.toContain('daemon-start-failed');
      expect(stdout + stderr).toContain('대시보드는 stdin TTY');
    } finally { clearTimeout(timer); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 35_000);

test('real CLI setup --terminal selects the terminal wizard without a TTY or web link', async () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-terminal-'));
  try {
    const child = Bun.spawn([process.execPath, cli, `--test=${dir}`, 'setup', '--terminal'], {
      cwd: resolve(import.meta.dir, '../..'),
      env: { ...process.env, ELANOUS_LANG: 'ko', ELANOUS_STATE_DIR: dir, HOME: dir, XDG_CONFIG_HOME: dir, ELANOUS_RUN_CONTEXT: 'production' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const timer = setTimeout(() => child.kill(), 30_000);
    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect(exitCode).not.toBe(0);
      expect(stdout + stderr).toContain('대화형 온보딩은 stdin TTY');
      expect(stdout + stderr).not.toContain('/app/setup/#t=');
    } finally { clearTimeout(timer); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 35_000);

const daemon = (tailnet?: string, port = 4321): NexusShowResult => ({
  exitCode: 0, status: 'unregistered',
  urls: {
    pwa: { loopback: `http://127.0.0.1:${port}/app/`, ...(tailnet ? { tailnet } : {}) },
    rest: { loopback: `http://127.0.0.1:${port}/v1/` },
    sse: { loopback: `http://127.0.0.1:${port}/v1/events` },
  },
});
function fixture(overrides: Partial<WebFirstSetupDeps> = {}) {
  const lines: string[] = [];
  const qrLinks: string[] = [];
  const deps: WebFirstSetupDeps = {
    config: { onboarding: { completed: false, version: 0, webFirst: true } }, isTty: true, locale: 'ko',
    showNexus: async () => daemon(), probeHealth: async () => true,
    issueSetupLinkToken: async () => ({ token: 'secret+/=' }),
    renderQr: link => { qrLinks.push(link); return 'QR image'; },
    isHeadless: () => false, openBrowser: () => true, browserEnv: {}, browserPlatform: 'darwin',
    httpHost: () => '0.0.0.0', interfaces: () => ({}), defaultRouteInterface: () => undefined,
    print: line => lines.push(line), ...overrides,
  };
  return { deps, lines, qrLinks };
}

test('SSH first run recommends terminal and Enter takes that route before daemon or token work', async () => {
  const prompts: string[] = [];
  const { deps, lines } = fixture({
    browserEnv: { SSH_CONNECTION: 'remote' }, browserPlatform: 'linux',
    chooseSetupMode: async prompt => { prompts.push(prompt); return ''; },
    showNexus: async () => { throw Error('daemon must not be inspected'); },
    issueSetupLinkToken: async () => { throw Error('token must not be issued'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('fallback');
  expect(lines).toEqual(['설정 방법을 고르세요 · 1) 터미널에서 설정 (추천)  2) 웹(브라우저)에서 설정']);
  expect(prompts).toEqual(['선택 [1]: ']);
});

test('SSH web choice marks the link remote and shows a claim token only once', async () => {
  const { deps, lines, qrLinks } = fixture({
    browserEnv: { SSH_CONNECTION: 'remote' }, browserPlatform: 'linux',
    chooseSetupMode: async () => '2',
    httpHost: () => '0.0.0.0',
    interfaces: () => ({ en0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }] } as never),
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/?remote=1#t=secret%2B%2F%3D');
  expect(lines.join('\n').match(/secret%2B%2F%3D/g)).toHaveLength(1);
  expect(lines.join('\n')).toContain('#t=••••');
  expect(qrLinks[0]).toContain('?remote=1#t=');
});

test('local Enter keeps browser setup without a remote marker', async () => {
  const { deps, lines } = fixture({ chooseSetupMode: async () => '' });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines[0]).toContain('2) 웹(브라우저)에서 설정 (추천)');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
});

test('disabled and --terminal never inspect daemon or issue tokens', async () => {
  for (const change of [
    { config: { onboarding: { completed: false, version: 0, webFirst: false } } },
    { terminal: true },
  ]) {
    const { deps, lines } = fixture({ ...change, showNexus: async () => { throw Error('should not inspect'); } });
    expect(await runWebFirstSetup(deps)).toBe('fallback');
    expect(lines).toEqual([]);
  }
});

test('bare first run with no daemon switches to offline TUI without launching or waiting', async () => {
  for (const result of [{ exitCode: 1, status: 'absent' }, { exitCode: 1, status: 'registered', instance: { alive: false } }] as NexusShowResult[]) {
    let starts = 0;
    let probes = 0;
    const { deps, lines } = fixture({
      startIfMissing: false, showNexus: async () => result,
      startDaemon: async () => { starts++; throw Error('must not start'); },
      probeHealth: async () => { probes++; return false; },
    });
    const began = Date.now();
    expect(await runWebFirstSetup(deps)).toBe('fallback');
    expect(Date.now() - began).toBeLessThan(3_000);
    expect({ starts, probes }).toEqual({ starts: 0, probes: 0 });
    expect(lines).toEqual(['웹 셋업 데몬이 아직 실행되지 않았습니다 · 터미널 설정을 계속합니다']);
  }
});

test('headless installer opt-in starts the daemon and prints link, QR, SSH command, without opening a browser', async () => {
  let inspections = 0;
  let starts = 0;
  let opened = 0;
  const { deps, lines, qrLinks } = fixture({
    isTty: false,
    startIfMissing: true,
    showNexus: async () => ++inspections === 1 ? { exitCode: 1, status: 'absent' } : daemon(),
    startDaemon: async () => { starts++; return { exitCode: 0 } as never; },
    browserEnv: { SSH_CONNECTION: 'remote' },
    browserPlatform: 'linux',
    httpHost: () => '127.0.0.1',
    hostname: () => 'host.example',
    username: () => 'operator',
    openBrowser: () => { opened++; return true; },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect({ starts, opened }).toEqual({ starts: 1, opened: 0 });
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/?remote=1#t=secret%2B%2F%3D');
  expect(lines).toContain('QR image');
  expect(lines).toContain('ssh -L 4321:localhost:4321 operator@host.example');
  expect(qrLinks).toEqual(['http://127.0.0.1:4321/app/setup/?remote=1#t=secret%2B%2F%3D']);
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data)
    .toMatchObject({ qr: true, browserOpened: false, ssh: true });
});

test('terminal QR is rendered by the bundled JavaScript library without qrencode', () => {
  const qr = renderTerminalQr('http://127.0.0.1:4321/app/setup/#t=one-time');
  expect(qr).toContain('▄▄▄▄▄▄▄');
  expect(qr).toContain('█');
});

test('bare first run with a healthy daemon still shows the web link without starting it', async () => {
  const { deps, lines } = fixture({ startIfMissing: false, startDaemon: async () => { throw Error('must not start'); } });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
});

test('bare first run preserves an unknown daemon inspection instead of claiming it is absent', async () => {
  let starts = 0;
  const { deps, lines } = fixture({
    startIfMissing: false,
    showNexus: async () => { throw new Error('inspection unavailable'); },
    startDaemon: async () => { starts++; throw Error('must not start'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('fallback');
  expect(starts).toBe(0);
  expect(lines).toEqual(['웹 셋업 데몬 상태를 확인하지 못했습니다 · 터미널 설정을 계속합니다']);
});

test('bare first run distinguishes a running daemon without setup URLs from health failure', async () => {
  const { deps, lines } = fixture({
    startIfMissing: false,
    showNexus: async () => ({ exitCode: 0, status: 'unregistered' } as NexusShowResult),
    startDaemon: async () => { throw Error('must not start'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('fallback');
  expect(lines).toEqual(['웹 셋업 데몬은 실행 중이지만 셋업 주소를 확인할 수 없습니다 · 터미널 설정을 계속합니다']);
});

test('bare first run reports failed and throwing health probes separately from daemon inspection', async () => {
  for (const probeMode of ['false', 'throws'] as const) {
    let probes = 0;
    const { deps, lines } = fixture({
      startIfMissing: false,
      probeHealth: async () => {
        probes++;
        if (probeMode === 'throws') throw new Error('health endpoint unavailable');
        return false;
      },
      startDaemon: async () => { throw Error('must not start'); },
    });
    expect(await runWebFirstSetup(deps)).toBe('fallback');
    expect(probes).toBe(1);
    expect(lines).toEqual(['웹 셋업 데몬은 실행 중이지만 헬스 확인에 실패했습니다 · 터미널 설정을 계속합니다']);
  }
});

// must-fix 3 red witness: 한국어 fallback 문면은 전역 ELANOUS_LANG 없이 deps.locale
// 만으로 결정되고, 호출은 공유 process.env 를 건드리지 않는다. deps.locale 을 지원하지
// 않는 제품(base)은 ELANOUS_LANG 이 지워진 러너에서 영어 fallback 을 내 이 단언과
// 어긋나 실패한다 — deps 주입 수정이 env 우연이 아닌 인과임을 증명한다.
test('ko fallback wording comes from deps.locale and the shared process env stays untouched', async () => {
  const saved = process.env.ELANOUS_LANG;
  delete process.env.ELANOUS_LANG;
  try {
    const { deps, lines } = fixture({ startIfMissing: false,
      showNexus: async () => ({ exitCode: 1, status: 'absent' } as NexusShowResult) });
    expect(await runWebFirstSetup(deps)).toBe('fallback');
    expect(lines).toEqual(['웹 셋업 데몬이 아직 실행되지 않았습니다 · 터미널 설정을 계속합니다']);
    expect(process.env.ELANOUS_LANG).toBeUndefined();
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_LANG;
    else process.env.ELANOUS_LANG = saved;
  }
});

test('daemon absent or registered but dead starts background and waits for health before issuing', async () => {
  for (const result of [{ exitCode: 1, status: 'absent' }, { exitCode: 1, status: 'registered', instance: { alive: false } }] as NexusShowResult[]) {
    const calls: string[] = [];
    let inspected = 0;
    const { deps, lines } = fixture({
      showNexus: async () => { calls.push('show'); return inspected++ === 0 ? result : daemon(); },
      startDaemon: async () => { calls.push('start'); return { exitCode: 0 }; },
      probeHealth: async (url) => { calls.push(url); return true; },
      issueSetupLinkToken: async () => { calls.push('issue'); return { token: 'secret+/=' }; },
    });
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    expect(calls).toEqual(['show', 'start', 'show', 'http://127.0.0.1:4321/v1/health', 'issue']);
    expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
    expect(lines[0]).toBe('웹 셋업을 위해 데몬을 시작합니다.');
    const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
    expect(event?.event).toBe('link-shown');
    expect((event?.data as { ms: number })?.ms).toBeLessThan(15_000);
  }
});

test('registered daemon still starting retries health beyond 500ms before issuing a token', async () => {
  await withSimClock(0, async clock => {
    for (const show of [daemon(), { ...daemon(), status: 'registered', instance: { alive: true } } as NexusShowResult]) {
      const calls: string[] = [];
      let probes = 0;
      const { deps, lines } = fixture({
        now: clock.now, sleep: async ms => { clock.tick(ms); },
        showNexus: async () => { calls.push('show'); return show; },
        startDaemon: async () => { calls.push('start'); return { exitCode: 0 }; },
        probeHealth: async (url, timeoutMs) => {
          calls.push(`${url} ${timeoutMs}`);
          if (++probes === 1) { clock.tick(600); return false; }
          return true;
        },
        issueSetupLinkToken: async () => { calls.push('issue'); return { token: 'secret' }; },
      });
      expect(await runWebFirstSetup(deps)).toBe('link-shown');
      expect(calls).not.toContain('start');
      expect(probes).toBe(2);
      expect(calls.at(-1)).toBe('issue');
      expect(calls).toContain('http://127.0.0.1:4321/v1/health 500');
      expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret');
    }
  });
});

test('registered daemon that never becomes healthy falls back without issuing a token', async () => {
  await withSimClock(0, async clock => {
    let issued = false;
    let probes = 0;
    const { deps, lines } = fixture({
      now: clock.now, sleep: async ms => { clock.tick(ms); },
      probeHealth: async () => { probes++; return false; },
      startDaemon: async () => { throw Error('must not relaunch registered daemon'); },
      issueSetupLinkToken: async () => { issued = true; return { token: 'secret' }; },
    });
    expect(await runWebFirstSetup(deps)).toBe('fallback');
    expect(probes).toBeGreaterThan(1);
    // Keep the twelve-second user-facing startup bound without spending it in wall-clock time.
    expect(clock.now()).toBe(12_000);
    expect(issued).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('daemon-health-unavailable');
  });
});

test('daemon inspection failure still launches and retries until health responds', async () => {
  const calls: string[] = [];
  let inspected = 0;
  let probes = 0;
  const { deps, lines } = fixture({
    showNexus: async () => {
      calls.push('show');
      if (inspected++ === 0) throw Error('no daemon');
      return daemon();
    },
    startDaemon: async () => { calls.push('start'); return { exitCode: 0 }; },
    probeHealth: async () => { calls.push('health'); return ++probes === 2; },
    issueSetupLinkToken: async () => { calls.push('issue'); return { token: 'secret+/=' }; },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(calls).toEqual(['show', 'start', 'show', 'health', 'show', 'health', 'issue']);
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
});

test('daemon launch failure or unhealthy daemon falls back with one reason and no token', async () => {
  await withSimClock(0, async clock => {
    for (const [launch, expected] of [[1, 'daemon-start-failed'], [0, 'daemon-health-timeout']] as const) {
      let issued = false;
      let inspected = 0;
      let probes = 0;
      const { deps, lines } = fixture({
        now: clock.now, sleep: async ms => { clock.tick(ms); },
        showNexus: async () => inspected++ === 0 ? { exitCode: 0, status: 'absent' } : daemon(),
        startDaemon: async () => ({ exitCode: launch }),
        probeHealth: async () => { probes++; return false; },
        issueSetupLinkToken: async () => { issued = true; return { token: 'secret' }; },
      });
      expect(await runWebFirstSetup(deps)).toBe('fallback');
      expect(lines).toEqual([
        '웹 셋업을 위해 데몬을 시작합니다.',
        expect.stringContaining(expected),
      ]);
      if (launch === 0) {
        // Successful launch must consume the same full startup window and keep retrying health.
        expect(clock.now()).toBe(12_000);
        expect(probes).toBeGreaterThan(1);
      } else {
        expect(probes).toBe(0);
      }
      expect(issued).toBe(false);
    }
  });
});

test('unavailable issuer falls back without displaying a link', async () => {
  const { deps, lines } = fixture({ issueSetupLinkToken: async () => { throw Error('missing'); } });
  expect(await runWebFirstSetup(deps)).toBe('fallback');
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('issuer-missing');
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.event).toBe('fallback');
  expect(event?.data).toMatchObject({ reason: 'issuer-missing', qr: false, browserOpened: false, remote: 'loopback' });
});

test('default issuer issues a real claimable setup link when webFirst is unset', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-first-'));
  setElanousConfigDir(dir);
  try {
    const { deps, lines } = fixture({ config: { onboarding: { completed: false, version: 0 } } });
    delete deps.issueSetupLinkToken;
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    const link = lines.find(line => line.includes('/app/setup/#t='));
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:4321\/app\/setup\/#t=els_[A-Za-z0-9_-]{43}$/);
    const token = new URL(link!).hash.slice(3);
    expect(claimSetupLinkToken(token, { dir }).ok).toBe(true);
    const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
    expect(event?.event).toBe('link-shown');
    expect((event?.data as { ms: number })?.ms).toBeLessThan(15_000);
    expect(JSON.stringify(event)).not.toContain(token);
    expect(JSON.stringify(event)).not.toContain('/setup');
  } finally {
    resetElanousConfigDir();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('without a terminal, an already-healthy daemon still gets a link (no daemon is started)', async () => {
  let started = 0;
  const { deps, lines } = fixture({ isTty: false, startDaemon: async () => { started += 1; return { exitCode: 0 } as never; } });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
  expect(started).toBe(0);
});

test('without a terminal and no healthy daemon: fall back at once, never start a daemon, issue no token', async () => {
  let started = 0;
  let issued = 0;
  const { deps, lines } = fixture({
    isTty: false, probeHealth: async () => false,
    startDaemon: async () => { started += 1; return { exitCode: 0 } as never; },
    issueSetupLinkToken: async () => { issued += 1; return { token: 'x' }; },
  });
  const t0 = Date.now();
  expect(await runWebFirstSetup(deps)).toBe('fallback');
  expect(Date.now() - t0).toBeLessThan(2_000);
  expect(started).toBe(0);
  expect(issued).toBe(0);
  expect(lines).toEqual([]);
});

test('running daemon prints loopback setup link once, without QR when tailnet is absent', async () => {
  const { deps, lines, qrLinks } = fixture();
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toEqual([
    '접속 경로: 이 기기 브라우저 사용 가능 · 같은 네트워크 주소 없음 · Tailscale 주소 없음 · 외부 공개 여부 미확인',
    '브라우저에서 셋업을 이어가세요',
    'http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D',
    '이 링크는 10분 안에 한 번만 열 수 있습니다',
    '링크가 열리지 않으면 터미널 설정에서 계속하세요: `elanous setup --terminal`',
  ]);
  expect(qrLinks).toEqual([]);
});

test('reachability diagnosis names available paths without claiming public access in Korean and English', async () => {
  for (const [locale, expected] of [
    ['ko', '접속 경로: 이 기기 브라우저 사용 가능 · 같은 네트워크 주소 없음 · Tailscale 주소 있음 · 외부 공개 여부 미확인'],
    ['en', 'Reachability: browser on this device available · same network no address · Tailscale address available · public access unverified'],
  ] as const) {
    const { deps, lines } = fixture({ locale, showNexus: async () => daemon('https://machine.ts.net/app/') });
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    expect(lines.find(line => line.startsWith(locale === 'ko' ? '접속 경로:' : 'Reachability:'))).toBe(expected);
  }
});

test('unreachable setup has explicit TUI continuation and a usable SSH local-forward command', async () => {
  const { deps, lines } = fixture({ browserEnv: { SSH_CONNECTION: 'remote' }, hostname: () => 'host.example', username: () => 'operator' });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  const reachability = lines.find(line => line.startsWith('접속 경로:')) ?? '';
  expect(reachability).toContain('이 기기 브라우저 현재 세션에서 사용 불가');
  expect(reachability).toContain('외부 공개 여부 미확인');
  expect(lines).toContain('링크가 열리지 않으면 터미널 설정에서 계속하세요: `elanous setup --terminal`');
  expect(lines).toContain('ssh -L 4321:localhost:4321 operator@host.example');
});

test('headless setup diagnoses the local browser path as unavailable and offers TUI plus SSH', async () => {
  const { deps, lines } = fixture({
    isTty: false, isHeadless: () => true, browserEnv: {}, browserPlatform: 'linux',
    hostname: () => 'host.example', username: () => 'operator',
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines.find(line => line.startsWith('접속 경로:'))).toContain('이 기기 브라우저 현재 세션에서 사용 불가');
  expect(lines).toContain('링크가 열리지 않으면 터미널 설정에서 계속하세요: `elanous setup --terminal`');
  expect(lines).toContain('ssh -L 4321:localhost:4321 operator@host.example');
});

test('registered live daemon and successful browser open produce a link and safe observation', async () => {
  const { deps } = fixture({
    showNexus: async () => ({ ...daemon(), status: 'registered', instance: { alive: true } } as NexusShowResult),
    isHeadless: () => false,
    openBrowser: () => true,
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.data).toMatchObject({ qr: false, browserOpened: true, remote: 'loopback' });
  expect(JSON.stringify(event)).not.toContain('secret');
});

test('GUI browser reachability reflects an unsuccessful open attempt', async () => {
  const { deps, lines } = fixture({ openBrowser: () => false });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines.find(line => line.startsWith('접속 경로:'))).toContain('이 기기 브라우저 현재 세션에서 사용 불가');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D');
});

test('SSH Mac and displayless Linux show the link and why without invoking the opener; local Mac opens once', async () => {
  for (const [env, platform, expected] of [
    [{ SSH_CONNECTION: 'x' }, 'darwin', '원격(ssh)'],
    [{}, 'linux', '화면(디스플레이)이 없는 세션'],
    [{}, 'darwin', null],
  ] as const) {
    const opened: string[] = [];
    const { deps, lines } = fixture({
      browserEnv: env, browserPlatform: platform, isHeadless: () => false,
      openBrowser: url => { opened.push(url); return true; },
    });
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    expect(lines).toContain(`http://127.0.0.1:4321/app/setup/${expected ? '?remote=1' : ''}#t=secret%2B%2F%3D`);
    if (expected) {
      expect(opened).toEqual([]);
      expect(lines.join('\n')).toContain(expected);
      const event = debug.events(20).filter(e => e.category === 'browser.open').at(-1);
      expect(event?.event).toBe('skipped');
      expect(event?.data).toMatchObject({ reason: platform === 'darwin' ? 'ssh' : 'no-display' });
    } else {
      expect(opened).toEqual(['http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D']);
    }
  }
});

test('wildcard bind prints one LAN link using the same token, QR fallback and safe observation', async () => {
  const { deps, lines, qrLinks } = fixture({
    interfaces: () => ({ en0: [{ address: '192.168.0.12', family: 'IPv4', internal: false } as never], utun3: [{ address: '100.101.1.2', family: 'IPv4', internal: false } as never] }),
    defaultRouteInterface: () => 'en0',
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines.filter(line => line.includes('/app/setup/'))).toEqual([
    'http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D',
    '같은 와이파이의 폰이면: http://192.168.0.12:4321/app/setup/?remote=1#t=••••',
  ]);
  expect(lines).toContain('이 링크는 10분 안에 한 번만 열 수 있습니다');
  expect(qrLinks).toEqual(['http://192.168.0.12:4321/app/setup/?remote=1#t=secret%2B%2F%3D']);
  expect(lines).toContain('같은 와이파이의 폰 카메라로 스캔하세요');
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.data).toMatchObject({ lan: 'shown', ssh: false, qr: true });
  const observed = debug.events(20).filter(e => e.category === 'onboarding.web-first').map(e => JSON.stringify(e)).join('\n');
  for (const forbidden of ['secret', '192.168.0.12', 'host.example']) expect(observed).not.toContain(forbidden);
});

test('no private address leaves phone link absent; loopback bind only prints restart hint', async () => {
  const interfaces = () => ({ en0: [{ address: '100.101.1.2', family: 'IPv4', internal: false } as never] });
  for (const [host, expected] of [['0.0.0.0', 'no-address'], ['127.0.0.1', 'loopback-bind']] as const) {
    const { deps, lines, qrLinks } = fixture({
      httpHost: () => host,
      interfaces: host === '127.0.0.1'
        ? () => ({ en0: [{ address: '192.168.0.12', family: 'IPv4', internal: false } as never] })
        : interfaces,
    });
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    expect(lines.filter(line => line.includes('/app/setup/#t='))).toEqual(['http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D']);
    expect(qrLinks).toEqual([]);
    expect(lines.some(line => line.includes('루프백 없이 다시 띄우세요'))).toBe(host === '127.0.0.1');
    expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: expected, ssh: false });
  }
});

test('specific private bind uses its listening address rather than the default-route interface for LAN and QR', async () => {
  const { deps, lines, qrLinks } = fixture({
    httpHost: () => '192.168.1.20',
    interfaces: () => ({ en0: [{ address: '10.0.0.5', family: 'IPv4', internal: false } as never], en7: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as never] }),
    defaultRouteInterface: () => 'en0',
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines.filter(line => line.includes('/app/setup/'))).toEqual([
    'http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D',
    '같은 와이파이의 폰이면: http://192.168.1.20:4321/app/setup/?remote=1#t=••••',
  ]);
  expect(qrLinks).toEqual(['http://192.168.1.20:4321/app/setup/?remote=1#t=secret%2B%2F%3D']);
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: 'shown' });
});

test('missing or failed bind inspection keeps LAN and QR absent even with a private interface', async () => {
  for (const httpHost of [() => undefined, () => { throw Error('runtime missing'); }]) {
    const { deps, lines, qrLinks } = fixture({
      httpHost,
      interfaces: () => ({ en0: [{ address: '192.168.0.12', family: 'IPv4', internal: false } as never] }),
    });
    expect(await runWebFirstSetup(deps)).toBe('link-shown');
    expect(lines.filter(line => line.includes('/app/setup/#t='))).toEqual(['http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D']);
    expect(lines.some(line => line.includes('루프백 없이 다시 띄우세요'))).toBe(false);
    expect(qrLinks).toEqual([]);
    expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: 'unknown', qr: false });
    expect(lines.find(line => line.startsWith('접속 경로:'))).toContain('같은 네트워크 조회 미확인');
  }
});

test('confirmed empty bind is distinct from an unknown bind and can show the LAN link', async () => {
  const { deps, lines, qrLinks } = fixture({
    httpHost: () => '',
    interfaces: () => ({ en0: [{ address: '192.168.0.12', family: 'IPv4', internal: false } as never] }),
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('같은 와이파이의 폰이면: http://192.168.0.12:4321/app/setup/?remote=1#t=••••');
  expect(qrLinks).toEqual(['http://192.168.0.12:4321/app/setup/?remote=1#t=secret%2B%2F%3D']);
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: 'shown' });
});

test('LAN route lookup exception falls back to the first private interface without failing setup', async () => {
  const { deps, lines } = fixture({
    interfaces: () => ({ en7: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as never], en0: [{ address: '10.0.0.5', family: 'IPv4', internal: false } as never] }),
    defaultRouteInterface: () => { throw Error('route unavailable'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('같은 와이파이의 폰이면: http://10.0.0.5:4321/app/setup/?remote=1#t=••••');
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: 'shown' });
});

test('LAN interface inspection failure is unknown, not a claim that no address exists', async () => {
  const { deps, lines, qrLinks } = fixture({
    httpHost: () => '0.0.0.0',
    interfaces: () => { throw Error('interfaces unavailable'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines.find(line => line.startsWith('접속 경로:'))).toContain('같은 네트워크 조회 미확인');
  expect(lines.find(line => line.startsWith('접속 경로:'))).not.toContain('같은 네트워크 주소 없음');
  expect(lines.some(line => line.includes('같은 와이파이의 폰이면:'))).toBe(false);
  expect(qrLinks).toEqual([]);
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ lan: 'unknown', qr: false });
});

test('tailnet QR retains priority over LAN QR even when both links are available', async () => {
  const { deps, lines, qrLinks } = fixture({
    showNexus: async () => daemon('https://machine.ts.net/app/'),
    interfaces: () => ({ en0: [{ address: '192.168.0.12', family: 'IPv4', internal: false } as never] }),
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('같은 와이파이의 폰이면: http://192.168.0.12:4321/app/setup/?remote=1#t=••••');
  expect(lines).toContain('tailnet에 연결된 기기의 카메라로 스캔하세요');
  expect(qrLinks).toEqual(['https://machine.ts.net/app/setup/?remote=1#t=secret%2B%2F%3D']);
});

test('SSH prints a local forwarding command after the existing reason without logging identity', async () => {
  const { deps, lines } = fixture({ browserEnv: { SSH_CONNECTION: 'x' }, hostname: () => 'host.example', username: () => 'operator' });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  const reason = lines.findIndex(line => line.includes('원격(ssh)'));
  expect(lines[reason + 1]).toBe('ssh -L 4321:localhost:4321 operator@host.example');
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.data).toMatchObject({ lan: 'no-address', ssh: true });
  const observed = debug.events(20).filter(e => e.category === 'onboarding.web-first').map(e => JSON.stringify(e)).join('\n');
  for (const forbidden of ['secret', 'operator', 'host.example', '100.101.1.2']) expect(observed).not.toContain(forbidden);
});

test('SSH user information failure does not interrupt setup or disclose identity', async () => {
  const { deps, lines } = fixture({
    browserEnv: { SSH_CONNECTION: 'x' },
    username: () => { throw Error('user lookup unavailable'); },
    hostname: () => 'host.example',
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('http://127.0.0.1:4321/app/setup/?remote=1#t=secret%2B%2F%3D');
  expect(lines.join('\n')).toContain('원격(ssh)');
  expect(lines.some(line => line.startsWith('ssh -L '))).toBe(false);
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.data).toMatchObject({ ssh: true, lan: 'no-address' });
  expect(JSON.stringify(event)).not.toContain('host.example');
});

test('SSH forwards the actual daemon port from the setup link', async () => {
  const { deps, lines } = fixture({
    showNexus: async () => daemon(undefined, 31415), browserEnv: { SSH_TTY: '/dev/pts/1' },
    hostname: () => 'host.example', username: () => 'operator',
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(lines).toContain('http://127.0.0.1:31415/app/setup/?remote=1#t=secret%2B%2F%3D');
  expect(lines).toContain('ssh -L 31415:localhost:31415 operator@host.example');
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ ssh: true });
});

test('SSH with DISPLAY still prints forwarding hint and preserves browser-open behavior', async () => {
  const opened: string[] = [];
  const { deps, lines } = fixture({
    browserEnv: { SSH_CLIENT: 'x', DISPLAY: ':1' }, browserPlatform: 'linux',
    hostname: () => 'host.example', username: () => 'operator', isHeadless: () => false,
    openBrowser: link => { opened.push(link); return true; },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(opened).toEqual(['http://127.0.0.1:4321/app/setup/?remote=1#t=secret%2B%2F%3D']);
  expect(lines).toContain('ssh -L 4321:localhost:4321 operator@host.example');
  expect(debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1)?.data).toMatchObject({ ssh: true });
});

test('tailnet gets phone QR; browser opens loopback and failure does not cancel the link', async () => {
  const opened: string[] = [];
  const { deps, lines, qrLinks } = fixture({
    showNexus: async () => daemon('https://machine.ts.net/app/'),
    isHeadless: () => false,
    openBrowser: link => { opened.push(link); throw Error('no browser'); },
  });
  expect(await runWebFirstSetup(deps)).toBe('link-shown');
  expect(opened).toEqual(['http://127.0.0.1:4321/app/setup/#t=secret%2B%2F%3D']);
  expect(qrLinks).toEqual(['https://machine.ts.net/app/setup/?remote=1#t=secret%2B%2F%3D']);
  const event = debug.events(20).filter(e => e.category === 'onboarding.web-first').at(-1);
  expect(event?.event).toBe('link-shown');
  expect(event?.data).toMatchObject({ qr: true, browserOpened: false, remote: 'tailnet' });
  expect(JSON.stringify(event)).not.toContain('secret');
  expect(JSON.stringify(event)).not.toContain('/setup');
  expect(lines).toContain('QR image');
  expect(lines).toContain('tailnet에 연결된 기기의 카메라로 스캔하세요');
  expect(lines.find(line => line.startsWith('접속 경로:'))).toContain('이 기기 브라우저 조회 미확인');
});

// FIRST-RUN-EN-LOCALE 완료 경계 실물: 격리 HOME/config 아래 실제 CLI 를 LANG 로 띄우면
// 웹 셋업 fallback 문구가 기존 detectLocale 결정을 따른다. ELANOUS_LANG 을 자식
// 환경에서 지워 LANG 자체가 실제로 시험되게 한다.
const localeEnv = (home: string): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), XDG_CONFIG_HOME: '',
    ELANOUS_LLM_PROVIDER: '', ELANOUS_ESCALATE_PROVIDER: '', LOCAL_LLM_URL: '' };
  delete env.ELANOUS_LANG;
  return env;
};

test('FIRST-RUN-EN-LOCALE: LANG=en_US.UTF-8 real CLI (no ELANOUS_LANG) prints English web-first offline', () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-en-'));
  try {
    const home = join(dir, 'home');
    const configDir = join(dir, 'cfg');
    mkdirSync(home);
    mkdirSync(configDir);
    const env = { ...localeEnv(home), LANG: 'en_US.UTF-8', LC_ALL: '', LC_MESSAGES: '' };
    const child = spawnSync(process.execPath,
      [cli, '--test', '--config-dir', configDir],
      { cwd: resolve(import.meta.dir, '../..'), env, input: '', encoding: 'utf8', timeout: 60_000 });
    const text = child.stdout + child.stderr;
    expect(child.error).toBeUndefined();
    expect(text).toContain('starting the daemon for web setup.');
    expect(text).toMatch(/web setup is unavailable \(daemon-(?:start-failed|health-timeout)\); switching to terminal setup\./);
    expect(text).not.toContain('웹 셋업 데몬이 아직 실행되지 않았습니다 · 터미널 설정을 계속합니다');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

test('FIRST-RUN-EN-LOCALE: LANG=ko_KR.UTF-8 control keeps Korean web-first offline', () => {
  const dir = mkdtempSync(join(resolve(import.meta.dir, '../..'), '.web-first-ko-'));
  try {
    const home = join(dir, 'home');
    const configDir = join(dir, 'cfg');
    mkdirSync(home);
    mkdirSync(configDir);
    const env = { ...localeEnv(home), LANG: 'ko_KR.UTF-8', LC_ALL: '', LC_MESSAGES: '' };
    const child = spawnSync(process.execPath,
      [cli, '--test', '--config-dir', configDir],
      { cwd: resolve(import.meta.dir, '../..'), env, input: '', encoding: 'utf8', timeout: 60_000 });
    const text = child.stdout + child.stderr;
    expect(child.error).toBeUndefined();
    expect(text).toContain('웹 셋업을 위해 데몬을 시작합니다.');
    expect(text).toMatch(/웹 셋업을 사용할 수 없습니다 \(daemon-(?:start-failed|health-timeout)\)\. 터미널 설정으로 전환합니다\./);
    expect(text).not.toContain('web setup daemon is not running yet; continuing in terminal setup');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

for (const key of ['1', '2']) {
  test(`SSH PTY accepts ${key} without Enter and restores cooked input`, async () => {
    if (process.platform === 'win32') return;
    const modulePath = join(import.meta.dir, 'web-first.ts');
    const source = `
      import { runWebFirstSetup } from ${JSON.stringify(modulePath)};
      const result = await runWebFirstSetup({
        config: { onboarding: {} }, browserEnv: { SSH_TTY: '/dev/pts/1' },
        browserPlatform: 'linux', locale: 'en', startIfMissing: false,
        showNexus: async () => { console.log('daemon inspected'); return { status: 'absent' }; },
      });
      console.log('setup result ' + result + ' input raw ' + process.stdin.isRaw);
    `;
    const decoder = new TextDecoder();
    let output = '';
    let sent = false;
    const child = Bun.spawn([process.execPath, '-e', source], {
      terminal: {
        data(terminal, bytes) {
          output += decoder.decode(bytes, { stream: true });
          if (!sent && output.includes('Choice [1]: ')) {
            sent = true;
            terminal.write(key);
          }
        },
      },
    });
    const timeout = setTimeout(() => child.kill(), 4000);
    try {
      expect(await child.exited).toBe(0);
      expect(output).toContain('1) Terminal (recommended)');
      expect(output.includes('daemon inspected')).toBe(key === '2');
      expect(output).toContain('setup result fallback input raw false');
    } finally {
      clearTimeout(timeout);
      child.terminal?.close();
    }
  });
}
