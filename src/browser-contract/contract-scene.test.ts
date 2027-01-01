// ELANOUS-BROWSER-ONE-CONTRACT scene — real loopback servers stand in for the desktop app's browser bridge and the companion
// hub (the same HTTP doors the real app and hub open), discovered from files in a temp home exactly like production.
// ego lite is a visit driver port. The router, the tool runtimes, the HTTP calls and the friction ledger are the real ones.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserContract, parseContractPolicy, type ContractPorts, type VisitDriverPort } from './contract.js';
import { BROWSER_CONTRACT_RUNTIMES, liveContractPorts, setBrowserContract } from '../tool-runtime/browser-contract-runtimes.js';
import { runBrowserSteps } from '../tool-runtime/browser-steps.js';
import { setCompanionToolDeps } from '../tool-runtime/companion-browser-runtimes.js';
import { setDesktopBrowserDeps } from '../tool-runtime/desktop-browser-runtimes.js';
import { parseCompanionPolicy } from '../browser-companion/protocol.js';

type Call = { door: 'desktop' | 'companion'; action: string; body: Record<string, unknown> };

const policy = parseContractPolicy();
let home = '';
let calls: Call[] = [];
let desktopUp = true;
let desktopFails = false;
let desktopNoPage = false;
let shared: Array<{ id: number; url: string; title: string; active: boolean }> = [];
let companionUrl = 'https://bank.example.kr/account';
let servers: Array<{ stop(force?: boolean): void }> = [];

function serve(door: 'desktop' | 'companion', handler: (action: string, body: Record<string, unknown>) => Record<string, unknown>) {
  const s = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const auth = req.headers.get('authorization');
      if (auth !== `Bearer tok-${door}`) return new Response('{"ok":false,"code":"unauthorized"}', { status: 401 });
      const action = new URL(req.url).pathname.split('/').pop()!;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      calls.push({ door, action, body });
      return Response.json(handler(action, body));
    },
  });
  servers.push(s as never);
  return s.port ?? 0;
}

function writeDiscovery(): void {
  const desk = join(home, '.elanous', 'desktop');
  rmSync(desk, { recursive: true, force: true });
  mkdirSync(desk, { recursive: true });
  if (desktopUp) writeFileSync(join(desk, 'browser-bridge.json'), JSON.stringify({ port: desktopPort, token: 'tok-desktop', pid: process.pid }));
}

let desktopPort = 0;
let companionPort = 0;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'eln-contract-'));
  desktopPort = serve('desktop', (action, body) => {
    if (desktopFails) return { ok: false, code: 'failed', error: 'renderer crashed' };
    if (desktopNoPage && action === 'snapshot') return { ok: false, code: 'no-page', output: 'No page is open in this tab yet.' };
    if (action === 'import') return { ok: true, host: 'bank.example.kr', label: 'Google Chrome', profile: 'elanoustest', imported: 3, domains: ['bank.example.kr'] };
    if (action === 'open') return { ok: true, url: body.url, title: 'Opened in Elanous' };
    if (action === 'type' && body.selector === '#pw') return { ok: false, code: 'refused', output: 'password fields are typed by the person — use desktop_browser_handoff' };
    if (action === 'state') return { ok: true, open: true, url: 'https://shop.example.com/cart', title: 'Cart' };
    return { ok: true, url: 'https://shop.example.com/cart', title: 'Cart', clicked: body.selector, snapshot: 'button "Pay"' };
  });
  companionPort = serve('companion', (action, body) => {
    if (action === 'state') return { ok: true, paired: true, browser: 'Chrome', shared };
    if (action === 'navigate') { companionUrl = String(body.url); shared = shared.map((t) => (t.active ? { ...t, url: companionUrl } : t)); return { ok: true, tabId: 7, url: body.url, title: 'Your tab' }; }
    return { ok: true, tabId: 7, url: companionUrl, title: 'Your tab', clicked: body.selector };
  });
  const comp = join(home, '.elanous', 'companion');
  mkdirSync(comp, { recursive: true });
  writeFileSync(join(comp, parseCompanionPolicy().hub.discoveryFile), JSON.stringify({ port: companionPort, token: 'tok-companion' }));
  setDesktopBrowserDeps({ home: () => home, screenshotDir: () => join(home, 'shots') });
  setCompanionToolDeps({ home: () => home, screenshotDir: () => join(home, 'shots') });
});

