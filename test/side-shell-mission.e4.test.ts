// ELS-SIDE-SHELL-PTY-LOOP PR2 (0.4.4 · 대표 12-02 16:2x · 내부 문서 `PTY-INTELLIGENCE` §2 · §6) — E4 proof, test universe.
//
// Scene «레포 X README 설치 명령 점검»: a real els server ⊕ a REAL eln-tab pane (a holder running a stand-in that calls the
// SideShell tool over its own pane credential and serves its own eln input socket) ⊕ a REAL side shell (a holder pane
// running `/bin/zsh -f`) — so the clone and the cat really run. The repo is a local bare git fixture (file:// URL) whose
// README installs a made-up tool. The mission work root, the PATH lookup and the secret store are the server's test seams
// (never the real hand root, never a real install).
//   eln: mission start (a kit folder · cd) → run `git clone --depth 1 file://…` (relative) → cat README → need fakejq-cli
//        (missing → plan) → run the plan line → held as ONE card → the els owner view rejects it (side-ask · ctrl+b d) →
//        not typed → script save → record start → run the script → record stop (one .cast) → mission end
//   → ONE attach request arrives on the tab's eln input socket: the summary (+ the .cast · + an mp4 when ffmpeg is there).
// Expected values are literals (OP rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from '../src/els/client.js';
import { connectHolderElsPty, spawnHolderDetached } from '../src/els/holder.js';
import { elsSocketPath, startElsServer } from '../src/els/server.js';
import { approvalCardDir, FileApprovalCardStore } from '../src/hitl/store.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const RUNTIME = join(import.meta.dir, '..', 'src', 'tool-runtime', 'side-shell-runtime.ts');
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got !== undefined && got !== false) return got as T;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

/** One request on the els socket with NO credential at all (requestEls would present the owner token this test process
 *  inherited from the in-process server) — the caller a pane process or a stranger would be. */
function bareRequest(socketPath: string, request: Record<string, unknown>): Promise<{ exitCode: number; message: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = '';
    socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on('data', (chunk) => { buffer += chunk.toString('utf8'); const at = buffer.indexOf('\n'); if (at >= 0) { socket.destroy(); resolve(JSON.parse(buffer.slice(0, at)) as { exitCode: number; message: string }); } });
    socket.on('error', reject);
  });
}

/** A bare git repo «repo-x» whose README installs a made-up tool. */
function repoFixture(root: string): string {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'e4', GIT_AUTHOR_EMAIL: 'e4@example.invalid', GIT_COMMITTER_NAME: 'e4', GIT_COMMITTER_EMAIL: 'e4@example.invalid' };
  const git = (cwd: string, ...args: string[]): void => {
    const done = Bun.spawnSync(['git', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, env, stdout: 'pipe', stderr: 'pipe' });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${new TextDecoder().decode(done.stderr)}`);
  };
  const work = join(root, 'fixture', 'work');
  const bare = join(root, 'fixture', 'repo-x.git');
  mkdirSync(work, { recursive: true });
  git(join(root, 'fixture'), 'init', '--bare', '-q', bare);
  git(work, 'init', '-q');
  writeFileSync(join(work, 'README.md'), '# Repo X\n\nInstall:\n\n    brew install fakejq-cli\n    fakejq-cli --version\n');
  git(work, 'add', 'README.md');
  git(work, 'commit', '-q', '-m', 'readme');
  git(work, 'push', '-q', bare, 'HEAD:main');
  git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  return `file://${bare}`;
}

