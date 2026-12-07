// ELS-SIDE-SHELL-PTY-LOOP — the side-shell op's pure parts (line danger · terminal text · last command block · artifact) and
// the op over fake ports (a fake side shell that echoes, a fake door, a fake probe tick). The real server, a real pane
// credential and the real approval card are in test/side-shell-pty-loop.e4.test.ts. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { artifactBody, artifactName, capText, classifySideShellLine, joinHistory, lastCommandBlock, plainOutput, runOutput, serveSideShell, sideShellPair, sideShellRow, sideShellRows, sideShellTitle, staleSideShells, type SideShellPorts, type SideShellRow, type SideShellStates } from './side-shell.js';
import { loadSideShellPolicy, parseSideShellPolicy } from './side-shell-policy.js';

const ask = loadSideShellPolicy().ask;
const verdict = (line: string): string => { const got = classifySideShellLine(line, ask); return got.dangerous ? got.reason : 'safe'; };

describe('classifySideShellLine — the door danger table ⊕ graphs/policies/els-side-shell.yaml', () => {
  test('ordinary work runs without a person', () => {
    expect(['ls', 'ls -la src', 'git status', 'bun test src/els/side-shell.test.ts 2>&1', 'npm install', 'grep -rn TODO src >/dev/null', 'cat README.md | head -20', 'python3 scripts/report.py']
      .map(verdict)).toEqual(['safe', 'safe', 'safe', 'safe', 'safe', 'safe', 'safe', 'safe']);
  });
  test('destructive lines, installs, remote writes, secret printing and cloud deletes ask once', () => {
    expect(verdict('rm -rf build')).toBe('recursive rm');
    expect(verdict('sudo ls')).toBe('sudo');
    expect(verdict('echo hi > notes.txt')).toBe('redirect overwrite');
    expect(verdict('brew install jq')).toBe('installs a package');
    expect(verdict('npm i -g typescript')).toBe('installs a package');
    expect(verdict('pip install requests')).toBe('installs a package');
    expect(verdict('git push origin main')).toBe('writes to a remote');
    expect(verdict('scp report.md host:/tmp/')).toBe('writes to a remote');
    expect(verdict('curl -X POST https://api.example.com/v1/items')).toBe('writes to a remote');
    expect(verdict('printenv')).toBe('prints secrets');
    expect(verdict('echo $OPENAI_API_KEY')).toBe('prints secrets');
    expect(verdict('cat ~/.ssh/id_ed25519')).toBe('prints secrets');
    expect(verdict('aws ec2 terminate-instances --instance-ids i-1')).toBe('deletes cloud resources');
    expect(verdict('gcloud compute instances delete vm-1')).toBe('deletes cloud resources');
  });
  test('fail closed: empty and multi-line text', () => {
    expect(verdict('   ')).toBe('empty command cannot be classified');
    expect(verdict('ls\nrm -rf /')).toBe('a side shell line is one line');
  });
  test('a malformed policy names the field', () => {
    expect(() => parseSideShellPolicy('version: 1\nside_shell: {idle_ms: 1, settle_ms: 1, wait_max_ms: 1, start_wait_ms: 1, output_max_bytes: 1, read_max_lines: 1, card_ttl_ms: 0}\nask: []\n')).toThrow('side_shell.card_ttl_ms must be a positive integer');
    expect(() => parseSideShellPolicy('version: 1\nside_shell: {}\nask: [{reason: x, pattern: "("}]\n')).toThrow('ask[0].pattern is not a regular expression');
  });
});

