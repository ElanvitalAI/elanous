// ELANOUS-BROWSER-WORLD-BRIDGE ⊕ STEP-RECEIPTS — scenes over the real engine (src/browser-world) with fake ports (no daemon, no
// LLM): every consent mode, step cards answered from another surface, receipts, promotion checked by the REAL graph runner
// parser, the daemon MCP wire (JSON and SSE), the shared panel component (one file, three bodies), and the companion hub ⇄
// extension core over a real WebSocket calling a verb from the side panel. Literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemonMcpPorts, listedName, rpcFromBody, toolRunFromRpc, WorldBridge, type ToolRun, type WorldPorts } from './bridge';
import { contextValues, drawerSplit, fillTemplate, parseWorldPolicy, splitArgv } from './policy';
import { parseStepCardTap, promotedGraphYaml, stepCardView } from './receipts';
import { validateGraphYaml } from './validate-graph';
import { CompanionHub } from '../browser-companion/hub';

const policy = parseWorldPolicy();
const NOW = new Date('2026-12-04T08:00:00.000Z');

function fakePorts(tools: string[] | null = ['memory_recall', 'SkillExec', 'elanous_task_submit']) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const cli: Array<{ argv: string[]; detach: boolean }> = [];
  const local: string[][] = [];
  const brains: string[] = [];
  const ports: WorldPorts = {
    listTools: async () => tools,
    callTool: async (tool, args): Promise<ToolRun> => { calls.push({ tool, args }); return { ok: true, text: `${tool} answered` }; },
    runCli: async (argv, detach) => { cli.push({ argv: [...argv], detach }); return { ok: true, text: 'Started (pid 4242)' }; },
    runLocal: async (argv) => { local.push([...argv]); return { ok: true, text: 'hello' }; },
    chooseBrain: async (role) => { brains.push(role); return { id: 'claude-acp', model: 'claude-opus', why: 'subscription window cold' }; },
  };
  return { ports, calls, cli, local, brains };
}

function bridgeWith(p = fakePorts(), surface: 'desktop' | 'companion' | 'cli' = 'desktop') {
  const dir = mkdtempSync(join(tmpdir(), 'eln-world-'));
  const bridge = new WorldBridge({ policy, configDir: dir, home: '/home/person', surface, ports: p.ports, now: () => NOW, log: () => undefined });
  return { bridge, dir, ...p };
}