/** The eln stand-in: serves its eln input socket (what the eln TUI does), then plays the mission over SideShell. */
function standIn(root: string, url: string): { file: string; go: string; out: string } {
  const file = join(root, 'eln-standin.ts');
  const go = join(root, 'go');
  const out = join(root, 'out.json');
  writeFileSync(file, `
    import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
    import { createServer } from 'node:net';
    import { dirname, join } from 'node:path';
    import { runSideShell } from ${JSON.stringify(RUNTIME)};
    delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    const deps = { socketPath: process.env.ELANOUS_ELS_SOCKET! };
    const results: Record<string, unknown> = {};
    const save = () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(results));
    const dir = join(dirname(process.env.ELANOUS_ELS_SOCKET!), 'eln-input');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, process.env.ELANOUS_ELS_PANE! + '.sock');
    const received: unknown[] = [];
    const server = createServer((socket) => { let buf = ''; socket.on('data', (c) => { buf += c.toString(); const at = buf.indexOf('\\n'); if (at < 0) return;
      const req = JSON.parse(buf.slice(0, at)); received.push(req); results.inputApi = received; save();
      socket.end(JSON.stringify({ ok: true, id: req.id, applied: true }) + '\\n'); }); });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    chmodSync(path, 0o600);
    while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(20);
    const call = async (key: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => { const got = await runSideShell(args, deps); results[key] = got; save(); return got; };
    await call('start', { action: 'mission', sub: 'start', goal: 'Check repo X README install', steps: ['Clone the repo', 'Read the README', 'Get the install tool', 'Save a check script', 'Record and report'] });
    await call('clone', { action: 'run', command: ${JSON.stringify(`git clone --depth 1 ${url} repo-x`)} });
    await call('step1', { action: 'mission', sub: 'step', index: 1, status: 'done' });
    await call('readme', { action: 'run', command: 'cat repo-x/README.md' });
    await call('step2', { action: 'mission', sub: 'step', index: 2, status: 'done' });
    const need = await call('need', { action: 'need', command: 'fakejq-cli' });
    const plan = (need.plan as Array<{ line: string }> | undefined) ?? [];
    await call('install', { action: 'run', command: plan[0] ? plan[0].line : 'true' });
    await call('step3', { action: 'mission', sub: 'step', index: 3, status: 'blocked', note: 'fakejq-cli is not installed (install rejected)' });
    const script = await call('script', { action: 'script', sub: 'save', name: 'readme-install-lines', body: 'grep -n install repo-x/README.md', description: 'Show the README install lines' });
    await call('step4', { action: 'mission', sub: 'step', index: 4, status: 'done' });
    await call('recStart', { action: 'record', sub: 'start' });
    await call('rerun', { action: 'run', command: String(script.run) });
    await call('recStop', { action: 'record', sub: 'stop' });
    await call('end', { action: 'mission', sub: 'end', summary: '## Result\\n\\nThe README installs fakejq-cli with brew; the install was rejected, so the tool is still missing.' });
    results.done = true; save();
    await new Promise(() => {});
  `);
  return { file, go, out };
}