describe('terminal text', () => {
  test('escapes dropped, a carriage return rewrites the line, backspace steps back', () => {
    expect(plainOutput('\u001b[1m% \u001b[0mls\r\n\u001b[34mREADME.md\u001b[0m  src\r\n50%\r100%\r\nab\bc\r\n\r\n\r\n\r\n% ')).toBe('% ls\nREADME.md  src\n100%\nac\n\n%');
  });
  test('a run drops its echoed command line and, once ended, the prompt it ends on', () => {
    expect(runOutput('user@mac work % ls\nREADME.md  src\nuser@mac work %', 'ls', true)).toBe('README.md  src');
    expect(runOutput('ls\nREADME.md  src\n%', 'ls', true)).toBe('README.md  src');
    expect(runOutput('sleep 30 && ls\nstill going', 'sleep 30 && ls', false)).toBe('still going');
  });
  test('a long text keeps head and tail with one cut line', () => {
    const got = capText(`${'a'.repeat(60)}${'b'.repeat(60)}`, 50);
    expect(got).toEqual({ text: `${'a'.repeat(10)}\n… 70 bytes cut …\n${'b'.repeat(40)}`, cut: 70 });
  });
  test('the last command block: from the previous same prompt to the cursor row', () => {
    const screen = ['user@mac work % git status', 'clean', 'user@mac work % ls', 'README.md  src', 'user@mac work % '];
    expect(lastCommandBlock(screen, 4, 16)).toEqual({ command: 'ls', block: ['user@mac work % ls', 'README.md  src'] });
  });
  test('after a cd the prompt changed: the same first word and prompt mark still find the command', () => {
    const screen = ['user@mac work % cd src', 'user@mac src % '];
    expect(lastCommandBlock(screen, 1, 15)).toEqual({ command: 'cd src', block: ['user@mac work % cd src'] });
  });
  test('screen ⊕ scrollback pages join in order, up to the cursor row', () => {
    const live = '[screen 20x3 cursor=(row 2, col 2, visible true)]\nline 4\nline 5\n% ';
    const page = '[screen 20x3 scrolled-back=3]\nline 1\nline 2\nline 3';
    expect(joinHistory(live, [page], 10)).toEqual({ lines: ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', '%'], cursorAt: 5 });
  });
  test('artifact name and body', () => {
    expect(artifactName(new Date(2026, 11, 2, 21, 5, 9).getTime(), 'Disk report: /var')).toBe('20261202-210509-disk-report-var.md');
    expect(artifactBody({ what: 'last', text: 'README.md  src', at: Date.UTC(2026, 11, 2, 12, 0, 0), cwd: '/work', command: 'ls' }))
      .toBe('# Last command\n\n- From: side shell · last command · 2026-12-02T12:00:00.000Z\n- Folder: /work\n- Command: `ls`\n\n```text\nREADME.md  src\n```\n');
  });
  test('the side shell rows: the shared one titled side-shell, a tab\'s own titled side-shell:<tab> (live els-side panes only)', () => {
    const rows: SideShellRow[] = [{ pane: 'a', workspace: 'els-side', title: 'side-shell', state: 'exited', ptyId: '' }, { pane: 'b', workspace: 'work', title: 'side-shell', state: 'idle', ptyId: 'h:b' },
      { pane: 'c', workspace: 'els-side', title: 'side-shell', state: 'idle', ptyId: 'h:c' }, { pane: 'd', workspace: 'els-side', title: 'side-shell:pA', state: 'idle', ptyId: 'h:d' }, { pane: 'e', workspace: 'els-side', title: 'side-shell:pB', state: 'idle', ptyId: 'h:e' }];
    expect(sideShellRow(rows)?.pane).toBe('c');
    expect(sideShellRow(rows, 'pA')?.pane).toBe('d');
    expect(sideShellRow(rows, 'pB')?.pane).toBe('e');
    expect(sideShellRow(rows, 'pC')).toBeUndefined();
    expect(sideShellRows(rows).map((row) => row.pane)).toEqual(['c', 'd', 'e']);
    expect([sideShellTitle(), sideShellTitle('pA'), sideShellPair('side-shell:pA'), sideShellPair('side-shell')]).toEqual(['side-shell', 'side-shell:pA', 'pA', undefined]);
  });
  test('stale side shells: a closed tab\'s shell (with a busy note) and an idle one; the shared shell only when idle', () => {
    const rows: SideShellRow[] = [{ pane: 's0', workspace: 'els-side', title: 'side-shell', state: 'idle', ptyId: 'h:s0' }, { pane: 'sA', workspace: 'els-side', title: 'side-shell:pA', state: 'idle', ptyId: 'h:sA' },
      { pane: 'sB', workspace: 'els-side', title: 'side-shell:pB', state: 'idle', ptyId: 'h:sB' }, { pane: 'sC', workspace: 'els-side', title: 'side-shell:pC', state: 'idle', ptyId: 'h:sC' }];
    const last: Record<string, number> = { s0: 1_000, sA: 9_000, sB: 9_000, sC: 1_000 };
    // 출처: 내부 문서 `ELN-INPUT-API` §4 — idle past idle_close_minutes closes; the clock here is 10 000 ms with a 5 000 ms limit
    expect(staleSideShells(rows, { tabAlive: (pane) => pane !== 'pB', lastOutputAt: (pane) => last[pane], busy: (pane) => pane === 'sB', now: 10_000, idleMs: 5_000 }))
      .toEqual([{ pane: 's0', reason: 'idle', busy: false }, { pane: 'sB', reason: 'tab-closed', busy: true }, { pane: 'sC', reason: 'idle', busy: false }]);
  });
});

/** A fake side shell: the door types the line, the shell answers with a prompt; the probe tick follows. */
function world(opts: { shell?: boolean; held?: string } = {}) {
  const typed: string[] = [];
  const outputs = new Set<(data: string) => void>();
  const probes = new Set<(at: number) => void>();
  const saved: Array<[string, string]> = [];
  const attached: Array<[string, string]> = [];
  const created: string[] = [];
  const order: string[] = [];
  let probedAt = 0;
  let fg: string | undefined = 'shell';
  let rows: SideShellRow[] = opts.shell === false ? [] : [{ pane: 'side1', workspace: 'els-side', title: 'side-shell:eln1', state: 'idle', ptyId: 'h:side1', cwd: '/work', kind: 'shell' }];
  const emit = (data: string): void => { for (const cb of [...outputs]) cb(data); };
  const tick = (): void => { probedAt = Date.now(); for (const cb of [...probes]) cb(probedAt); };
  let screen = '[screen 40x5 cursor=(row 2, col 2, visible true)]\n% ls\nREADME.md  src\n% ';
  const ports: SideShellPorts = {
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-4 — a fast fake clock (the real numbers live in graphs/policies/els-side-shell.yaml)
    policy: { ...loadSideShellPolicy(), idleMs: 15, settleMs: 1, waitMaxMs: 2_000, startWaitMs: 500, outputMaxBytes: 4_096, readMaxLines: 400, cardTtlMs: 1_000, maxShells: 3, idleCloseMinutes: 240, ask },
    now: () => Date.now(),
    rows: () => rows,
    create: async (cwd, pair) => { created.push(`${cwd} · ${pair ?? 'shared'}`); rows = [...rows, { pane: 'side9', workspace: 'els-side', title: pair ? `side-shell:${pair}` : 'side-shell', state: 'idle', ptyId: 'h:side9', cwd, kind: 'shell' }]; setTimeout(() => { order.push('prompt'); emit('% '); }, 10); return 'side9'; },
    door: async ({ text, pane, classify }) => {
      const danger = classify ? classify(text) : classifySideShellLine(text, ask);
      if (danger.dangerous) return { ok: false, code: 'rejected', reason: danger.reason, message: `els do: deny, not sent (${danger.reason})` };
      typed.push(`${pane}:${text}\r`); order.push('typed');
      fg = 'other';
      setTimeout(() => { emit(`% ${text}\r\nREADME.md  src\r\n`); fg = 'shell'; setTimeout(() => { emit('% '); tick(); }, 5); }, 5);
      return { ok: true, exitCode: 0, message: '', danger: 'safe' };
    },
    interrupt: async (pane) => { typed.push(`${pane}:^C`); return { exitCode: 0, message: '' }; },
    screen: async () => screen,
    page: async () => '[screen 40x5 scrolled-back=0]\n',
    onOutput: (_pane, cb) => { outputs.add(cb); return { dispose: () => { outputs.delete(cb); } }; },
    onProbe: (cb) => { probes.add(cb); return { dispose: () => { probes.delete(cb); } }; },
    foreground: () => ({ ...(fg ? { kind: fg } : {}), probedAt }),
    save: (name, body) => { saved.push([name, body]); return `/state/artifacts/side-shell/${name}`; },
    attach: async (pane, paths) => { attached.push([pane, paths.join(',')]); return { ok: true, pane, title: 'chat', mode: 'path', bytes: 10, runtime: 'eln', inserted: `@${paths.join(' ')} ` }; },
    redact: (text) => text.replace(/sk-[A-Za-z0-9]+/g, '[redacted]'),
  };
  return { ports, typed, saved, attached, created, order, setScreen: (next: string) => { screen = next; }, busy: () => { fg = 'vim'; } };
}

const body = (result: { message: string }): Record<string, unknown> => JSON.parse(result.message) as Record<string, unknown>;
const eln = { human: false, pane: 'eln1', pair: 'eln1', cwd: '/work' };
const fresh = (): SideShellStates => new Map();

describe('serveSideShell over fake ports', () => {
  test('eln run ls → typed into the side shell as is → the output answers → capture attach puts ONE file into the eln input', async () => {
    const w = world();
    const state = fresh();
    const ran = body(await serveSideShell(w.ports, state, { op: 'side-shell', action: 'run', text: 'ls' }, eln));
    expect(w.typed).toEqual(['side1:ls\r']);
    expect(ran).toEqual({ ok: true, pane: 'side1', ptyId: 'h:side1', command: 'ls', running: false, output: 'README.md  src', ms: expect.any(Number), danger: 'safe' });
    const captured = await serveSideShell(w.ports, state, { op: 'side-shell', action: 'capture', text: '## Files\n\n- README.md\n- src', title: 'ls summary', attach: true }, eln);
    expect(captured.exitCode).toBe(0);
    expect(w.saved).toHaveLength(1);
    expect(w.saved[0]![0]).toMatch(/^\d{8}-\d{6}-ls-summary\.md$/);
    expect(w.saved[0]![1]).toContain('# ls summary\n\n- From: side shell · report · ');
    expect(w.saved[0]![1]).toContain('\n\n## Files\n\n- README.md\n- src\n');
    expect(w.attached).toEqual([['eln1', `/state/artifacts/side-shell/${w.saved[0]![0]}`]]);
    expect(body(captured)).toMatchObject({ ok: true, what: 'text', lastRun: 'ls', attached: { ok: true, pane: 'eln1' } });
  });
  test('a control character is never typed (what the door reads is what reaches the shell)', async () => {
    const w = world();
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'run', text: 'ls\u0015rm -rf /' }, eln))).toEqual({ ok: false, message: 'side shell run: control characters are not typed (the door reads exactly what is typed)' });
    expect(w.typed).toEqual([]);
  });
  test('a dangerous line is held by the door: nothing typed, the reason comes back', async () => {
    const w = world();
    const held = await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'run', text: 'rm -rf build' }, eln);
    expect(held.exitCode).toBe(1);
    expect(body(held)).toEqual({ ok: false, message: 'els do: deny, not sent (recursive rm)', code: 'rejected', reason: 'recursive rm' });
    expect(w.typed).toEqual([]);
  });
  test('no side shell yet (panel never opened or collapsed): run starts one in the eln tab folder, then types', async () => {
    const w = world({ shell: false });
    const ran = body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'run', text: 'ls' }, eln));
    expect(w.created).toEqual(['/work · eln1']);
    expect(w.typed).toEqual(['side9:ls\r']);
    expect(w.order).toEqual(['prompt', 'typed']);                 // the first line lands at the new shell's prompt
    expect(ran).toMatchObject({ ok: true, pane: 'side9', running: false });
    expect(body(await serveSideShell(world({ shell: false }).ports, fresh(), { op: 'side-shell', action: 'read' }, eln))).toEqual({ ok: false, message: 'the side shell is not running — SideShell run starts it (or ctrl+b T in els)' });
  });
  test('a busy shell (a program in the foreground) is never typed into', async () => {
    const w = world();
    w.busy();
    const refused = await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'run', text: 'ls' }, eln);
    expect(body(refused)).toEqual({ ok: false, message: 'the side shell is busy (vim in the foreground) — wait or stop first', running: true });
    expect(w.typed).toEqual([]);
  });
  test('read · cwd · stop · status', async () => {
    const w = world();
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-1 — read asks 10 lines; the screen holds 3
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'read', lines: 10 }, eln))).toEqual({ ok: true, pane: 'side1', ptyId: 'h:side1', cwd: '/work', busy: false, lines: 3, text: '% ls\nREADME.md  src\n%' });
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'cwd' }, eln))).toEqual({ ok: true, pane: 'side1', cwd: '/work' });
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'cwd', path: 'relative/dir' }, eln))).toEqual({ ok: false, message: 'side shell cwd: the folder must be an absolute path' });
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'stop' }, eln))).toEqual({ ok: true, pane: 'side1', sent: 'ctrl+c' });
    expect(w.typed).toEqual(['side1:^C']);
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'status' }, eln))).toEqual({ ok: true, exists: true, pane: 'side1', cwd: '/work', foreground: 'shell', busy: false });
  });
  test('a person (ctrl+b y): the last command block of the screen becomes the artifact, attached to the tab the person named', async () => {
    const w = world();
    w.setScreen('[screen 40x5 cursor=(row 4, col 2, visible true)]\n% git status\nclean\n% ls\nREADME.md  src  sk-abc123\n% ');
    const got = body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'capture', what: 'last', attach: true, pane: 'eln7' }, { human: true, pair: 'eln1' }));
    expect(got).toMatchObject({ ok: true, what: 'last', command: 'ls', attached: { ok: true, pane: 'eln7' } });
    expect(w.saved[0]![1]).toContain('- Command: `ls`\n\n```text\n% ls\nREADME.md  src  [redacted]\n```\n');
    expect(w.attached.map(([pane]) => pane)).toEqual(['eln7']);
  });
  test('an eln never attaches into another tab: its own pane is the target whatever it names', async () => {
    const w = world();
    await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'capture', text: 'x', attach: true, pane: 'other' }, eln);
    expect(w.attached.map(([pane]) => pane)).toEqual(['eln1']);
  });
  test('an unknown action and an empty selection say so', async () => {
    const w = world();
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'nope' as never }, eln))).toEqual({ ok: false, message: 'side shell: action must be status · run · read · wait · cwd · stop · capture · ensure · mission · need · secret · script · record · snapshot · diagnose' });
    expect(body(await serveSideShell(w.ports, fresh(), { op: 'side-shell', action: 'capture', what: 'selection', text: '  ' }, { human: true }))).toEqual({ ok: false, message: 'nothing is selected in the side shell' });
  });
  test('each eln tab drives its OWN shell: tab A\'s run never lands in tab B\'s shell; a person\'s named tab without a shell reads the shared one', async () => {
    const w = world();
    const states = fresh();
    await serveSideShell(w.ports, states, { op: 'side-shell', action: 'run', text: 'ls' }, eln);                       // tab eln1 → side1
    await serveSideShell(w.ports, states, { op: 'side-shell', action: 'run', text: 'pwd' }, { human: false, pane: 'eln2', pair: 'eln2', cwd: '/other' });
    expect(w.created).toEqual(['/other · eln2']);
    expect(w.typed).toEqual(['side1:ls\r', 'side9:pwd\r']);
    expect(body(await serveSideShell(w.ports, states, { op: 'side-shell', action: 'ensure' }, { human: false, pane: 'eln2', pair: 'eln2' }))).toEqual({ ok: true, pane: 'side9', created: false, cwd: '/other' });
  });
  test('the shell cap (policy max_shells) refuses a new shell with the reason', async () => {
    const w = world();
    const states = fresh();
    await serveSideShell(w.ports, states, { op: 'side-shell', action: 'ensure' }, { human: false, pane: 'eln2', pair: 'eln2' });
    await serveSideShell(w.ports, states, { op: 'side-shell', action: 'ensure' }, { human: false, pane: 'eln3', pair: 'eln3' });
    // 출처: 내부 문서 `ELN-INPUT-API` §4 — the world's policy allows 3 shells (side1 · eln2 · eln3); a fourth is refused
    expect(body(await serveSideShell(w.ports, states, { op: 'side-shell', action: 'ensure' }, { human: false, pane: 'eln4', pair: 'eln4' }))).toEqual({ ok: false, message: 'too many side shells (3) — close a tab or an idle shell first' });
  });
});
