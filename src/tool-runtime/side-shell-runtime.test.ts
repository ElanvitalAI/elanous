// ELS-SIDE-SHELL-PTY-LOOP — the SideShell tool's eln half: arguments → the els wire request (the model never names a pane),
// the server's JSON answer passed through, and the gate (no els socket → no tool). Literals only (rule 11).
import { expect, test } from 'bun:test';
import { buildSideShellTool, dispatchSideShell, runSideShell, sideShellRequest, sideShellTimeoutMs } from './side-shell-runtime.js';

test('arguments → the side-shell request: run / read / capture / cwd; a pane argument is never forwarded', () => {
  expect(sideShellRequest({ action: 'run', command: 'ls -la', pane: 'p9' })).toEqual({ op: 'side-shell', action: 'run', text: 'ls -la' });
  // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-1 — run/wait/read arguments pass through as given (the server caps them)
  expect(sideShellRequest({ action: 'run', command: 'sleep 40', wait: false, timeout_ms: 5000 })).toEqual({ op: 'side-shell', action: 'run', text: 'sleep 40', wait: false, timeoutMs: 5000 });
  // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-1 — read lines pass through (the server caps at read_max_lines)
  expect(sideShellRequest({ action: 'read', lines: '80' })).toEqual({ op: 'side-shell', action: 'read', lines: 80 });
  expect(sideShellRequest({ action: 'capture', text: '# Report', title: 'disk', attach: true, pane: 'other' })).toEqual({ op: 'side-shell', action: 'capture', text: '# Report', title: 'disk', attach: true });
  expect(sideShellRequest({ action: 'capture', what: 'selection', text: 'x' })).toEqual({ op: 'side-shell', action: 'capture', text: 'x' });
  expect(sideShellRequest({ action: 'cwd', path: '/srv/app' })).toEqual({ op: 'side-shell', action: 'cwd', path: '/srv/app' });
  expect(sideShellRequest({ action: 'delete' })).toBe('SideShell: unknown action "delete" — actions: run · read · wait · cwd · stop · status · capture · mission · need · secret · script · record · snapshot · diagnose');
  // PR3 (DESKTOP-PTY-INTEL-1): diagnose reads the last failed command block → reason + ONE next command (+ evidence when attach:true).
  expect(sideShellRequest({ action: 'diagnose', attach: true })).toEqual({ op: 'side-shell', action: 'diagnose', attach: true });
});

test('PR2 arguments → the wire: mission start/step/end · need · secret · script · record · snapshot (only each action\'s own fields)', () => {
  expect(sideShellRequest({ action: 'mission', sub: 'start', goal: 'Check README', steps: ['Clone', 'Read', 7], command: 'ignored' }))
    .toEqual({ op: 'side-shell', action: 'mission', sub: 'start', goal: 'Check README', steps: ['Clone', 'Read'] });
  expect(sideShellRequest({ action: 'mission', sub: 'step', index: 2, status: 'blocked', note: 'no tool' })).toEqual({ op: 'side-shell', action: 'mission', sub: 'step', index: 2, status: 'blocked', note: 'no tool' });
  expect(sideShellRequest({ action: 'mission', sub: 'end', summary: '## Done', attach: false })).toEqual({ op: 'side-shell', action: 'mission', sub: 'end', summary: '## Done', attach: false });
  expect(sideShellRequest({ action: 'need', command: 'rg' })).toEqual({ op: 'side-shell', action: 'need', name: 'rg' });
  expect(sideShellRequest({ action: 'secret', name: 'firecrawl-api-key', env: 'FC_KEY' })).toEqual({ op: 'side-shell', action: 'secret', name: 'firecrawl-api-key', env: 'FC_KEY' });
  expect(sideShellRequest({ action: 'script', sub: 'save', name: 'grab', body: 'ls', description: 'List' })).toEqual({ op: 'side-shell', action: 'script', sub: 'save', name: 'grab', body: 'ls', description: 'List' });
  expect(sideShellRequest({ action: 'record', sub: 'stop', name: 'x' })).toEqual({ op: 'side-shell', action: 'record', sub: 'stop' });
  expect(sideShellRequest({ action: 'snapshot', goal: 'x' })).toEqual({ op: 'side-shell', action: 'snapshot' });
});