afterAll(() => {
  for (const s of servers) s.stop(true);
  setDesktopBrowserDeps(null);
  setCompanionToolDeps(null);
  setBrowserContract(null);
  rmSync(home, { recursive: true, force: true });
});

afterEach(() => {
  calls = [];
  desktopUp = true;
  desktopFails = false;
  desktopNoPage = false;
  shared = [{ id: 7, url: 'https://bank.example.kr/account', title: 'My bank', active: true }];
});

function contract(opts: { ego?: boolean; now?: () => number } = {}): { c: BrowserContract; visits: string[]; configDir: string } {
  writeDiscovery();
  const visits: string[] = [];
  const configDir = mkdtempSync(join(tmpdir(), 'eln-contract-cfg-'));
  const ego: VisitDriverPort = {
    probe: async () => opts.ego === false ? { ok: false, code: 'unavailable', reason: 'ego-browser is not installed' } : { ok: true },
    visit: async (req) => { visits.push(req.url); writeFileSync(req.screenshotPath, 'png'); return { url: req.url, title: 'Example Domain', text: 'Example Domain body', screenshotPath: req.screenshotPath, session: { provider: 'ego-lite', isolation: 'machine', ownership: 'agent' } }; },
  };
  const aside: VisitDriverPort = { probe: async () => ({ ok: false, code: 'refused', reason: 'Aside needs an explicitly chosen browser profile' }), visit: async () => { throw new Error('never'); } };
  const ports: ContractPorts = {
    ...liveContractPorts(),
    visitDriver: async (p) => (p === 'ego-lite' ? ego : p === 'aside' ? aside : null),
    shotPath: (b) => join(configDir, `${b}.png`),
    configDir: () => configDir,
    ...(opts.now ? { now: opts.now } : {}),
  };
  const c = new BrowserContract(policy, ports);
  setBrowserContract(c);
  return { c, visits, configDir };
}

