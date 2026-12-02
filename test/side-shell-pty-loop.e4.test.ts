// ELS-SIDE-SHELL-PTY-LOOP (0.4.4 · 대표 12-02 16:1x · 내부 문서 `PTY-INTELLIGENCE`) — E4 proof, test universe.
//
// A real els server ⊕ a REAL eln-tab pane (a holder PTY running a fixture that plays the eln: it calls the SideShell tool
// over its own pane credential, exactly as the tool runs inside eln) ⊕ the side shell (a fake PTY in the hidden
// workspace `els-side` that answers like a shell). No attach client is open: the right panel is collapsed — the loop must
// work with the screen hidden.
//   eln: SideShell run `ls` → the side shell got `ls` + Enter and its screen (what the panel draws) shows it → the answer
//        carries the output → SideShell read → SideShell capture (a summary built from the read) with attach → ONE file
//        written under <state>/artifacts/side-shell and ONE «@path» pasted into the eln's own input line (never Enter)
//   eln: SideShell run `rm -rf build` → held at the els door as ONE approval card keyed to the eln tab → rejected on the
//        card → nothing typed into the side shell, the eln gets «rejected»
//   person (ctrl+b y with the owner credential): capture the last command block, attached to the eln tab
// Expected values are literals (OP rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from '../src/els/client.js';
import type { ElsPty } from '../src/els/core.js';
import { connectHolderElsPty, spawnHolderDetached } from '../src/els/holder.js';
import { elsSocketPath, startElsServer } from '../src/els/server.js';
import { approvalCardDir, FileApprovalCardStore } from '../src/hitl/store.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

async function until<T>(read: () => T | undefined | Promise<T | undefined>, label: string, ms = 20_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got !== undefined && got !== false) return got as T;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(25);
  }
}

