// BRAIN-REASON-HEALS-ITSELF — a reason the system can mend is mended on the next tick; one it cannot mend is told once, by name.
// Real: the brain door with its shipped policy, the probe node, the resource ledger, the key lease door. Doubles: what a server answers to
// the probe, the ssh of the lease, the message store (every message the door hands out is kept here). The scene counts only those messages.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { BrainCandidate } from '../../../kit/brain-door/door.js';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/live.js';
import { runBrainSupplyNode, type SupplyPorts } from '../../../kit/brain-door/supply-node.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import { issueStaticLease, type StaticLeaseDeps } from '../../../secret/static-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LISTED = 'listed-host', OUTSIDE = 'outside-host', ACCOUNT = 'director', MIN = 60_000;
const CLAUDE: BrainCandidate = { id: 'claude-acp', provider: 'claude', accounts: [ACCOUNT], billing: 'subscription', model: 'sim-model', signin: 'claude' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-REASON-HEALS-ITSELF',
  title: 'Brain reasons trigger safe repairs and named alerts',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'brain-reason'), ledgerPath = join(root, 'events.jsonl');
    mkdirSync(root, { recursive: true });
    let now = Date.parse('2026-12-22T05:00:00Z');
    const told: string[] = [];
    const io: DoorIo = {
      ledgerPath, now: () => now, gradeSteps: () => [],
      append: fact => { recordBrainObservation(fact, ledgerPath); },
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
      card: (_key, _owner, detail) => { told.push(detail); },
    };
    const door = new BrainDoor(io);
    const ask = (host: string, quiet = false) => { const c = door.ask({ role: 'release-notes', host, candidates: [CLAUDE], quiet }); return c.ok ? 'works' : c.refused; };

    // «Not measured»: the first tick gets no answer about the login, the next one does, and the reason is gone.
    let answered = false;
    const probed: string[] = [];
    const ports: SupplyPorts = {
      door, host: 'hq', hosts: () => [LISTED], probeLocal: async () => [],
      probeRemote: host => { probed.push(host); return { rows: [{ provider: 'claude', signedIn: answered || null, ping: answered ? 'ok' : 'skipped', detail: null }] }; },
    };
    const reasons = [ask(LISTED, true)];
    for (const reply of [false, true]) { answered = reply; now += 15 * MIN; await runBrainSupplyNode('probe-hosts', { ping: true }, ports); reasons.push(ask(LISTED, true)); }

    // «No key»: the lease door serves the listed server only, and its list stays as it was.
    const allowed = [LISTED], sent: string[] = [], refusals: unknown[] = [];
    const lease: StaticLeaseDeps = {
      configDir: () => root, now: () => now, newLeaseId: () => 'sl_sim_1', readSourceValue: async () => 'sim-value', policy: () => ({ allowedHosts: allowed }),
      spotHost: () => false, retiredHost: () => false, knownConfigRoots: () => [root], ledgerPath: join(root, 'lease-events.jsonl'), sleep: async () => {},
      tailnetStatus: () => ({ BackendState: 'Running', Self: { HostName: 'hq', DNSName: 'hq.sim.invalid.' }, Peer: Object.fromEntries([LISTED, OUTSIDE].map((name, i) => [`nodekey:${i}`,
        { HostName: name, DNSName: `${name}.sim.invalid.`, TailscaleIPs: [`100.64.0.${i + 2}`], PublicKey: `nodekey:sim-${i}`, Online: true }])) }),
      ssh: dest => { sent.push(dest); return { status: 0 }; },
      log: (_category, event, data) => { if (event === 'secret.lease.refused') refusals.push(data.reason); },
    };
    const listed = await issueStaticLease({ id: 'brain-relay', to: LISTED }, lease), sentToListed = sent.length;
    const outside = await issueStaticLease({ id: 'brain-relay', to: OUTSIDE }, lease);

    // What cannot be mended is told once by name, however often it is asked: the server without a login, and an hour later the login that ended.
    ask(OUTSIDE); now += MIN; ask(OUTSIDE);
    const toldOutside = [...told];
    now += 60 * MIN;
    door.signin(LISTED, 'claude', false, 'brain-door.probe-hosts', ACCOUNT);
    ask(LISTED); now += MIN; ask(LISTED);
    const toldEnded = told.slice(toldOutside.length);

    const checks = {
      firstReasonIsNotMeasured: reasons[0]!.includes(`sign-in on ${LISTED} unknown — never measured there`),
      nothingLearnedKeepsIt: reasons[1] === reasons[0],
      nextTickMendsIt: reasons[2] === 'works' && probed.length === 2,
      listedServerGetsItsKey: listed.ok && sentToListed > 0,
      outsideServerGetsNone: !outside.ok && outside.reason === 'not-allowlisted' && sent.length === sentToListed && refusals.length === 1 && allowed.join() === LISTED,
      outsideToldOnceByName: toldOutside.length === 1 && toldOutside[0]!.includes(OUTSIDE),
      endedLoginToldOnceByName: toldEnded.length === 1 && toldEnded[0]!.includes(`not signed in on ${LISTED} as ${ACCOUNT}`),
    };
    ctx.recorder.event('brain-door.reasons', { checks, reasons, told });
    const wrong = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return wrong.length ? simWorldFailure(`expected every check to hold; observed ${JSON.stringify({ checks, reasons, told, listed, outside })}`, `brain reasons: ${wrong.join(', ')}`) : { ok: true };
  },
}];
