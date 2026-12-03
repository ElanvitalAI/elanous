// ELS-REMOTE-TAB-1 — two loopback remote-els instances (in-memory owners) driven through the real federation:
// remote new · attach target · close over the ssh route (host A) and the relay route (host B), with each remote tab
// registered as a registry worker (place.host = the remote host). Seeded: the workspace names and pane order vary.
import { createFederation, remoteTabWorkerId, type RemoteTabWorkerMirror } from '../../../els/federation.js';
import type { FederatedHost } from '../../../els/hosts.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface Owner { readonly name: string; readonly panes: Map<string, string>; next: number; log: string[] }

function owner(name: string): Owner { return { name, panes: new Map(), next: 1, log: [] }; }

function ownerPost(o: Owner) {
  return async (path: string, payload: Record<string, unknown>): Promise<{ status: number; body: unknown }> => {
    if (path === '/els/new') {
      const pane = `p${o.next++}`; const address = `${payload.ws}/t1/${pane}`;
      o.panes.set(pane, address); o.log.push(`new ${address} from ${String(payload.from)}`);
      return { status: 200, body: { ws: payload.ws, tab: 't1', pane, address } };
    }
    if (path === '/els/close') {
      const ref = String(payload.address); const pane = ref.split('/').pop()!;
      if (!o.panes.delete(pane)) return { status: 404, body: { error: 'unknown pane' } };
      o.log.push(`close ${pane}`);
      return { status: 200, body: { message: `closed ${pane}` } };
    }
    return { status: 404, body: {} };
  };
}

function world(ctx: SimWorldScenarioContext) {
  const a = owner('loop-a'); const b = owner('loop-b');
  const owners = new Map([[a.name, a], [b.name, b]]);
  const hosts: FederatedHost[] = [{ name: a.name, baseUrl: 'http://127.0.0.1:18791' }, { name: b.name, baseUrl: 'http://127.0.0.1:18792', route: 'relay' }];
  const relayed: string[] = [];
  const workers = new Map<string, { host?: string; state: string }>();
  const mirror = {
    getWorker: (id: string) => workers.get(id),
    registerWorker: (input: { id: string; host?: string }) => { workers.set(input.id, { host: input.host, state: 'registered' }); return input; },
    setActualState: (id: string, state: string) => { const w = workers.get(id); if (w) w.state = state; return w; },
  } as unknown as RemoteTabWorkerMirror;
  const federation = createFederation({
    localHost: 'loop-hq', askLocal: async () => ({ exitCode: 0, message: 'local' }),
    registry: { hosts, rejected: [] }, fetchJson: async () => { throw new Error('not used'); },
    postJson: async (host, path, payload) => ownerPost(owners.get(host.name)!)(path, payload as Record<string, unknown>),
    relayJson: async (host, _path, envelope) => {
      const env = envelope as { op: string; target: string; payload: Record<string, unknown> };
      relayed.push(`${env.op}:${env.target}`);
      return ownerPost(owners.get(env.target)!)(`/els/${env.op}`, env.payload);
    },
    workerMirror: mirror,
  });
  const ws = `ws${Math.floor(ctx.random() * 90) + 10}`;
  const order = ctx.random() < 0.5 ? [a, b] : [b, a];
  return { a, b, hosts, federation, workers, relayed, ws, order };
}

const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });

const newClose: SimWorldScenario = {
  id: 'REMOTE-NEW-CLOSE', title: 'two loopback instances: remote new registers a registry worker on place.host; close marks it done; relay carries host B',
  async run(ctx) {
    const w = world(ctx);
    for (const o of w.order) {
      const host = w.hosts.find(h => h.name === o.name)!;
      const made = await w.federation.new({ host }, { ws: w.ws, cwd: '/tmp', command: ['sh'] }, 'HAND');
      const body = JSON.parse(made.message) as { address: string };
      if (made.exitCode !== 0 || body.address !== `${o.name}:${w.ws}/t1/p1`) return fail('remote new did not federate the address', { made });
      const id = remoteTabWorkerId(o.name, w.ws, 't1', 'p1');
      if (w.workers.get(id)?.host !== o.name) return fail('remote tab not registered as a worker on place.host', { id, workers: [...w.workers] });
      const closed = await w.federation.close(`${o.name}/p1`, 'HAND');
      if (closed.exitCode !== 0 || o.panes.size !== 0 || w.workers.get(id)?.state !== 'done') return fail('close did not end owner pane and worker', { closed, panes: o.panes.size, state: w.workers.get(id) });
    }
    const wantRelay = ['new:loop-b', 'close:loop-b'];
    return w.relayed.join() === wantRelay.join() ? { ok: true } : fail('relay did not carry exactly host B new+close', w.relayed);
  },
};

const attach: SimWorldScenario = {
  id: 'REMOTE-ATTACH-REFUSAL', title: 'attach target: the ssh host passes through; the relay host and an unknown host are refused, no request sent',
  async run(ctx) {
    const w = world(ctx);
    const pane = `p${Math.floor(ctx.random() * 9) + 1}`;
    const okTarget = w.federation.attachTarget(`${w.a.name}/${pane}`);
    const refused = w.federation.attachTarget(`${w.b.name}/${pane}`);
    const unknown = w.federation.attachTarget(`nobody/${pane}`);
    const good = okTarget && 'host' in okTarget && okTarget.host.name === w.a.name && okTarget.pane === pane
      && refused && 'refused' in refused && refused.refused === `els attach: ${w.b.name} route relay is not available in this build`
      && unknown === undefined && w.relayed.length === 0 && w.a.log.length === 0 && w.b.log.length === 0;
    return good ? { ok: true } : fail('attach routing wrong', { okTarget, refused, unknown });
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [newClose, attach];
