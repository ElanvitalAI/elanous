import { Command } from 'commander';
import { buildL0BrowserResearchCatalog } from '../../../agent/browser-research.js';
import { pageResult } from '../../../browser-shared/page-trust.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { runAgent } from '../../../agent/runner.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { pullLoop } from '../../../kit/compute-grant/spot-loop.js';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { browserCapabilities, browserMemberReady } from '../../../kit/compute-grant/browser-member.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { pullPolicy, spotJobs } from '../../../kit/compute-grant/spot-jobs.js';
import type { hqGateway, SpotResult } from '../../../kit/compute-grant/spot-hq.js';
import { runAssignment } from '../../../kit/compute-grant/spot-run.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

type Event = 'remote' | 'synthetic' | 'offline' | 'no-body' | 'requirement';
type Observation = { host: string; target: unknown; kind: unknown; seat: unknown; executed: number; queued: number; leased: number; remote: unknown; local: unknown; goalState?: string; goalCalls: number };

async function drive(root: string, event: Event): Promise<Observation> {
  const host = 'synthetic-' + crypto.randomUUID();
  const offline = event === 'offline', missing = event === 'no-body';
  const actor: ActorLike = { id: 'host:' + host, kind: 'host', host, declaredState: 'active', state: 'active',
    reason: null, meta: { tags: ['role:browser', 'os:windows'], registryHealth: 'ready', health: offline ? 'unhealthy' : 'healthy', roles: [] } };
  const facts = () => resolveFacts({ actors: [actor], ledger: null, policy: null });
  const store = new GrantStore(':memory:');
  const policy = loadGrantPolicy(), p = policy.spot!;
  const jobs = spotJobs(store.db, pullPolicy(p));
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, peer: () => null, record() {}, keyFor: async () => null });
  let queued = 0, leased = 0, executed = 0, target: unknown, kind: unknown, seat: unknown;
  let worker: ReturnType<typeof pullLoop> | undefined;
  setDesktopBrowserDeps({ platform: 'win32', home: () => root, paneId: () => undefined,
    readDir: () => missing ? [] : ['browser-bridge.json'],
    readText: () => JSON.stringify({ port: 45123, token: 'synthetic-token' }),
    // The words of a typed command are proof for the app on this computer only; they are not sent to another one.
    fetchImpl: async (url, init) => { executed++; const { __personText: _words, ...received } = JSON.parse(String(init.body)); return Response.json({ ok: true, action: new URL(url).pathname,
      received, output: 'Completed', nested: { tab: 1 } }); },
  });
  try {
    const device = { pool: 'owned', kind: 'device-ed25519', capabilities: await browserCapabilities('win32', ['os:windows']) };
    const owner = { ...device, browserReady: browserMemberReady(device, true), host, seat: host, roles: ['browser'] };
    const token = 'est_' + sha256(crypto.randomUUID()), now = Date.now();
    store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,expires,heartbeat,token_sha256) VALUES(?,?,?,?,?,?,?)',
      [host, JSON.stringify({ ...device, instanceId: host, roles: [] }), now, now + p.lease, now + p.ttl, now, sha256(token)]);
    const gateway: ReturnType<typeof hqGateway> = {
      enqueue(_, input) {
        queued++; target = input.target; kind = input.kind;
        jobs.admin('enqueue', { ...input, version: 'sim', policyHash: sha256(event), sha256: sha256(event),
          bundle_url: '', deadline: Date.now() + input.budget });
        if (missing || event === 'requirement') {
          // F1: retain browserReady while removing the requirement itself so that
          // the SQL requirement guard, not the earlier readiness guard, decides.
          const candidate = event === 'requirement' ? { ...owner, browserReady: true, capabilities: ['os:windows'] } : owner;
          const job = jobs.lease(candidate, owner.roles);
          if (job) { leased++; seat = candidate.seat; }
          return;
        }
        worker = pullLoop('https://relay.invalid', token, (url, init) => relay.handle(new Request(url, init)),
          async (job, signal, post, hooks) => { leased++; seat = host; await runAssignment(job, signal, post, hooks); });
        void worker.tick(undefined);
      },
      result(key) {
        const row = jobs.admin('result', { id: key }) as SpotResult;
        return missing || event === 'requirement' ? { ...row, expired: true } : row;
      },
      cancel() {},
      download() { throw Error('Browser jobs cannot download a bundle'); },
    };
    async function cli(local: boolean) {
      const program = new Command(); let reply: Record<string, unknown> = {};
      registerDesktopVerbs(program.command('browser'), line => { reply = JSON.parse(line); }, () => {}, { facts, pullGateway: () => gateway });
      await program.parseAsync(['browser', 'state', '--json', '--no-wait', '--args', '{}', ...(local ? ['--local'] : ['--host', host])], { from: 'user' });
      worker?.close(); return reply;
    }
    const localReceipt = event === 'remote' || event === 'synthetic' ? await cli(true) : null;
    const local = event === 'synthetic' ? pageResult(localReceipt!) : localReceipt;
    const before = executed;
    let remote: unknown, goalState: string | undefined, goalCalls = 0;
    if (event === 'synthetic') {
      const catalog = buildL0BrowserResearchCatalog({ facts, pullGateway: () => gateway });
      const task = new AgentRegistry().register({ name: 'browser-research', systemPrompt: 'Use the browser to inspect its state.', tools: ['desktop_browser_state'] },
        `Inspect the office browser state on ${host} and return its receipt.`);
      const brain: FakeModelScene = { ordinaryTool: 'desktop_browser_state', requests: [], steps: [
        { type: 'tool_call', id: 'state1', name: 'desktop_browser_state', args: {} },
        { type: 'text', delta: 'Done.' },
      ] };
      await withFakeModelScene(brain, async () => {
        for await (const _ of runAgent(task, { maxTurns: 2, exactToolCatalog: true,
          tools: catalog.specs,
          dispatchTool: async (name, args) => {
            goalCalls++; remote = await catalog.dispatch(name, args); return remote;
          } })) { /* consume the real agent run */ }
      });
      goalState = task.state + (task.error ? `: ${task.error}` : '');
    } else remote = await cli(false);
    return { host, target, kind, seat, executed: executed - before, queued, leased, remote, local, goalState, goalCalls };
  } finally { worker?.close(); setDesktopBrowserDeps(null); store.close(); }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const cases: readonly { part: string; event: Event; expect: (o: Observation) => { expected: unknown; observed: unknown } | null }[] = [
  { part: 'C1.1 Execute the browser verb on the selected Windows office member through the pull worker / sub-captain', event: 'remote', expect: o => {
    const expected = [o.host, 'browser', o.host, 1, 1, 1], observed = [o.target, o.kind, o.seat, o.queued, o.leased, o.executed]; return same(expected, observed) ? null : { expected, observed }; } },
  { part: 'C1.2 Return the same verb receipts as a local run', event: 'remote', expect: o => same(o.remote, o.local) && (o.local as {ok?: boolean})?.ok === true ? null : { expected: o.local, observed: o.remote } },
  { part: 'E1.1 Refuse an offline member with a reason row', event: 'offline', expect: o => {
    const expected = ['member-offline', false, 0, 0, 0], observed = [(o.remote as any)?.code, (o.remote as any)?.ok, o.queued, o.leased, o.executed]; return same(expected, observed) ? null : { expected, observed }; } },
  { part: 'E2.1 Do not lease a member without a browser body', event: 'no-body', expect: o => {
    const expected = [1, 0, 0], observed = [o.queued, o.leased, o.executed]; return same(expected, observed) ? null : { expected, observed }; } },
  { part: 'U1.1 Execute the synthetic remote browser goal on the Windows office member through the pull worker / sub-captain', event: 'synthetic', expect: o => {
    const expected = [o.host, 'browser', o.host, 1, 1, 1, 'done', 1], observed = [o.target, o.kind, o.seat, o.queued, o.leased, o.executed, o.goalState, o.goalCalls]; return same(expected, observed) ? null : { expected, observed }; } },
  { part: 'U1.2 Return the same verb receipts as a local run for the synthetic remote browser goal', event: 'synthetic', expect: o => same(o.remote, o.local) && (o.local as {ok?: boolean})?.ok === true ? null : { expected: o.local, observed: o.remote } },
  { part: 'F1.1 A worker lacking a requirement cannot lease the queued job', event: 'requirement', expect: o => {
    const expected = [1, o.host, 'browser', 0], observed = [o.queued, o.target, o.kind, o.leased]; return same(expected, observed) ? null : { expected, observed }; } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-OFFICE-REMOTE-WIN-DOOR', title: 'Windows office browser door sealed parts',
  async run(ctx) {
    const failures: string[] = [];
    for (const row of cases) {
      try {
        const failure = row.expect(await drive(ctx.universeRoot, row.event));
        if (failure) failures.push(`${row.part}: expected ${JSON.stringify(failure.expected)}, observed ${JSON.stringify(failure.observed)}`);
      } catch (error) {
        failures.push(`${row.part}: expected event and assertion to complete, observed ${String(error)}`);
      }
    }
    if (failures.length) throw Error(failures.join('\u2028'));
    ctx.recorder.event('browser.sealed-parts', { count: cases.length });
    return { ok: true };
  },
}];