const page = { url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report', selection: 'Revenue grew 12% to 3.1 trillion won' };

describe('policy and context', () => {
  test('the shipped verbs, consent modes and step kinds', () => {
    expect(policy.verbs.map((v) => `${v.id}:${v.via}:${v.consent}:${v.step}`)).toEqual([
      'kr-site-handoff:kr-site-handoff:none:decide', 'recall:mcp:none:read', 'verify:mcp:once:verify', 'hwp:mcp:once:doc', 'sheet:mcp:once:doc',
      'kr-docs:kr-docs:each:doc',
      'shell:local:each:act', 'implement:mcp:card:implement', 'elan:cli:card:dispatch', 'member-publish:member-publish:each:act',
    ]);
    expect(policy.brainRoles).toEqual({ read: null, act: null, doc: 'hand-medium', verify: 'review', implement: 'implement', dispatch: 'elan', decide: null });
  });

  test('page context fills templates; unknown names stay visible; argv has no shell', () => {
    const v = contextValues({ ...page, input: '' }, policy, NOW, '/home/person');
    expect(v.selection_or_title).toBe('Revenue grew 12% to 3.1 trillion won');
    expect(v.host).toBe('dart.fss.or.kr');
    expect(v.doc_path).toBe('/home/person/Documents/Elanous/dart.fss.or.kr-20261204-0800');
    expect(v.input).toBe('Revenue grew 12% to 3.1 trillion won');
    expect(fillTemplate('{title} · {nope}', v)).toBe('Q3 report · {nope}');
    expect(splitArgv(`git log -n 3 "--format=%h %s" 'a b'`)).toEqual(['git', 'log', '-n', '3', '--format=%h %s', 'a b']);
  });

  test('the desktop drawer takes the bottom of the page and leaves the page at least page_min_px', () => {
    expect(drawerSplit({ x: 600, y: 40, width: 600, height: 800 }, policy)).toEqual({
      page: { x: 600, y: 40, width: 600, height: 464 }, drawer: { x: 600, y: 504, width: 600, height: 336 },
    });
    expect(drawerSplit({ x: 0, y: 0, width: 300, height: 300 }, policy)).toEqual({
      page: { x: 0, y: 0, width: 300, height: 160 }, drawer: { x: 0, y: 160, width: 300, height: 140 },
    });
  });
});

describe('scene: verbs from a page', () => {
  test('recall (consent none) → memory_recall with the selection → an ok receipt', async () => {
    const w = bridgeWith();
    const out = await w.bridge.run({ verb: 'recall', ctx: page });
    expect(out.status).toBe('ok');
    expect(w.calls).toEqual([{ tool: 'memory_recall', args: { query: 'Revenue grew 12% to 3.1 trillion won' } }]);
    const steps = w.bridge.ledger.list();
    expect(steps.length).toBe(1);
    expect(steps[0]).toMatchObject({ surface: 'desktop', kind: 'read', action: 'recall', tool: 'memory_recall', status: 'ok', url: 'https://dart.fss.or.kr/report/1', result: 'memory_recall answered' });
    expect(steps[0]!.brain).toBeUndefined();
  });

  test('verify (consent once) asks, «Always for this site» remembers, the brain door picks a review brain', async () => {
    const w = bridgeWith();
    const first = await w.bridge.run({ verb: 'verify', ctx: page });
    expect(first.status).toBe('needs-consent');
    if (first.status === 'needs-consent') expect(first.question).toEqual({ message: 'Check facts with Elanous?', detail: 'Check the selected text (or the page) against independent sources. Elanous reads dart.fss.or.kr (the page text) for this.', always: true });
    expect(w.calls.length).toBe(0);
    const yes = await w.bridge.run({ verb: 'verify', ctx: page, confirmed: true, remember: true });
    expect(yes.status).toBe('ok');
    // The daemon lists the tool by its display name — the call uses that name.
    expect(w.calls[0]!.tool).toBe('SkillExec');
    expect(w.calls[0]!.args.skill).toBe('omni-crawl');
    expect(String(w.calls[0]!.args.task)).toContain('Page: https://dart.fss.or.kr/report/1\n\nRevenue grew 12% to 3.1 trillion won');
    expect(w.brains).toEqual(['review']);
    expect(w.bridge.ledger.list()[0]!.brain).toEqual({ id: 'claude-acp', model: 'claude-opus', why: 'subscription window cold' });
    expect((await w.bridge.run({ verb: 'verify', ctx: page })).status).toBe('ok');
    expect(JSON.parse(readFileSync(join(w.dir, 'browser-world/consent.json'), 'utf8'))).toEqual({ 'dart.fss.or.kr|verify': '2026-12-04T08:00:00.000Z' });
    expect(w.bridge.revoke('dart.fss.or.kr')).toBe(1);
    expect((await w.bridge.run({ verb: 'verify', ctx: page })).status).toBe('needs-consent');
  });

  test('shell (consent each) asks every time and runs argv without a shell', async () => {
    const w = bridgeWith();
    const ctx = { url: 'https://docs.example.com/install', title: 'Install', selection: 'echo hello' };
    expect((await w.bridge.run({ verb: 'shell', ctx, confirmed: true, remember: true })).status).toBe('ok');
    expect((await w.bridge.run({ verb: 'shell', ctx })).status).toBe('needs-consent');
    expect(w.local).toEqual([['echo', 'hello']]);
    expect((await w.bridge.run({ verb: 'shell', ctx: { url: ctx.url, title: ctx.title } })).status).toBe('needs-input');
  });

  test('implement (consent card) waits; the card is answered from another surface; the first answer wins', async () => {
    const w = bridgeWith();
    const out = await w.bridge.run({ verb: 'implement', ctx: { ...page, input: 'Add this table to our weekly report' } });
    expect(out.status).toBe('waiting');
    if (out.status !== 'waiting') return;
    expect(w.calls.length).toBe(0);
    expect(out.view.buttons).toEqual([[{ label: 'Approve', data: `bstep:${out.card.id}:approve` }, { label: 'Decline', data: `bstep:${out.card.id}:decline` }]]);
    expect(out.view.text.split('\n')[0]).toBe('Build this with Elanous?');
    expect(parseStepCardTap(out.view.buttons[0]![0]!.data)).toEqual({ id: out.card.id, answer: 'approve' });
    expect(w.bridge.ledger.cards({ status: 'pending' }).map((c) => c.id)).toEqual([out.card.id]);

    // Another process (the CLI, Telegram's poller) answers through its own bridge on the same ledger.
    const other = new WorldBridge({ policy, configDir: w.dir, home: '/home/person', surface: 'cli', ports: w.ports, now: () => NOW, log: () => undefined });
    const done = await other.decide(out.card.id, 'approve', 'telegram');
    expect(done.status).toBe('ok');
    expect(w.calls).toEqual([{ tool: 'elanous_task_submit', args: { title: 'Add this table to our weekly report', description: 'From the page https://dart.fss.or.kr/report/1 «Q3 report».\n\nRevenue grew 12% to 3.1 trillion won', url: 'https://dart.fss.or.kr/report/1', priority: 'medium' } }]);
    expect(w.brains).toEqual(['implement']);
    const again = await w.bridge.decide(out.card.id, 'decline', 'desktop');
    expect(again).toMatchObject({ status: 'refused', text: `card ${out.card.id} is already approved (via telegram)` });
    const card = w.bridge.ledger.card(out.card.id)!;
    expect(card.status).toBe('approved');
    expect(card.receipt).toBe('receipt' in done ? done.receipt.id : '');
    expect(stepCardView(card).buttons).toEqual([]);
  });

  test('elan (card → decline) never starts; approve starts it detached', async () => {
    const w = bridgeWith();
    const a = await w.bridge.run({ verb: 'elan', ctx: { ...page, input: 'Watch this filing for changes' } });
    const b = await w.bridge.run({ verb: 'elan', ctx: { ...page, input: 'Compare with Q2' } });
    if (a.status !== 'waiting' || b.status !== 'waiting') throw new Error('expected cards');
    expect((await w.bridge.decide(a.card.id, 'decline', 'desktop')).text).toBe('Declined — Send an Elan did not run.');
    expect(w.cli).toEqual([]);
    expect((await w.bridge.decide(b.card.id, 'approve', 'companion:Chrome')).status).toBe('ok');
    expect(w.cli).toEqual([{ argv: ['elan', 'run', 'mission', '--goal', 'Compare with Q2\nStarted from https://dart.fss.or.kr/report/1', '--json'], detach: true }]);
  });

  test('no daemon → the verb says how to start it; a missing tool shows as not available', async () => {
    const down = bridgeWith(fakePorts(null));
    const out = await down.bridge.run({ verb: 'recall', ctx: page });
    expect(out).toMatchObject({ status: 'failed', text: 'Elanous is not running on this computer — start it (`elanous nexus start`) and try again.' });
    expect(down.bridge.ledger.list()[0]!.code).toBe('daemon-down');
    const partial = bridgeWith(fakePorts(['memory_recall']));
    expect((await partial.bridge.verbs()).map((v) => `${v.id}:${v.available}`)).toEqual(['kr-site-handoff:true', 'recall:true', 'verify:false', 'hwp:false', 'sheet:false', 'kr-docs:true', 'shell:true', 'implement:false', 'elan:true', 'member-publish:false']);
    expect(listedName(['SkillExec'], 'skill_exec')).toBe('SkillExec');
    expect(listedName(['SkillExec'], 'skill_list')).toBe(null);
  });
});

describe('step receipts → graph runner nodes', () => {
  test('preview receipts preserve shown and failed outcomes, and approval leaves the action with the person', async () => {
    const w = bridgeWith();
    const target = { x: 30, y: 20, label: 'Submit quote' };
    const card = w.bridge.requestBrowserConfirmation('click', '#submit', target, page);
    w.bridge.recordAction({ ...page, action: 'click', input: '#submit', ok: true, result: 'Waiting for confirmation', ms: 100, cursor: 'cursor_shown', card: card.cardId });
    w.bridge.recordAction({ ...page, action: 'scroll', input: '#below', ok: true, result: 'done', ms: 100, cursor: 'cursor_failed' });
    expect(w.bridge.ledger.list()).toMatchObject([
      { action: 'scroll', status: 'ok', cursor: 'cursor_failed' },
      { action: 'click', status: 'waiting', cursor: 'cursor_shown', card: card.cardId },
    ]);
    expect((await w.bridge.decide(card.cardId, 'approve', 'desktop')).text).toBe('Approved. Complete this action in the browser tab.');
    expect(w.cli).toEqual([]);
  });

  test('browser actions and verbs promote to verify · human · subgraph · autopsy graphs the graph runner accepts', async () => {
    const w = bridgeWith();
    const opened = w.bridge.recordAction({ action: 'open', url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report', input: 'https://dart.fss.or.kr/report/1', ok: true, result: 'done', ms: 812 });
    const shot = w.bridge.recordAction({ action: 'screenshot', url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report', ok: true, result: 'screenshot taken', ms: 95, shotPng: Buffer.from('png-bytes').toString('base64') });
    const recall = await w.bridge.run({ verb: 'recall', ctx: page });
    expect(shot.shot).toBe(join(w.dir, 'browser-world/shots', `${shot.id}.png`));
    expect(readFileSync(shot.shot!, 'utf8')).toBe('png-bytes');
    expect(new Set(w.bridge.ledger.list().map((s) => s.run)).size).toBe(1);
    const ids = [opened.id, shot.id, 'receipt' in recall ? recall.receipt.id : ''];
    for (const kind of ['verify', 'human', 'subgraph', 'autopsy'] as const) {
      const out = w.bridge.ledger.promote(ids, kind, validateGraphYaml);
      if (!out.ok) throw new Error(out.reason);
      expect(validateGraphYaml(out.yaml)).toEqual([]);
      expect(existsSync(out.path)).toBe(true);
    }
    const yaml = promotedGraphYaml(w.bridge.ledger.list().reverse().slice(0, 1), 'human', policy);
    expect(yaml).toContain('kind: hitl');
    expect(yaml).toContain("recipe: approval:browser-step");
    expect(w.bridge.ledger.promote(['s-nope'], 'verify')).toEqual({ ok: false, reason: 'no step s-nope' });
  });
});

describe('daemon MCP wire', () => {
  test('JSON and event-stream answers; isError is a failure', () => {
    expect(toolRunFromRpc(rpcFromBody('{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"3 memories"}]}}', 'application/json', 3), 200)).toEqual({ ok: true, text: '3 memories' });
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":4,"result":{"isError":true,"content":[{"type":"text","text":"not-allowlisted"}]}}\n\n';
    expect(toolRunFromRpc(rpcFromBody(sse, 'text/event-stream', 4), 200)).toEqual({ ok: false, code: 'tool-error', text: 'not-allowlisted' });
    expect(toolRunFromRpc(null, 502)).toEqual({ ok: false, code: 'bad-response', text: 'the daemon answered HTTP 502 without a result' });
  });

  test('a real loopback server: tools/list then tools/call, no Origin header, the local ACP token', async () => {
    const seen: Array<{ method: string; origin: string | null; auth: string | null }> = [];
    const server = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(req) {
        const rpc = await req.json() as { id: number; method: string };
        seen.push({ method: rpc.method, origin: req.headers.get('origin'), auth: req.headers.get('authorization') });
        if (rpc.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'memory_recall' }] } });
        return new Response(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'remembered: Q2 report' }] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    try {
      const ports = daemonMcpPorts(() => `http://127.0.0.1:${server.port}`, policy, fetch, () => 'local-acp-token');
      expect(await ports.listTools()).toEqual(['memory_recall']);
      expect(await ports.callTool('memory_recall', { query: 'Q3' })).toEqual({ ok: true, text: 'remembered: Q2 report' });
      expect(seen).toEqual([{ method: 'tools/list', origin: null, auth: 'Bearer local-acp-token' }, { method: 'tools/call', origin: null, auth: 'Bearer local-acp-token' }]);
      expect(await daemonMcpPorts(() => null, policy).listTools()).toBe(null);
    } finally {
      server.stop(true);
    }
  });
});

describe('one panel component, three bodies', () => {
  const root = join(import.meta.dir, '../..');
  const canonical = readFileSync(join(root, 'apps/world-panel/world-panel.js'), 'utf8');
  test('the extension and the desktop ship byte-equal copies of apps/world-panel/world-panel.js', () => {
    expect(readFileSync(join(root, 'apps/browser-extension/world-panel.js'), 'utf8')).toBe(canonical);
    expect(readFileSync(join(root, 'apps/desktop/src/world-panel.js'), 'utf8')).toBe(canonical);
  });
  test('the panel offers the right buttons per outcome', () => {
    require(join(root, 'apps/world-panel/world-panel.js'));
    const P = (globalThis as unknown as { ElanousWorldPanel: { outcomeView(l: string, o: unknown): { tone: string; title: string; actions: string[] } } }).ElanousWorldPanel;
    expect(P.outcomeView('Check facts', { status: 'needs-consent', question: { message: 'Check facts with Elanous?', detail: 'x', always: true } })).toMatchObject({ tone: 'ask', title: 'Check facts with Elanous?', actions: ['allow', 'always', 'cancel'] });
    expect(P.outcomeView('Run as a command', { status: 'needs-consent', question: { message: 'Run this on your computer?', detail: 'x', always: false } }).actions).toEqual(['allow', 'cancel']);
    expect(P.outcomeView('Build this', { status: 'waiting', text: 't', view: { text: 'Build this with Elanous?' } })).toMatchObject({ title: 'Build this — waiting for your decision', actions: ['approve', 'decline'] });
    expect(P.outcomeView('Read Korean RFP', { status: 'waiting', text: 'Checklist', card: { browserTarget: 'person-browser' } })).toMatchObject({ title: 'Certificate step', text: 'Checklist', actions: ['open-person-browser', 'decline'] });
    expect(P.outcomeView('Recall', { status: 'ok', text: 'a', receipt: { id: 's-1' } }).actions).toEqual(['promote']);
  });
});

/* ── the companion hub: the side panel calls a verb through the extension ── */

let hub: CompanionHub | null = null;
afterEach(() => { hub?.stop(); hub = null; });

interface ExtCompanion { connect(code?: string): Promise<void>; share(tabId: number): Promise<unknown>; worldCall(p: Record<string, unknown>): Promise<unknown>; status(): { paired: boolean } }
const EXT_DIR = join(import.meta.dir, '../../apps/browser-extension');
const { createCompanion } = require(join(EXT_DIR, 'core.js')) as { createCompanion(o: Record<string, unknown>): ExtCompanion };
const { POLICY } = require(join(EXT_DIR, 'policy.js')) as { POLICY: Record<string, unknown> };

describe('scene: side panel → extension → hub → Elanous', () => {
  test('verbs, page, a recall on the selected text, a card approved in the panel, steps with companion action receipts', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-world-hub-'));
    const w = bridgeWith(fakePorts(), 'companion');
    hub = new CompanionHub({ home, port: 0, log: () => undefined, world: w.bridge });
    const { port, code } = hub.start();
    const tabs = [{ id: 7, url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report', groupId: -1, windowId: 1, active: true }];
    const groups: Array<{ id: number; title: string; windowId: number; color?: string }> = [];
    const store: Record<string, unknown> = {};
    const chrome = {
      storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (o: Record<string, unknown>) => { Object.assign(store, o); } } },
      tabGroups: { query: async (q: { title?: string }) => groups.filter((g) => q.title === undefined || g.title === q.title), update: async (id: number, p: { title: string; color: string }) => { Object.assign(groups.find((g) => g.id === id)!, p); } },
      tabs: {
        query: async (q: { groupId?: number }) => tabs.filter((t) => q.groupId === undefined || t.groupId === q.groupId),
        get: async (id: number) => tabs.find((t) => t.id === id)!,
        group: async (o: { tabIds: number[]; createProperties?: { windowId: number } }) => { groups.push({ id: 100, title: '', windowId: 1 }); tabs[0]!.groupId = 100; return 100; },
        ungroup: async () => undefined,
        onUpdated: { addListener: () => undefined, removeListener: () => undefined },
      },
      debugger: {
        attach: async () => undefined, detach: async () => undefined,
        sendCommand: async (_t: unknown, method: string, params: { expression?: string }) => {
          if (method === 'Runtime.evaluate' && String(params.expression).includes('getSelection')) return { result: { value: 'Revenue grew 12% to 3.1 trillion won' } };
          if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', role: { value: 'heading' }, name: { value: 'Q3 report' } }] };
          return {};
        },
      },
    };
    class ExtSocket extends WebSocket { constructor(url: string) { super(url, { headers: { origin: 'chrome-extension://elanous-test' } } as unknown as string[]); } }
    const ext = createCompanion({ chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port }, browserName: 'Chrome', version: '0.4.6' });
    await ext.connect(code);
    const start = Date.now();
    while (!ext.status().paired) { if (Date.now() - start > 3000) throw new Error('not paired'); await new Promise((r) => setTimeout(r, 10)); }
    await ext.share(7);

    const verbs = await ext.worldCall({ op: 'verbs' }) as Array<{ id: string; available: boolean }>;
    expect(verbs.map((v) => v.id)).toEqual(['kr-site-handoff', 'recall', 'verify', 'hwp', 'sheet', 'kr-docs', 'shell', 'implement', 'elan', 'member-publish']);
    expect(await ext.worldCall({ op: 'page' })).toEqual({ url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report' });

    const recall = await ext.worldCall({ op: 'run', verb: 'recall' }) as { status: string; text: string };
    expect(recall).toMatchObject({ status: 'ok', text: 'memory_recall answered' });
    expect(w.calls[0]).toEqual({ tool: 'memory_recall', args: { query: 'Revenue grew 12% to 3.1 trillion won' } });

    const waiting = await ext.worldCall({ op: 'run', verb: 'implement', input: 'Put this in the weekly report' }) as { status: string; card: { id: string } };
    expect(waiting.status).toBe('waiting');
    const approved = await ext.worldCall({ op: 'decide', cardId: waiting.card.id, answer: 'approve' }) as { status: string };
    expect(approved.status).toBe('ok');
    expect(w.bridge.ledger.card(waiting.card.id)!.answeredVia).toBe('companion:Chrome');

    // A companion tool action leaves a receipt too (STEP-RECEIPTS · typed text never recorded).
    await hub.action('snapshot', {});
    hub.receipt('type', { selector: '#q', text: 'secret words' }, { ok: true, result: { url: 'https://dart.fss.or.kr/report/1', title: 'Q3 report' } }, 12);
    const steps = await ext.worldCall({ op: 'steps' }) as Array<{ action: string; input: string; surface: string }>;
    expect(steps.map((s) => `${s.surface}:${s.action}`)).toEqual(['companion:type', 'companion:implement', 'companion:implement', 'companion:recall']);
    expect(steps[0]!.input).toBe('#q');
    expect(JSON.stringify(steps)).not.toContain('secret words');

    await expect(ext.worldCall({ op: 'promote', ids: ['s-none'], kind: 'nope' })).rejects.toThrow('promote needs step ids and a kind (verify · human · subgraph · autopsy)');
  });
});