/** The side shell: typed lines (bracketed paste + Enter) answer like zsh would; its screen is what the panel draws. */
function sideShell(name = 'side') {
  const writes: string[] = [];
  let killed = false;
  const listeners = new Set<(data: string) => void>();
  const lines: string[] = ['% '];
  const pty: ElsPty = {
    id: `pty_${name}`,
    isAlive: () => !killed,
    bracketedPasteEnabled: () => true,
    write: (data: string) => {
      writes.push(data);
      if (!data.endsWith('\r')) return;
      const command = data.replace(/\u001b\[20[01]~/g, '').replace(/\r$/, '');
      setTimeout(() => {
        lines[lines.length - 1] = `% ${command}`;
        lines.push('README.md  src', '% ');
        for (const cb of [...listeners]) cb(`${command}\r\nREADME.md  src\r\n% `);
      }, 20);
    },
    renderScreen: async (options) => options?.scrollBack
      ? '[screen 80x24 scrolled-back=0]\n'
      : `[screen 80x24 cursor=(row ${lines.length - 1}, col 2, visible true)]\n${lines.join('\n')}`,
    onOutput: (cb) => { listeners.add(cb); return { dispose: () => { listeners.delete(cb); } }; },
    onExit: () => {},
    kill: () => { killed = true; },
    resize: () => {},
  };
  return { pty, writes: () => writes.join(''), killed: () => killed };
}

const RUNTIME = join(import.meta.dir, '..', 'src', 'tool-runtime', 'side-shell-runtime.ts');

/** The eln stand-in: raw stdin (so a paste without Enter arrives) recorded to a file; SideShell calls on cue. */
function fixture(root: string): { file: string; go: string; out: string; stdin: string } {
  const file = join(root, 'eln-standin.ts');
  const go = join(root, 'go');
  const out = join(root, 'out.json');
  const stdin = join(root, 'stdin.txt');
  writeFileSync(file, `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import { runSideShell } from ${JSON.stringify(RUNTIME)};
    delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    process.stdout.write('\\u001b[?2004h> ');
    process.stdin.setRawMode?.(true);
    process.stdin.on('data', (chunk) => appendFileSync(${JSON.stringify(stdin)}, chunk));
    while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(20);
    const deps = { socketPath: process.env.ELANOUS_ELS_SOCKET! };
    const results: Record<string, unknown> = {};
    const save = () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(results));
    results.run = await runSideShell({ action: 'run', command: 'ls' }, deps); save();
    results.read = await runSideShell({ action: 'read' }, deps); save();
    const text = String((results.read as { text?: string }).text ?? '');
    const files = text.split('\\n').filter((line) => line && !line.startsWith('%')).join(' ').split(/\\s+/).filter(Boolean);
    results.capture = await runSideShell({ action: 'capture', title: 'ls summary', text: '## Files\\n\\n' + files.map((one) => '- ' + one).join('\\n'), attach: true }, deps); save();
    results.danger = await runSideShell({ action: 'run', command: 'rm -rf build' }, deps); save();
    results.done = true; save();
    await new Promise(() => {});
  `);
  return { file, go, out, stdin };
}

describe.skipIf(process.platform !== 'darwin')('ELS-SIDE-SHELL-PTY-LOOP — the eln drives the side shell, the result comes back to its input line', () => {
  test('run ls → shown in the side shell → read → summary file → attached once · a dangerous line → one card, rejected → not typed · ctrl+b y as the person', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'ssl-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const side = sideShell();
    const stand = fixture(root);
    let elnPane = '';
    let holderPid: number | undefined;
    const started = await startElsServer({
      stateRoot: root, stall: false,
      // The foreground probe's table: the eln tab's process runs `eln`; nothing else is known (the side shell has no pid).
      ps: async () => started2().core.shellPids().map(({ pane, pid }) => `${pid} ${pid} ${pane === elnPane ? 'eln' : 'zsh'}`).join('\n'),
      spawn: (command, cwd, title, env) => {
        if (title.startsWith('side-shell')) return side.pty;
        // The test universe has no login shell to capture (a sandbox HOME): the holder is told to use its own env, as the
        // product does with ELANOUS_SKIP_LOGIN_ENV — without it the holder fails closed and the pane never starts.
        holderPid = spawnHolderDetached({ stateRoot: root, paneId: env.ELANOUS_ELS_PANE!, cwd, title, env: { ...env, ELANOUS_SKIP_LOGIN_ENV: '1' }, command }).pid;
        return connectHolderElsPty(root, env.ELANOUS_ELS_PANE!, undefined);
      },
    });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    const started2 = () => started as Exclude<typeof started, { exitCode: number }>;
    cleanups.push(() => started.close());
    cleanups.push(async () => {
      if (holderPid === undefined) return;
      try { process.kill(holderPid, 'SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      const deadline = Date.now() + 15_000;
      for (;;) {
        try { process.kill(holderPid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') break; throw error; }
        if (Date.now() > deadline) throw new Error('holder did not exit');
        await Bun.sleep(25);
      }
    });
    const made = started.core.newPane({ ws: 'work', cwd: root, command: [process.execPath, stand.file], title: 'chat' });
    expect(made.exitCode).toBe(0);
    elnPane = (JSON.parse(made.message) as { pane: string }).pane;
    await until(() => started.core.paneProcessBinding(elnPane), 'the eln pane binds its live process');
    const socket = elsSocketPath(root);
    const listed = async () => (JSON.parse((await requestEls(socket, { op: 'ls' })).message) as { panes: Array<{ pane: string; workspace: string; title: string; kind?: string }> }).panes;
    await until(async () => (await listed()).some((row) => row.pane === elnPane && row.kind === 'eln'), 'the probe sees eln in the eln tab');
    writeFileSync(stand.go, '');

    // ① run ls — typed into the side shell exactly (bracketed paste + Enter); the panel's screen shows it; the output answers.
    const out = () => (existsSync(stand.out) ? JSON.parse(readFileSync(stand.out, 'utf8')) as Record<string, Record<string, unknown>> : {});
    const run = await until(() => out().run, 'SideShell run ls');
    expect(side.writes()).toBe('\u001b[200~ls\u001b[201~\r');
    expect(run).toMatchObject({ tool: 'SideShell', action: 'run', ok: true, command: 'ls', running: false, output: 'README.md  src', danger: 'safe' });
    const sideRow = (await listed()).find((row) => row.workspace === 'els-side');
    expect(sideRow?.title).toBe(`side-shell:${elnPane}`);   // ELN-INPUT-API §4: the eln tab's own shell
    const ownerToken = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
    const panel = await requestEls(socket, { op: 'read', pane: String(run.pane) }, 10_000, ownerToken);
    expect(panel.message).toContain('% ls\nREADME.md  src\n% ');

    // ② read → capture a summary with attach: one file, one «@path» in the eln's own input line.
    const read = await until(() => out().read, 'SideShell read');
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-1 — read: the side shell screen holds 3 lines
    expect(read).toMatchObject({ ok: true, lines: 3, text: '% ls\nREADME.md  src\n%' });
    const capture = await until(() => out().capture, 'SideShell capture');
    expect(capture).toMatchObject({ ok: true, what: 'text', lastRun: 'ls', attached: { ok: true, pane: elnPane, runtime: 'eln' } });
    const artifacts = readdirSync(join(root, 'artifacts', 'side-shell'));
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatch(/^\d{8}-\d{6}-ls-summary\.md$/);
    const path = join(root, 'artifacts', 'side-shell', artifacts[0]!);
    expect(readFileSync(path, 'utf8')).toContain('\n\n## Files\n\n- README.md\n- src\n');
    expect(capture.path).toBe(path);
    const pasted = await until(() => (existsSync(stand.stdin) && readFileSync(stand.stdin, 'utf8').includes(path) ? readFileSync(stand.stdin, 'utf8') : undefined), 'the attachment reaches the eln input');
    expect(pasted.split('@').length - 1).toBe(1);
    expect(pasted).not.toContain('\r');

    // ③ a dangerous line: ONE approval card keyed to the eln tab; rejected → nothing typed, the eln hears «rejected».
    const store = new FileApprovalCardStore(approvalCardDir(root));
    const card = await until(() => store.openByPane().get(elnPane), 'the held line opens one approval card on the eln tab');
    expect(card.title).toBe('Run in the side shell: rm -rf build');
    expect(store.answer({ approvalId: card.approvalId, approved: false, surface: 'desktop', by: 'desktop:e4' })).toMatchObject({ accepted: true });
    const danger = await until(() => out().danger, 'SideShell run rm -rf build');
    expect(danger).toMatchObject({ ok: false, code: 'rejected', reason: 'recursive rm' });
    expect(readdirSync(approvalCardDir(root)).filter((name) => name.endsWith('.card.json'))).toHaveLength(1);
    expect(side.writes()).not.toContain('rm -rf');
    const audit = readFileSync(join(root, 'els', 'control-audit.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(audit.filter((line) => line.action === 'do').map((line) => [line.principal, line.result, line.danger])).toEqual([
      [`els-pane:${elnPane}`, 'executing', 'safe'], [`els-pane:${elnPane}`, 'executed', 'safe'], [`els-pane:${elnPane}`, 'rejected', 'recursive rm'],
    ]);
    expect(JSON.stringify(audit)).not.toContain('rm -rf');

    // ④ the person (ctrl+b y — the els owner view's credential): the last command block → a file attached to the eln tab.
    const person = await requestEls(socket, { op: 'side-shell', action: 'capture', what: 'last', attach: true, pane: elnPane }, 10_000, ownerToken);
    expect(JSON.parse(person.message)).toMatchObject({ ok: true, what: 'last', command: 'ls', attached: { ok: true, pane: elnPane } });
    // A caller with no pane may look and capture, never type.
    const typedByNobody = await requestEls(socket, { op: 'side-shell', action: 'run', text: 'ls' }, 10_000, ownerToken);
    expect(JSON.parse(typedByNobody.message)).toEqual({ ok: false, message: 'side shell: only an eln tab types into it (the person types in the panel)' });
    expect(side.writes()).toBe('\u001b[200~ls\u001b[201~\r');
  }, 90_000);
});

/** Two eln tabs, each a real holder pane running a small stand-in: tab A also serves the eln input socket (the TUI's own
 *  ELN-INPUT-API endpoint), tab B does not. Each SideShell call lands in its own tab's shell. */
function tabFixture(root: string, name: string, script: string): { file: string; go: string; out: string } {
  const file = join(root, `tab-${name}.ts`);
  const go = join(root, `go-${name}`);
  const out = join(root, `out-${name}.json`);
  writeFileSync(file, `
    import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
    import { createServer } from 'node:net';
    import { dirname, join } from 'node:path';
    import { runSideShell } from ${JSON.stringify(RUNTIME)};
    delete process.env.ELANOUS_ELS_OWNER_TOKEN;
    const deps = { socketPath: process.env.ELANOUS_ELS_SOCKET! };
    const results: Record<string, unknown> = {};
    const save = () => writeFileSync(${JSON.stringify(out)}, JSON.stringify(results));
    const inputSocket = async (): Promise<void> => {
      const dir = join(dirname(process.env.ELANOUS_ELS_SOCKET!), 'eln-input');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, process.env.ELANOUS_ELS_PANE! + '.sock');
      const received: unknown[] = [];
      const server = createServer((socket) => { let buf = ''; socket.on('data', (c) => { buf += c.toString(); const at = buf.indexOf('\\n'); if (at < 0) return;
        const req = JSON.parse(buf.slice(0, at)); received.push(req); results.inputApi = received; save();
        socket.end(JSON.stringify({ ok: true, id: req.id, applied: true, attachmentIds: (req.paths ?? []).map((_: unknown, i: number) => 'att-' + (i + 1)) }) + '\\n'); }); });
      await new Promise<void>((resolve) => server.listen(path, resolve));
      chmodSync(path, 0o600);
    };
    while (!existsSync(${JSON.stringify(go)})) await Bun.sleep(20);
    ${script}
    results.done = true; save();
    await new Promise(() => {});
  `);
  return { file, go, out };
}

describe.skipIf(process.platform !== 'darwin')('ELN-INPUT-API §4 — one side shell per eln tab · the attachment goes through the eln input API', () => {
  test('tab A and tab B each drive their own shell · A\'s capture reaches A\'s input socket as ONE attach · closing tab B closes its shell', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'ssl2-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const shells = new Map<string, ReturnType<typeof sideShell>>();
    const elnPanes = new Set<string>();
    const holders: number[] = [];
    const A = tabFixture(root, 'A', `await inputSocket(); results.run = await runSideShell({ action: 'run', command: 'echo A' }, deps); save();
      results.capture = await runSideShell({ action: 'capture', title: 'echo summary', text: '## A', attach: true }, deps); save();`);
    const B = tabFixture(root, 'B', `results.run = await runSideShell({ action: 'run', command: 'echo B' }, deps); save();`);
    const started = await startElsServer({
      stateRoot: root, stall: false,
      ps: async () => started2().core.shellPids().map(({ pane, pid }) => `${pid} ${pid} ${elnPanes.has(pane) ? 'eln' : 'zsh'}`).join('\n'),
      spawn: (command, cwd, title, env) => {
        if (title.startsWith('side-shell')) { const one = sideShell(title.replace(/[^A-Za-z0-9]/g, '_')); shells.set(title, one); return one.pty; }
        holders.push(spawnHolderDetached({ stateRoot: root, paneId: env.ELANOUS_ELS_PANE!, cwd, title, env: { ...env, ELANOUS_SKIP_LOGIN_ENV: '1' }, command }).pid);
        return connectHolderElsPty(root, env.ELANOUS_ELS_PANE!, undefined);
      },
    });
    if ('exitCode' in started) throw new Error(`startElsServer failed: ${started.message}`);
    const started2 = () => started as Exclude<typeof started, { exitCode: number }>;
    cleanups.push(() => started.close());
    cleanups.push(async () => { for (const pid of holders) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } } await Bun.sleep(200); });
    const open = (fixture: { file: string }, title: string): string => {
      const made = started.core.newPane({ ws: 'work', cwd: root, command: [process.execPath, fixture.file], title });
      expect(made.exitCode).toBe(0);
      const pane = (JSON.parse(made.message) as { pane: string }).pane;
      elnPanes.add(pane);
      return pane;
    };
    const paneA = open(A, 'tab A');
    const paneB = open(B, 'tab B');
    await until(() => started.core.paneProcessBinding(paneA) && started.core.paneProcessBinding(paneB), 'both eln tabs bind their processes');
    await until(() => started.core.foregroundKind(paneA) === 'eln' && started.core.foregroundKind(paneB) === 'eln', 'the probe sees eln in both tabs');
    const out = (f: { out: string }) => (existsSync(f.out) ? JSON.parse(readFileSync(f.out, 'utf8')) as Record<string, Record<string, unknown> | unknown[] | boolean> : {});
    writeFileSync(B.go, '');
    await until(() => out(B).done, 'tab B ran');
    writeFileSync(A.go, '');
    await until(() => out(A).done, 'tab A ran and captured');
    // Each tab's run went to its own shell — never the other's.
    expect([...shells.keys()].sort()).toEqual([`side-shell:${paneA}`, `side-shell:${paneB}`].sort());
    expect(shells.get(`side-shell:${paneA}`)!.writes()).toBe('\u001b[200~echo A\u001b[201~\r');
    expect(shells.get(`side-shell:${paneB}`)!.writes()).toBe('\u001b[200~echo B\u001b[201~\r');
    // A's capture: one attach request on A's own input socket (the TUI endpoint), the artifact path in it.
    const api = out(A).inputApi as Array<{ op: string; paths: string[]; source: string }>;
    expect(api).toHaveLength(1);
    expect(api[0]).toMatchObject({ op: 'attach', source: 'side-shell' });
    expect(api[0]!.paths).toHaveLength(1);
    expect(api[0]!.paths[0]).toMatch(/\/artifacts\/side-shell\/\d{8}-\d{6}-echo-summary\.md$/);
    expect(out(A).capture).toMatchObject({ ok: true, attached: { ok: true, pane: paneA } });
    // Closing tab B closes its shell (the sweep runs on the change event); A's shell keeps running.
    expect(started.core.close(paneB).exitCode).toBe(0);
    await until(() => shells.get(`side-shell:${paneB}`)!.killed() || undefined, "tab B's shell is closed with its tab");
    expect(shells.get(`side-shell:${paneA}`)!.killed()).toBe(false);
  }, 90_000);
});
