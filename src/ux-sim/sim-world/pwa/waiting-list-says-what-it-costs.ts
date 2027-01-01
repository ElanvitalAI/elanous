// Partial evidence: an older read must not resurrect a decision answered on another device.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-LIST-SAYS-WHAT-IT-COSTS', title: 'An older read cannot restore an answered decision',
  async run(ctx) {
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const originalAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { location: { search: '' }, history: { length: 2, back() {} } }) });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    // The buttons of the design ask whether they are drawn as one.
    const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
    (globalThis as unknown as { window: { HTMLElement?: unknown } }).window.HTMLElement = globalThis.HTMLElement;
    const { createElement, act } = requirePwa('react');
    const { create } = requirePwa('react-test-renderer');
    let tree: any;
    try {
      const { default: Page } = await import('../../../../apps/pwa/src/app/headquarters/page');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
      const { refreshHitl } = await import('../../../../apps/pwa/src/components/hitl/hitl-store');
      let resolveOld!: (r: Response) => void;
      let reads = 0;
      const client = { fetchResponse: async (path: string) => {
        if (path.startsWith('/v1/graph-approvals')) return Response.json({ items: [] });
        if (++reads === 1) return new Promise<Response>(resolve => { resolveOld = resolve; });
        return Response.json({ headquarters: true, decisions: [] });
      } };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client } }, createElement(Page))); });
      await act(async () => { refreshHitl(); });
      await act(async () => { resolveOld(Response.json({ headquarters: true, decisions: [{ id: 'old', title: 'Old decision', situation: '', options: [], recommendation: { skipped: true, reason: '' } }] })); });
      const observed = tree.root.findAll((node: any) => node.props?.['data-decision-card'] === 'old').length;
      if (observed !== 0) return simWorldFailure(`answered elsewhere: expected 0 old cards, observed ${observed}`);
      await act(async () => tree.unmount()); tree = null;
      const { default: Waiting } = await import('../../../../apps/pwa/src/app/waiting/page');
      const { rule, approval, ruleRun, approvalRun } = JSON.parse(readFileSync(new URL('../../worlds/pwa/waiting-list-fixture.json', import.meta.url), 'utf8')) as { rule: { nodeId: string; since: string }; approval: { nodeId: string; since: string }; ruleRun: object; approvalRun: object };
      const decision = { id: 'd', title: 'Choose a plan', situation: '', options: [{ id: 'one', label: 'One' }], recommendation: { skipped: true, reason: '' }, dueAt: '2030-01-03T00:00:00Z', cost: '$12', irreversible: false };
      const posts: unknown[] = [];
      const waitingClient = {
        fetchResponse: async (path: string, init?: RequestInit) => {
          if (init?.method === 'POST') { posts.push([path, JSON.parse(String(init.body))]); return Response.json({}); }
          return path.startsWith('/v1/decisions') ? Response.json({ headquarters: true, decisions: [decision] }) : Response.json({ items: [rule, approval] });
        },
        fetchJson: async (path: string, init?: RequestInit) => {
          if (init?.method === 'POST') { posts.push([path, JSON.parse(String(init.body))]); return {}; }
          return path === '/v1/event-rules' ? { records: [{ state: 'asking', run: 'r' }] } : { items: [rule] };
        },
      };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: waitingClient } }, createElement(Waiting))); });
      const cards = () => tree.root.findAll((node: any) => !!node.props?.['data-waiting-kind']);
      const kinds = cards().map((card: any) => card.props['data-waiting-kind']).join(',');
      if (kinds !== 'rule,approval,decision') return simWorldFailure(`order: expected rule,approval,decision, observed ${kinds}`);
      const text = cards().map((card: any) => card.findAllByType('p').map((p: any) => p.children.join('')).join(' '));
      for (const index of [0, 1, 2]) if (text[index]?.includes('Cost') || !text[index]?.includes('Deadline:')) return simWorldFailure(`cost and deadline ${index}: expected Deadline: and no word of a cost nobody knows, observed ${text[index]}`);
      for (let i = 0; i < 3; i++) await act(async () => cards()[0].findAllByType('button')[0].props.onClick());
      const observedPosts = JSON.stringify(posts);
      const expectedPosts = JSON.stringify([['/v1/graph-approvals/event-rule-run/r', { decision: 'rejected', nodeId: rule.nodeId, since: rule.since }], ['/v1/graph-approvals/approve/a', { decision: 'rejected', nodeId: approval.nodeId, since: approval.since }], ['/v1/decisions/d/decide', { choice: 'one' }]]);
      if (observedPosts !== expectedPosts) return simWorldFailure(`answer doors: expected ${expectedPosts}, observed ${observedPosts}`);
      await act(async () => tree.unmount()); tree = null;
      const { DecisionLedger } = await import('../../../decisions/decision-ledger.js');
      const { handleDecisions } = await import('../../../nexus/api/decisions-route.js');
      const ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now: () => new Date('2030-01-01T00:00:00Z'), resolveVersion: () => ({ released: null, dev: 'test', codename: null }) });
      ledger.raise({ title: 'Real ledger decision', category: 'other', scqa: { s: 'Choose a plan', c: 'Two options' }, options: [
        { key: 'a', label: 'Buy', consequence: 'Costs $12' }, { key: 'b', label: 'Wait', consequence: 'Costs $0' },
      ], recommendation: { skipped: true, reason: 'your choice' }, raisedBy: { agent: 'test' }, dueAt: '2030-01-03T00:00:00Z' });
      const realClient = {
        fetchResponse: async (path: string) => path.startsWith('/v1/decisions')
          ? handleDecisions(new Request(`http://local.test${path}`), { ledger, authorize: () => true, ownerProof: () => true, federation: true })
          : Response.json({ items: [] }),
        fetchJson: async () => ({ records: [] }),
      };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: realClient } }, createElement(Waiting))); });
      const actual = tree.root.findAll((node: any) => node.props?.['data-waiting-kind'] === 'decision');
      if (actual.length !== 1) return simWorldFailure(`ledger decision: expected 1 card, observed ${actual.length}`);
      const lines = actual[0].findAllByType('p').map((p: any) => p.children.join('')).join(' ');
      const options = actual[0].findAllByType('span').map((span: any) => span.children.join('')).join(' ');
      if (!lines.includes('2030') || lines.includes('Cost') || !options.includes('Costs $12') || !options.includes('Costs $0')) return simWorldFailure(`ledger data: expected 2030, unknown total and both option costs; observed ${lines} / ${options}`);
      await act(async () => tree.unmount()); tree = null;
      const { handleGraphApprovals } = await import('../../../nexus/api/graph-approvals.js');
      const ruleDir = join(ctx.universeRoot, 'graph-runs', 'event-rule-run'); mkdirSync(ruleDir, { recursive: true });
      writeFileSync(join(ruleDir, 'r.json'), JSON.stringify(ruleRun));
      const approvalDir = join(ctx.universeRoot, 'graph-runs', 'generic'); mkdirSync(approvalDir, { recursive: true });
      writeFileSync(join(approvalDir, 'a.json'), JSON.stringify(approvalRun));
      const fetchResponse = async (path: string) => path.startsWith('/v1/decisions')
        ? handleDecisions(new Request(`http://local.test${path}`), { ledger, authorize: () => true, ownerProof: () => true, federation: true })
        : handleGraphApprovals(new Request(`http://local.test${path}`), { root: ctx.universeRoot, authorize: () => true });
      const viaRoutes = { fetchResponse, fetchJson: async (path: string) => path === '/v1/event-rules' ? { records: [{ state: 'asking', run: 'r' }] } : (await fetchResponse(path)).json() };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: viaRoutes } }, createElement(Waiting))); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); }); // wait-reason: real approval scanner reads the isolated run files
      const routeCards = cards();
      const order = routeCards.map((card: any) => card.props['data-waiting-kind']).join(',');
      if (order !== 'rule,decision,approval') return simWorldFailure(`route deadlines: expected rule,decision,approval; observed ${order}`);
      const ruleText = routeCards[0].findAllByType('p').map((p: any) => p.children.join('')).join(' ');
      if (!ruleText.includes(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse('2030-01-02T12:30:00.000Z'))) || ruleText.includes('Cost')) return simWorldFailure(`rule data: expected its own end in the time of this place and no word of a cost, observed ${ruleText}`);
      const genericText = routeCards[2].findAllByType('p').map((p: any) => p.children.join('')).join(' ');
      if (genericText.includes('Deadline') || genericText.includes('Cost')) return simWorldFailure(`generic data: expected no word of a deadline or a cost, observed ${genericText}`);
      await act(async () => tree.unmount()); tree = null;
      // Ten questions of buttons that are over and one that waits, through the real route: one request, and only for the one. A source that fails hides no other.
      const actionDir = join(ctx.universeRoot, 'graph-runs', 'action-run'); mkdirSync(actionDir, { recursive: true });
      const letter = JSON.parse(JSON.stringify(approvalRun)); letter.graphId = 'action-run'; letter.runId = 'letter-1'; letter.pending.message = 'Send the letter?';
      writeFileSync(join(actionDir, 'letter-1.json'), JSON.stringify(letter));
      const noticed = [...Array.from({ length: 10 }, (_, n) => ({ key: `action-old-${n}`, kind: 'event_rule_asks', over: true, at: n })), { key: 'action-letter-1', kind: 'event_rule_asks', over: false, at: 11 }];
      const lists: string[] = []; let broken = '';
      const partly = { fetchResponse: async (path: string) => { if (path.startsWith('/v1/graph-approvals')) lists.push(path); return broken && path.startsWith(broken) ? Response.json({ error: 'broken' }, { status: 500 }) : fetchResponse(path); },
        fetchJson: async (path: string) => { if (broken && path.startsWith(broken)) throw new Error('500'); return path === '/v1/notices' ? { items: noticed } : { records: [{ state: 'asking', run: 'r' }] }; } };
      const titles = () => cards().flatMap((card: any) => card.findAllByType('h2')).map((h: any) => h.children.join(''));
      for (const [source, without] of [['', ''], ['/v1/decisions', 'Real ledger decision'], ['/v1/graph-approvals', 'Send the letter?'], ['/v1/event-rules', ''], ['/v1/notices', '']] as const) {
        broken = source; lists.length = 0;
        await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: partly } }, createElement(Waiting))); });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); }); // wait-reason: the real route reads the run files
        if (!source && JSON.stringify(lists) !== JSON.stringify(['/v1/graph-approvals?names=action-run/letter-1,event-rule-run/r'])) return simWorldFailure(`one request for all names: observed ${JSON.stringify(lists)}`);
        const said = tree.root.findAll((node: any) => node.props?.['data-el'] === 'waiting.part').length > 0, want = ['Real ledger decision', 'Send the letter?'].filter((one) => one !== without);
        if (said !== (source !== '') || want.some((one) => !titles().includes(one)) || (without && titles().includes(without))) return simWorldFailure(`a source that fails (${source || 'none'}): expected ${want} and ${source ? 'a' : 'no'} word of it, observed ${JSON.stringify(titles())}, ${said}`);
        await act(async () => tree.unmount()); tree = null;
      }
      const { emptyGraphCapabilityRegistry } = await import('../../../graph-runner/capabilities.js');
      const { registerVideoGenJob, seatVideoProvider } = await import('../../../graph-runner/capability-providers/genjob-video.js');
      const { runGraph } = await import('../../../graph-runner/runner.js');
      const graphDir = join(ctx.universeRoot, 'price-scene'); mkdirSync(graphDir, { recursive: true });
      const graphPath = join(graphDir, 'graph.yaml');
      writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n');
      writeFileSync(graphPath, `graph_id: video-cost\nversion: 1\nentry_node: task\nterminal_nodes: [done]\nnodes:\n  - { node_id: task, kind: capability, recipe: none, requires: generation.video@1, max_visits: 1, input: {} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: task, to: done }\n`);
      let orders = 0;
      const provider = seatVideoProvider(ctx.universeRoot, async () => { orders++; throw new Error('unexpected order'); });
      const ports = { now: () => 0, sleep: async () => {}, store: async () => ({ mediaRef: '' }), ledger: { load: () => null, save() {}, clear() {} }, log() {} };
      const registry = registerVideoGenJob(emptyGraphCapabilityRegistry(), provider, ports, { pollMs: 1, timeoutMs: 1 });
      const state = await runGraph(graphPath, { runId: 'one', quiet: true, deps: { root: ctx.universeRoot, capabilityProviders: registry } });
      if (state.status !== 'awaiting-approval' || orders !== 0) return simWorldFailure(`video order: expected waiting and 0 orders, observed ${state.status}, ${orders}`);
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client: viaRoutes } }, createElement(Waiting))); });
      let videoCard: any;
      for (let attempt = 0; attempt < 40 && !videoCard; attempt++) { // not-policy: bounded wait for the local scanner
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); }); // wait-reason: the scanner reads the real pending run
        videoCard = cards().find((card: any) => card.findAllByType('h2').some((h: any) => h.children.join('').includes('Make this video')));
      }
      const videoText = videoCard?.findAllByType('p').map((p: any) => p.children.join('')).join(' ') ?? '(missing card)';
      if (!videoText.includes('Cost: price not known before ordering')) return simWorldFailure(`video price: expected provider price not known before ordering, observed ${videoText}`);
      return { ok: true };
    } finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of [['document', originalDocument], ['window', originalWindow], ['HTMLElement', originalElement], ['IS_REACT_ACT_ENVIRONMENT', originalAct]] as const) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  },
}];