const tool = (id: string) => BROWSER_CONTRACT_RUNTIMES.find((r) => r.id === id)!;
const friction = (dir: string) => { try { return readFileSync(join(dir, 'browser-contract', 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

describe('policy', () => {
  test('bodies, needs and numbers come from graphs/policies/browser-contract.yaml', () => {
    expect(Object.keys(policy.bodies)).toEqual(['desktop', 'companion', 'ego-lite', 'aside']);
    expect(policy.needs['signed-in']!.order).toEqual(['companion', 'desktop', 'aside']);
    expect(policy.needs.apart!.order).toEqual(['desktop', 'ego-lite']);
    expect(policy.defaultNeed).toBe('any');
    expect(policy.demote).toEqual({ failures: 2, windowMs: 600000 });
    expect(policy.stepsMax).toBe(12);
  });
  test('an order naming an unknown body is refused at load', () => {
    expect(() => parseContractPolicy({ bodies: {}, needs: { any: { help: 'x', order: ['nope'] } }, default_need: 'any' })).toThrow('unknown body nope');
  });
  test('the four tools are declared with English specs', () => {
    expect(BROWSER_CONTRACT_RUNTIMES.map((r) => r.id)).toEqual(['browser_bodies', 'browser_act', 'browser_move', 'browser_steps']);
    expect(tool('browser_act').spec.description).toContain("Use the person's sign-in for this site");
    expect(tool('browser_steps').spec.description).toContain('ONE call');
  });
});

describe('scene: one contract, the router picks the body', () => {
  test('browser_bodies says what answers and which body each need picks, with the reason', async () => {
    contract();
    const out = await tool('browser_bodies').run({}, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out.bodies.desktop).toEqual({ ok: true });
    expect(out.bodies.companion).toEqual({ ok: true });
    expect(out.bodies.aside).toMatchObject({ ok: false, code: 'refused' });
    expect(out.picks['signed-in'].body).toBe('companion');
    expect(out.picks.apart.body).toBe('desktop');
    expect(out.picks.any.body).toBe('desktop');
    expect(out.output).toContain('need signed-in: companion');
  });

  test('signed-in → the person\'s own browser; the next click stays on that page', async () => {
    contract();
    const opened = await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank.example.kr/transfers' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(opened).toMatchObject({ ok: true, body: 'companion', url: 'https://bank.example.kr/transfers' });
    expect(opened.why).toContain("Use the person's sign-in for this site → Your browser (Elanous extension)");
    expect(opened.output).toStartWith('[Your browser (Elanous extension)] opened https://bank.example.kr/transfers');
    const clicked = await tool('browser_act').run({ action: 'click', selector: '#history' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(clicked).toMatchObject({ ok: true, body: 'companion' });
    expect(clicked.why).toContain('the current page is in Your browser');
    expect(calls.filter((c) => c.door === 'desktop')).toEqual([]);
  });

  test('no shared tab → signed-in falls to the desktop, which brings that one sign-in over first; friction is written', async () => {
    shared = [];
    const { configDir } = contract();
    const out = await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank.example.kr/transfers' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: true, body: 'desktop', sessionImport: { ok: true, imported: 3 } });
    expect(out.why).toContain("after companion: no tab is shared from the person's browser");
    expect(calls.filter((c) => c.door === 'desktop').map((c) => c.action)).toEqual(['import', 'open']);
    expect(calls.find((c) => c.action === 'import')!.body).toEqual({ url: 'https://bank.example.kr/transfers' });
    expect(friction(configDir)).toEqual([expect.objectContaining({ body: 'companion', action: 'open', code: 'not-shared' })]);
  });

  test('apart with the desktop closed → ego lite visits; a click there is a missing feature and says what to do', async () => {
    desktopUp = false;
    const { visits } = contract();
    const out = await tool('browser_act').run({ action: 'open', need: 'apart', url: 'https://example.com' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: true, body: 'ego-lite', title: 'Example Domain', session: { isolation: 'machine' } });
    expect(visits).toEqual(['https://example.com']);
    expect(out.why).toContain('after desktop: Elanous desktop browser is not running');
    const click = await tool('browser_act').run({ action: 'click', selector: 'a' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(click).toMatchObject({ ok: false, code: 'no-body' });
    expect(click.output).toBe('No browser can take this step right now (ego lite: ego lite cannot click).');
  });

  test('a refused password field is an answer, never retried on another body', async () => {
    contract();
    await tool('browser_act').run({ action: 'open', url: 'https://shop.example.com/cart' }, { surface: 'mcp' } as never);
    const out = await tool('browser_act').run({ action: 'type', selector: '#pw', text: 'x' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'refused', body: 'desktop' });
    expect(calls.filter((c) => c.door === 'companion' && c.action === 'type')).toEqual([]);
  });

  test('an empty desktop tab is a no-page answer, never a reason to try another browser', async () => {
    desktopNoPage = true;
    contract();
    const out = await tool('browser_act').run({ action: 'snapshot', body: 'desktop' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'no-page', body: 'desktop' });
    expect(calls.filter((call) => call.door === 'companion')).toEqual([]);
  });

  test('a body that keeps failing is demoted to the end of the order until the window passes', async () => {
    let t = 1_000_000;
    const { configDir } = contract({ now: () => t });
    desktopFails = true;
    for (let i = 0; i < 2; i += 1) {
      const out = await tool('browser_act').run({ action: 'open', url: 'https://example.com', body: 'desktop' }, { surface: 'mcp' } as never) as Record<string, any>;
      expect(out.ok).toBe(false);
    }
    calls = [];
    const out = await tool('browser_act').run({ action: 'open', url: 'https://example.com' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: true, body: 'companion' });
    expect(out.why).toContain('demoted after failures: desktop');
    expect(calls.map((c) => c.door)).toEqual(['companion', 'companion']);
    expect(friction(configDir).filter((r) => r.body === 'desktop' && r.code === 'failed').length).toBe(2);
    t += policy.demote.windowMs + 1;
    desktopFails = false;
    const back = await tool('browser_act').run({ action: 'open', url: 'https://example.com' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(back.body).toBe('desktop');
  });

  test('Continue in Elanous moves the person\'s page to the desktop with that sign-in; and back to their browser', async () => {
    contract();
    await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank.example.kr/statements' }, { surface: 'mcp' } as never);
    calls = [];
    const moved = await tool('browser_move').run({ to: 'desktop' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(moved).toMatchObject({ ok: true, body: 'desktop', moved: 'desktop' });
    expect(moved.output).toStartWith('Continued in Elanous:');
    expect(calls.map((c) => `${c.door}:${c.action}`)).toEqual(['companion:state', 'desktop:import', 'desktop:open']);
    expect(calls.at(-1)!.body).toEqual({ url: 'https://bank.example.kr/statements' });
    const back = await tool('browser_move').run({ to: 'companion', url: 'https://gov.example.kr/cert' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(back).toMatchObject({ ok: true, body: 'companion', moved: 'companion' });
    expect(back.output).toStartWith('Moved to your browser:');
  });

  test('nothing can take the step → one sentence telling the person what to open, pair or share', async () => {
    desktopUp = false;
    shared = [];
    contract({ ego: false });
    const out = await tool('browser_act').run({ action: 'open', url: 'https://example.com' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'no-body' });
    expect(out.tried.map((t: { body: string; code: string }) => `${t.body}:${t.code}`)).toEqual(['desktop:not-running', 'companion:not-shared', 'ego-lite:unavailable', 'aside:refused']);
    expect(out.output).toContain('Ask the person to open the Elanous desktop app, or press «Share this tab» in the Elanous side panel, then retry.');
  });

  test('bad requests say what is allowed', async () => {
    contract();
    expect(await tool('browser_act').run({ action: 'fly' }, { surface: 'mcp' } as never)).toMatchObject({ ok: false, code: 'bad-request' });
    expect(await tool('browser_act').run({ action: 'open', need: 'fast' }, { surface: 'mcp' } as never)).toMatchObject({ ok: false, code: 'bad-request', output: 'unknown need fast — use one of signed-in, apart, any' });
    expect(await tool('browser_move').run({ to: 'mars' }, { surface: 'mcp' } as never)).toMatchObject({ ok: false, code: 'bad-request' });
  });

  test('two jobs moved for the same reason are displayed as one line with count two; unmoved and malformed rows are ignored', async () => {
    shared = [];
    const { configDir } = contract();
    await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank-1.example.kr' }, { surface: 'mcp' } as never);
    await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank-2.example.kr' }, { surface: 'mcp' } as never);
    // An unmoved failure (no-body) must not appear in moved lines.
    desktopFails = true;
    await tool('browser_act').run({ action: 'open', need: 'signed-in', url: 'https://bank-3.example.kr' }, { surface: 'mcp' } as never);
    // A truncated line in friction.jsonl must not crash or inflate counts.
    const { appendFileSync } = await import('node:fs');
    appendFileSync(join(configDir, 'browser-contract', 'friction.jsonl'), '{"body":"companion","movedTo":\n');
    const out = await tool('browser_bodies').run({}, { surface: 'mcp' } as never) as Record<string, any>;
    const movedLines = String(out.output).split('\n').filter((line) => line.startsWith('moved:'));
    expect(movedLines).toEqual(["moved: no tab is shared from the person's browser (2)"]);
    expect(out.movements).toEqual([{ reason: "no tab is shared from the person's browser", count: 2 }]);
  });

  test('a failed click or form submit on a ready body is never retried on another body', async () => {
    contract();
    desktopFails = true;
    const typed = await tool('browser_act').run({ action: 'type', need: 'any', selector: '#note', text: 'order', submit: true }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(typed).toMatchObject({ ok: false, code: 'failed', body: 'desktop' });
    expect(calls.filter((c) => c.door === 'companion' && c.action === 'type')).toEqual([]);
    const clicked = await tool('browser_act').run({ action: 'click', need: 'any', selector: '#send' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(clicked).toMatchObject({ ok: false, code: 'failed', body: 'desktop' });
    expect(calls.filter((c) => c.door === 'companion' && c.action === 'click')).toEqual([]);
  });
});

describe('scene: browser_steps — the chat sends the steps it knows in one call', () => {
  test('the configured step limit is enforced before any action runs', async () => {
    let ran = false;
    const out = await runBrowserSteps({ policy: { stepsMax: 1 } as any, act: async () => { ran = true; return { ok: true }; } }, [{ action: 'state' }, { action: 'state' }]);
    expect(out).toMatchObject({ ok: false, code: 'bad-request' });
    expect(String(out.output)).toContain('longer than 1');
    expect(ran).toBe(false);
  });
  test('open → wait → snapshot runs in ONE call; the snapshot reads the page the open made', async () => {
    contract();
    const out = await tool('browser_steps').run({ steps: [
      { action: 'open', url: 'https://shop.example.com/cart' },
      { action: 'wait' },
      { action: 'snapshot', goal: 'total' },
    ] }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: true, ran: 3 });
    expect(out.results.map((r: { action: string }) => r.action)).toEqual(['open', 'wait', 'snapshot']);
    // C1: wait runs after open, and the snapshot stays on the page the open made (sticky), all inside one call.
    expect(out.results[0]!.why).toStartWith('Any browser that can do it → Elanous desktop browser');
    expect(out.results[1]!.why).toContain('the current page is in Elanous desktop browser');
    expect(out.results[2]!.why).toContain('the current page is in Elanous desktop browser');
    expect(calls.filter((c) => c.door === 'desktop').map((c) => c.action)).toEqual(['open', 'wait', 'snapshot']);
  });

  test('a bare wait is sent as a stable page wait, not as a missing selector', async () => {
    contract();
    const out = await tool('browser_act').run({ action: 'wait', body: 'desktop' }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: true, body: 'desktop' });
    expect(calls.filter((c) => c.action === 'wait').map((c) => c.body.condition)).toEqual(['stable']);
  });

  test('a refusal stops the list at that step and the answer echoes it verbatim (C2·C3)', async () => {
    contract();
    const out = await tool('browser_steps').run({ steps: [
      { action: 'open', url: 'https://shop.example.com/cart' },
      { action: 'type', selector: '#pw', text: 'hunter2' },
      { action: 'snapshot', goal: 'total' },
    ] }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'refused', step: 2 });
    expect(out.where).toBe('step 2 (type) failed: password fields are typed by the person — use desktop_browser_handoff');
    // The refusal is echoed verbatim in the answer the chat sees.
    expect(out.output).toBe(out.where);
    // The list never walked past the refusal: no third step hit any door.
    expect(calls.filter((c) => c.action === 'snapshot')).toEqual([]);
    expect(out.results.length).toBe(2);
  });

  test('empty steps and unknown step actions are refused before any door is touched', async () => {
    contract();
    const empty = await tool('browser_steps').run({ steps: [] }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(empty).toMatchObject({ ok: false, code: 'bad-request' });
    expect(String(empty.output)).toContain('non-empty');
    const handoff = await tool('browser_steps').run({ steps: [
      { action: 'open', url: 'https://example.com' },
      { action: 'handoff', reason: 'login', prompt: 'type the password' },
    ] }, { surface: 'mcp' } as never) as Record<string, any>;
    // STOP-ASK-CONTINUE: a handoff step never sits in a list — the person answers in a new call.
    expect(handoff).toMatchObject({ ok: false, code: 'bad-request' });
    expect(String(handoff.output)).toContain('cannot sit in a list');
    expect(calls.filter((c) => c.action === 'open')).toEqual([]);
  });

  test('over the policy limit → refused, the chat re-sends the rest in another call', async () => {
    contract();
    const steps = Array.from({ length: 13 }, (_, i) => ({ action: 'state' as const, goal: `n${i}` }));
    const out = await tool('browser_steps').run({ steps }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'bad-request' });
    expect(String(out.output)).toContain('longer than 12');
    expect(calls).toEqual([]);
  });

  test('handoff/consent steps do not sit in a list — the person answers in a new call (STOP-ASK-CONTINUE)', async () => {
    contract();
    const out = await tool('browser_steps').run({ steps: [
      { action: 'open', url: 'https://example.com' },
      { action: 'handoff', reason: 'login', prompt: 'type the password' },
    ] }, { surface: 'mcp' } as never) as Record<string, any>;
    expect(out).toMatchObject({ ok: false, code: 'bad-request' });
    expect(String(out.output)).toContain('cannot sit in a list');
    expect(calls.filter((c) => c.action === 'open')).toEqual([]);
  });
});
