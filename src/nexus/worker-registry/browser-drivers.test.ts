// BROWSER-WORKER-ASIDE-EGO — the four browser drivers over a fake process/bridge/fetch seam: the exact command each one
// runs, how its printed result becomes visit facts, and how each failure becomes a typed code. Aside never runs without
// an explicitly chosen profile (the person's default profile is never driven).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asideVisitScript,
  createAsideDriver,
  createCloudHttpDriver,
  createDesktopBridgeDriver,
  createEgoLiteDriver,
  egoVisitScript,
  parseMarkedResult,
  type ExecFn,
  type ExecResult,
} from './browser-drivers.js';
import type { VisitDriverPort } from '../../browser-contract/contract.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = mkdtempSync(join(tmpdir(), 'bwd-')); dirs.push(d); return d; }

function fakeExec(result: Partial<ExecResult>) {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const exec: ExecFn = async (command, args) => { calls.push({ command, args }); return { stdout: '', stderr: '', exitCode: 0, timedOut: false, ...result }; };
  return { exec, calls };
}
const mark = (o: unknown) => `noise\nELANOUS_BROWSER_RESULT ${JSON.stringify(o)}\n`;
const req = (dir: string) => ({ url: 'http://127.0.0.1:9/page', goal: 'read it', screenshotPath: join(dir, 'shots', 'a.png'), timeoutMs: 1000, textMaxChars: 100 });

test('parseMarkedResult takes the last marked line only', () => {
  expect(parseMarkedResult('x\nELANOUS_BROWSER_RESULT {"a":1}\nELANOUS_BROWSER_RESULT {"a":2}\n')).toEqual({ a: 2 });
  expect(parseMarkedResult('no marker')).toBeNull();
  expect(parseMarkedResult('ELANOUS_BROWSER_RESULT {broken')).toBeNull();
});

describe('ego lite driver', () => {
  test('runs `ego-browser nodejs -e` with an agent-owned TaskSpace script and returns session facts', async () => {
    const dir = tmp();
    const f = fakeExec({ stdout: mark({ ok: true, url: 'http://127.0.0.1:9/page', title: 'T', text: 'body', shot: '/x.png', spaceId: 3, ownership: 'agent', foreignTabs: 0 }) });
    const d = createEgoLiteDriver({ provider: 'ego-lite', command: 'ego-browser', exec: f.exec, which: () => '/bin/ego-browser' });
    expect(await d.probe()).toEqual({ ok: true });
    const res = await d.visit(req(dir));
    expect(f.calls[0]!.command).toBe('ego-browser');
    expect(f.calls[0]!.args.slice(0, 2)).toEqual(['nodejs', '-e']);
    const script = f.calls[0]!.args[2]!;
    expect(script).toContain('"url":"http://127.0.0.1:9/page"');
    expect(script).toContain('taskSpace(');
    expect(script).toContain('task.finish({ keep: [] })');
    expect(res).toEqual({ url: 'http://127.0.0.1:9/page', title: 'T', text: 'body', screenshotPath: '/x.png', session: { provider: 'ego-lite', isolation: 'machine', profile: null, ownership: 'agent', foreignTabs: 0 } });
    expect(existsSync(join(dir, 'shots'))).toBe(true);
  });
  test('reads the result from stderr too (ego lite prints console output there when stdout is not a terminal)', async () => {
    const f = fakeExec({ stderr: mark({ ok: true, url: 'u', title: 'T', text: 'x', shot: '/s.png', ownership: 'agent', foreignTabs: 0 }) });
    const res = await createEgoLiteDriver({ provider: 'ego-lite', command: 'ego-browser', exec: f.exec, which: () => 'x' }).visit(req(tmp()));
    expect(res.title).toBe('T');
  });
  test('failures become typed codes', async () => {
    const dir = tmp();
    const run = async (r: Partial<ExecResult>) => createEgoLiteDriver({ provider: 'ego-lite', command: 'ego-browser', exec: fakeExec(r).exec, which: () => 'x' }).visit(req(dir)).then(() => 'ok', (e) => e.code);
    expect(await run({ stdout: mark({ ok: false, stage: 'read', error: 'boom' }), exitCode: 1 })).toBe('read-failed');
    expect(await run({ stdout: mark({ ok: false, stage: 'screenshot', error: 'boom' }), exitCode: 1 })).toBe('screenshot-failed');
    expect(await run({ exitCode: 127, stderr: 'ENOENT' })).toBe('unavailable');
    expect(await run({ exitCode: null, timedOut: true })).toBe('timeout');
    expect(await run({ exitCode: 0 })).toBe('read-failed');
    expect(await createEgoLiteDriver({ provider: 'ego-lite', command: 'ego-browser', which: () => null }).probe()).toEqual({ ok: false, code: 'unavailable', reason: 'ego-browser is not installed on this machine' });
  });
  test('script inlines inputs (ego scripts do not inherit the shell env)', () => {
    const s = egoVisitScript({ url: 'https://a.test/"x', goal: 'g', screenshotPath: '/s.png', textMaxChars: 5 });
    expect(s).toContain(JSON.stringify('https://a.test/"x'));
  });
});