test('the server answer comes back as is (tool and action named); a plain-text refusal stays a clean failure', async () => {
  const sent: Array<[Record<string, unknown>, number]> = [];
  const ok = await runSideShell({ action: 'run', command: 'ls' }, { socketPath: '/x.sock', send: async (request, timeoutMs) => { sent.push([request, timeoutMs]); return { exitCode: 0, message: JSON.stringify({ ok: true, output: 'README.md' }) }; } });
  expect(ok).toEqual({ tool: 'SideShell', action: 'run', ok: true, output: 'README.md' });
  expect(sent).toEqual([[{ op: 'side-shell', action: 'run', text: 'ls' }, 160_000]]);
  const refused = await runSideShell({ action: 'status' }, { socketPath: '/x.sock', send: async () => ({ exitCode: 1, message: 'els: side-shell denied — target is not owned by caller seat' }) });
  expect(refused).toEqual({ tool: 'SideShell', action: 'status', ok: false, message: 'els: side-shell denied — target is not owned by caller seat' });
});

test('client waits: run = card ttl + wait + 15 s; wait = wait + 15 s; the rest 30 s (graphs/policies/els-side-shell.yaml)', () => {
  expect([sideShellTimeoutMs('run'), sideShellTimeoutMs('wait'), sideShellTimeoutMs('read')]).toEqual([160_000, 40_000, 30_000]);
  // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-7 (graphs/policies/els-side-shell.yaml) — secret = run · mission = run + record.render_wait_ms · record = render + 15 s · need = check_timeout_ms + 15 s
  expect([sideShellTimeoutMs('secret'), sideShellTimeoutMs('mission'), sideShellTimeoutMs('record'), sideShellTimeoutMs('need'), sideShellTimeoutMs('script')]).toEqual([160_000, 180_000, 35_000, 23_000, 30_000]);
});

test('outside els (no ELANOUS_ELS_SOCKET) the tool says so and touches nothing', async () => {
  const saved = process.env.ELANOUS_ELS_SOCKET;
  delete process.env.ELANOUS_ELS_SOCKET;
  try { expect(JSON.parse(await dispatchSideShell({ action: 'status' }))).toEqual({ tool: 'SideShell', ok: false, message: 'SideShell: ELANOUS_ELS_SOCKET is not set — the tool works only inside els.' }); }
  finally { if (saved !== undefined) process.env.ELANOUS_ELS_SOCKET = saved; }
});

test('the spec: name, actions and the one required argument; «붙여줘» maps to capture with attach (live 12-02 scene 1)', () => {
  const spec = buildSideShellTool();
  expect(spec.description).toContain('붙여줘 · 첨부해줘 · 넣어줘 · 붙여넣어줘');
  expect(spec.description).toContain('a summary written only in your reply is NOT attached');
  expect(spec.description).toContain('오른쪽 셸 · 사이드 셸 · 패널');
  expect(spec.name).toBe('SideShell');
  expect((spec.parameters as { required: string[] }).required).toEqual(['action']);
  expect(((spec.parameters as { properties: { action: { enum: string[] } } }).properties.action.enum)).toEqual(['run', 'read', 'wait', 'cwd', 'stop', 'status', 'capture', 'mission', 'need', 'secret', 'script', 'record', 'snapshot', 'diagnose']);
  // PR2: the loop in one paragraph — mission → plan → need → run → script → record → end attaches.
  expect(spec.description).toContain('MISSIONS (a goal worked in this shell): mission sub:"start"');
  expect(spec.description).toContain('git clone --depth 1 into the mission folder');
  expect(spec.description).toContain('mission sub:"end" (summary) attaches the summary and the recording to this tab in one go.');
});