describe.skipIf(process.platform !== 'darwin')('ELS-SIDE-SHELL-PTY-LOOP PR2 — the mission workbench, end to end', () => {
  test('레포 X README 설치 명령 점검: clone → README → need → held install rejected in els → script → record → ONE attach', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'ssm-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const url = repoFixture(root);
    const stand = standIn(root, url);
    const missionRoot = join(root, 'hands');
    let elnPane = '';
    const holders: number[] = [];
    const started = await startElsServer({
      stateRoot: root, stall: false,
      ps: async () => started2().core.shellPids().map(({ pane, pid }) => `${pid} ${pid} ${pane === elnPane ? 'eln' : 'zsh'}`).join('\n'),
      // The side shell is a REAL zsh (no rc files); the eln tab is the stand-in. The test universe has no login env to
      // capture, so each holder uses its own (ELANOUS_SKIP_LOGIN_ENV — as the product does).
      spawn: (command, cwd, title, env) => {
        const argv = title.startsWith('side-shell') ? ['/bin/zsh', '-f'] : command;
        holders.push(spawnHolderDetached({ stateRoot: root, paneId: env.ELANOUS_ELS_PANE!, cwd, title, env: { ...env, ELANOUS_SKIP_LOGIN_ENV: '1' }, command: argv }).pid);
        return connectHolderElsPty(root, env.ELANOUS_ELS_PANE!, undefined);
      },
      sideShell: {
        missionRoot,
        which: async (names) => new Map(names.filter((name) => name === 'brew' || name === 'git').map((name) => [name, `/opt/e4/bin/${name}`] as const)),
        secret: async () => undefined,
      },
    });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    const started2 = () => started as Exclude<typeof started, { exitCode: number }>;
    cleanups.push(() => started.close());
    cleanups.push(async () => { for (const pid of holders) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } await Bun.sleep(200); });
    const made = started.core.newPane({ ws: 'work', cwd: root, command: [process.execPath, stand.file], title: 'chat' });
    expect(made.exitCode).toBe(0);
    elnPane = (JSON.parse(made.message) as { pane: string }).pane;
    await until(() => started.core.paneProcessBinding(elnPane), 'the eln pane binds its live process');
    await until(() => started.core.foregroundKind(elnPane) === 'eln', 'the probe sees eln in the eln tab');
    await until(() => existsSync(join(root, 'els', 'eln-input', `${elnPane}.sock`)), 'the eln input socket');
    const socket = elsSocketPath(root);
    const ownerToken = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
    type Listing = { panes: Array<{ pane: string; workspace: string; title: string }>; sideMissions?: Record<string, Record<string, unknown>>; sideAsks?: Array<{ id: string; title: string; tab?: string; shell: string }> };
    const listing = async (): Promise<Listing> => JSON.parse((await requestEls(socket, { op: 'ls' }, 10_000, ownerToken)).message) as Listing;
    const out = () => (existsSync(stand.out) ? JSON.parse(readFileSync(stand.out, 'utf8')) as Record<string, Record<string, unknown> | unknown[] | boolean> : {});
    const step = (key: string) => out()[key] as Record<string, unknown> | undefined;
    writeFileSync(stand.go, '');

    // ① mission start: a folder from the hand-workspace kit under the test root, the tab's shell cd'd into it.
    const start = await until(() => step('start'), 'mission start');
    expect(start).toMatchObject({ tool: 'SideShell', action: 'mission', ok: true, mission: { goal: 'Check repo X README install', total: 5, done: 0, current: { index: 1, title: 'Clone the repo' } } });
    const folder = String(start.folder);
    expect(folder.startsWith(join(missionRoot, '_jobs', 'mission-'))).toBe(true);

    // ② the clone and the cat really ran in the real zsh, inside the mission folder.
    const clone = await until(() => step('clone'), 'SideShell run git clone');
    expect(clone).toMatchObject({ ok: true, running: false, danger: 'safe' });
    expect(readFileSync(join(folder, 'repo-x', 'README.md'), 'utf8')).toContain('brew install fakejq-cli');
    const readme = await until(() => step('readme'), 'SideShell run cat README');
    expect(String(readme.output)).toContain('    brew install fakejq-cli\n    fakejq-cli --version');

    // ③ need → the plan from the installers present (the seam: brew) — nothing installed here.
    const need = await until(() => step('need'), 'SideShell need');
    expect(need).toMatchObject({ ok: true, command: 'fakejq-cli', found: false, plan: [{ installer: 'brew', line: 'brew install fakejq-cli' }] });

    // ④ the plan line is held: ONE card, seen by the els owner view in `els ls` (sideAsks) with the mission line beside it.
    const ask = await until(async () => (await listing()).sideAsks?.[0], 'the held install line in els ls');
    expect(ask).toMatchObject({ title: 'Run in the side shell: brew install fakejq-cli', tab: elnPane });
    const listed = await listing();
    const sidePane = listed.panes.find((row) => row.workspace === 'els-side')!.pane;
    expect(ask.shell).toBe(sidePane);
    expect(listed.sideMissions?.[sidePane]).toMatchObject({ goal: 'Check repo X README install', total: 5, done: 2, current: { index: 3, title: 'Get the install tool' }, folder });
    // Only the els owner view answers here (a caller without the owner credential is refused, the card stays open).
    expect(JSON.parse((await bareRequest(socket, { op: 'side-ask', id: ask.id, approve: true })).message)).toEqual({ ok: false, message: 'side shell approval: only the els owner view answers here' });
    // ctrl+b d = reject: written on the SAME card (surface tui) — the door sees it and the line is never typed.
    expect(JSON.parse((await requestEls(socket, { op: 'side-ask', id: ask.id, approve: false }, 10_000, ownerToken)).message)).toEqual({ ok: true, id: ask.id, approved: false });
    expect(new FileApprovalCardStore(approvalCardDir(root)).answerOf(ask.id)).toMatchObject({ approved: false, surface: 'tui', by: 'tui:els-owner' });
    const install = await until(() => step('install'), 'SideShell run of the held plan line');
    expect(install).toMatchObject({ ok: false, code: 'rejected', reason: 'installs a package' });
    expect(JSON.parse((await requestEls(socket, { op: 'side-ask', id: ask.id, approve: true }, 10_000, ownerToken)).message)).toEqual({ ok: false, message: 'No side shell approval is waiting with that id' });

    // ⑤ script → record → the script runs (judged by its content: safe) → one .cast → mission end → ONE attach request.
    const script = await until(() => step('script'), 'SideShell script save');
    const scriptPath = join(root, 'side-shell', 'scripts', 'readme-install-lines.sh');
    expect(script).toMatchObject({ ok: true, name: 'readme-install-lines', path: scriptPath });
    const rerun = await until(() => step('rerun'), 'SideShell run of the saved script');
    expect(rerun).toMatchObject({ ok: true, running: false, danger: 'safe' });
    expect(String(rerun.output)).toContain('5:    brew install fakejq-cli');
    const recStop = await until(() => step('recStop'), 'SideShell record stop');
    expect(recStop).toMatchObject({ ok: true, pane: sidePane });
    const cast = String(recStop.path);
    expect(cast).toMatch(/\/artifacts\/record-[A-Za-z0-9_-]+-[0-9a-f]{8}\.cast$/);
    expect(readFileSync(cast, 'utf8')).toContain('brew install fakejq-cli');
    expect(recStop.mp4 !== undefined || typeof recStop.mp4Note === 'string').toBe(true);   // mp4 with ffmpeg, else one line
    expect(readdirSync(join(root, 'artifacts')).filter((name) => name.endsWith('.cast'))).toHaveLength(1);
    await until(() => out().done, 'the mission ended');
    const end = step('end')!;
    expect(end).toMatchObject({ ok: true, attached: { ok: true, pane: elnPane, runtime: 'eln' } });
    const api = out().inputApi as Array<{ op: string; paths: string[]; source: string }>;
    expect(api).toHaveLength(1);
    expect(api[0]).toMatchObject({ op: 'attach', source: 'side-shell' });
    const summary = String(end.path);
    expect(api[0]!.paths).toEqual([summary, cast, ...(typeof recStop.mp4 === 'string' ? [recStop.mp4] : [])]);
    expect(summary).toMatch(/\/artifacts\/side-shell\/\d{8}-\d{6}-mission-check-repo-x-readme-install\.md$/);
    const report = readFileSync(summary, 'utf8');
    for (const line of ['# Mission: Check repo X README install\n', `- Folder: ${folder}\n`, '- Commands run: 3 (network: 1)\n', '- Scripts saved: readme-install-lines\n', `- Recording: ${cast}\n`,
      '1. ✓ Clone the repo\n2. ✓ Read the README\n3. ⚠ Get the install tool — blocked: fakejq-cli is not installed (install rejected)\n4. ✓ Save a check script\n5. ▶ Record and report\n',
      '## Summary\n\n## Result\n\nThe README installs fakejq-cli with brew; the install was rejected, so the tool is still missing.\n']) expect(report).toContain(line);
    // The mission line is gone from the listing; the rejected install never reached the shell (audit: rejected, text not kept).
    expect((await listing()).sideMissions).toBeUndefined();
    const audit = readFileSync(join(root, 'els', 'control-audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(audit.filter((line) => line.action === 'do' && line.result === 'rejected').map((line) => [line.principal, line.danger])).toEqual([[`els-pane:${elnPane}`, 'installs a package']]);
    expect(JSON.stringify(audit)).not.toContain('fakejq-cli');
  }, 120_000);
});