describe('Aside driver', () => {
  test('browser drivers satisfy the browser contract visit port', () => {
    const driver = createAsideDriver({ provider: 'aside', command: 'aside', profile: 'work', account: null, exec: fakeExec({}).exec, which: () => '/bin/aside' });
    const visitDriver: VisitDriverPort = driver;
    expect(visitDriver).toBe(driver);
  });

  test('without an explicit profile it refuses and never starts Aside', async () => {
    const f = fakeExec({});
    const d = createAsideDriver({ provider: 'aside', command: 'aside', profile: null, account: null, exec: f.exec, which: () => '/bin/aside' });
    expect(await d.probe()).toEqual({ ok: false, code: 'refused', reason: 'Aside needs an explicitly chosen browser profile (the default profile is never driven)' });
    expect(await d.visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe('refused');
    expect(f.calls.length).toBe(0);
  });
  test('with a profile it runs `aside repl --account --profile <script>` and writes the screenshot', async () => {
    const dir = tmp();
    const f = fakeExec({ stdout: mark({ ok: true, url: 'http://127.0.0.1:9/page', title: 'T', text: 'body', shotB64: PNG_1PX }) });
    const d = createAsideDriver({ provider: 'aside', command: 'aside', profile: 'prof-test', account: 'u1', exec: f.exec, which: () => 'x' });
    const res = await d.visit(req(dir));
    expect(f.calls[0]!.args.slice(0, 5)).toEqual(['repl', '--account', 'u1', '--profile', 'prof-test']);
    expect(f.calls[0]!.args[5]).toContain('openTab(');
    expect(res.session).toEqual({ provider: 'aside', isolation: 'human', profile: 'prof-test', ownership: 'agent-tab', foreignTabs: null });
    expect(existsSync(res.screenshotPath!)).toBe(true);
  });
  test('a failed or timed-out Aside process cannot turn a printed result into success', async () => {
    for (const [exitCode, timedOut, code] of [[1, false, 'provider-error'], [null, true, 'timeout'], [null, false, 'provider-error']] as const) {
      const f = fakeExec({ exitCode, timedOut, stdout: mark({ ok: true, url: 'https://a.test/', title: 'T', text: 'body', shotB64: PNG_1PX }) });
      const d = createAsideDriver({ provider: 'aside', command: 'aside', profile: 'p', account: null, exec: f.exec, which: () => 'x' });
      expect(await d.visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe(code);
    }
  });
  test('a success line cannot hide a timed out or failed Aside process', async () => {
    const success = mark({ ok: true, url: 'https://example.test/', title: 'T', text: 'body', shotB64: PNG_1PX });
    for (const [result, code] of [[{ stdout: success, exitCode: null, timedOut: true }, 'timeout'], [{ stdout: success, exitCode: 1 }, 'provider-error']] as const) {
      const d = createAsideDriver({ provider: 'aside', command: 'aside', profile: 'p', account: null, exec: fakeExec(result).exec, which: () => 'x' });
      expect(await d.visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe(code);
    }
  });
  test('an old Aside CLI without profile selection is a missing feature', async () => {
    const f = fakeExec({ exitCode: 1, stderr: "error: unknown option '--profile'" });
    const d = createAsideDriver({ provider: 'aside', command: 'aside', profile: 'p', account: null, exec: f.exec, which: () => 'x' });
    expect(await d.visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe('missing-feature');
    expect(asideVisitScript({ url: 'https://a.test', textMaxChars: 9 })).toContain('closeTab(');
  });
});

describe('desktop built-in browser driver', () => {
  test('bridge absent → unavailable; present → open · snapshot · screenshot · state through the agent tab', async () => {
    const dir = tmp();
    const calls: string[] = [];
    const absent = createDesktopBridgeDriver({ provider: 'desktop', seam: { present: () => false, call: async () => ({}) } });
    expect((await absent.probe()).ok).toBe(false);
    const d = createDesktopBridgeDriver({
      provider: 'desktop',
      seam: {
        present: () => true,
        call: async (action) => {
          calls.push(action);
          if (action === 'desktop_browser_open') return { ok: true, url: 'http://127.0.0.1:9/page', title: 'T' };
          if (action === 'desktop_browser_snapshot') return { ok: true, snapshot: 'heading "Hello"', url: 'http://127.0.0.1:9/page', title: 'T' };
          if (action === 'desktop_browser_screenshot') return { ok: true, dataB64: PNG_1PX };
          return { ok: true, agentTab: true };
        },
      },
    });
    const res = await d.visit(req(dir));
    expect(calls).toEqual(['desktop_browser_open', 'desktop_browser_snapshot', 'desktop_browser_screenshot', 'desktop_browser_state']);
    expect(res.text).toBe('heading "Hello"');
    expect(res.session.ownership).toBe('agent-tab');
    expect(existsSync(res.screenshotPath!)).toBe(true);
  });
  test('a handed-off agent tab is refused, a closed app is unavailable', async () => {
    const mk = (body: Record<string, unknown>) => createDesktopBridgeDriver({ provider: 'desktop', seam: { present: () => true, call: async () => body } });
    expect(await mk({ ok: false, code: 'handed-off', error: 'person' }).visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe('refused');
    expect(await mk({ ok: false, code: 'desktop-not-running' }).visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe('unavailable');
  });
});

describe('cloud overflow driver', () => {
  test('no endpoint → empty slot; provider failure and timeout are typed', async () => {
    expect((await createCloudHttpDriver({ provider: 'cloud', endpoint: null, token: null, pollMs: 1 }).probe()).ok).toBe(false);
    const failing = createCloudHttpDriver({
      provider: 'cloud', endpoint: 'http://p.test', token: null, pollMs: 1,
      fetchImpl: async (url) => (url.endsWith('/v1/tasks') ? Response.json({ id: 'z' }) : Response.json({ status: 'failed', error: 'blocked' })),
    });
    expect(await failing.visit(req(tmp())).then(() => 'ok', (e) => e.code)).toBe('provider-error');
    const stuck = createCloudHttpDriver({
      provider: 'cloud', endpoint: 'http://p.test', token: null, pollMs: 1,
      fetchImpl: async (url) => (url.endsWith('/v1/tasks') ? Response.json({ id: 'z' }) : Response.json({ status: 'running' })),
    });
    expect(await stuck.visit({ ...req(tmp()), timeoutMs: 20 }).then(() => 'ok', (e) => e.code)).toBe('timeout');
  });
});
