// Synthetic requests use the live COS mail queue and its universe-local message ledger.
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { runOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { createBody as createDspBody, type DspDeps, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { loadDecisionRouting, routeDecision } from '../../../kit/decision-routing/index.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

async function exercise(ctx: SimWorldScenarioContext, name: string, fault: 'none' | 'read' | 'write' | 'restart', simultaneous: boolean) {
  const root = join(ctx.universeRoot, name);
  const stateRoot = join(root, 'state');
  const storePath = join(root, 'msg', 'messages.db');
  mkdirSync(join(root, 'msg'), { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  const card = loadCard('steward-mail');
  let now = new Date(Date.now() + 2000);
  const store = new MsgStore(storePath, { now: () => now });
  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-40'] }] });
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  let clock = now.getTime();
  let interrupted = false;
  const failures: string[] = [];
  const deps: MailQueueDeps = {
    ...live,
    clock: () => clock,
    wait: ms => new Promise<void>(resolve => { setTimeout(() => { clock += ms; resolve(); }, 0); }),
    jev: async () => ({ word: 'decision', p: 0.9 }),
    stewardTick: async () => 'simulated tick',
    recommend: async () => null,
    queue: (seat, at) => { if (fault === 'read') { failures.push('ledger read failed'); return null; } return live.queue(seat, at); },
    readError: () => fault === 'read' ? 'ledger read failed' : null,
    post: m => { if (fault === 'write' && m.refs.includes('steward-mail:delegate')) { failures.push('ledger write failed'); return null; } return live.post(m); },
    close: (seat, ids, by, rule, ref) => { if (fault === 'restart' && !interrupted && rule.startsWith('delegate:')) { interrupted = true; failures.push('interrupted before receipt'); throw new Error('interrupted before receipt'); } return live.close(seat, ids, by, rule, ref); },
  };
  const ports = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  const incidents: unknown[] = [];
  const unreadable: string[] = [];
  const fresh = () => {
    const next = createMailQueueBody({ stateRoot, card }, deps);
    const observe = next.observe.bind(next);
    next.observe = async context => { const observation = await observe(context); incidents.push(...(observation.incidents ?? [])); if (observation.unreadable) unreadable.push(observation.unreadable); return observation; };
    return next;
  };
  let body = fresh();
  const kinds = ['hand-assign', 'org', 'kpi', 'liaison'];
  const post = (kind: string) => store.post({ from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', refs: [`decision-kind:${kind}`], body: `synthetic ${name} ${kind}` }, { dedupe: false });
  const requests = simultaneous ? await Promise.all(kinds.map(async kind => { await Promise.resolve(); return post(kind); })) : kinds.map(post);
  const reports: unknown[] = [];
  const tick = async () => { const { report } = await supervisorTick(card, body, ports, now, `${cardsRoot()}/.`); reports.push(report); };
  try {
    await tick();
    const statePath = join(agentHome(stateRoot, card.id), 'mail-queue-state.json');
    const readState = () => existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')) as { handled: Record<string, { cls: string; rule: string; answeredSeat?: string; outId?: number }> }).handled : {};
    const before = readState();
    if (fault === 'restart') { body = fresh(); now = new Date(now.getTime() + 3 * 60_000); clock = now.getTime(); await tick(); }
    const after = readState();
    const ownerMail = store.list('DSP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('steward-mail:delegate'));
    let dspActions: string[] = [];
    let inbox: unknown = null;
    if (ownerMail.length) {
      const dsp = loadCard('dsp');
      const memory = fileAgentMemory(stateRoot, dsp.id, dsp.supervisor);
      memory.setLevel('live', 'SIM', 'isolated simulation', now);
      const hints: Record<string, Hint> = {};
      const dspDeps: DspDeps = {
        readHands: () => [{ seat: 'SIM-HAND', state: 'idle', since: now.getTime() - 60_000 }],
        readCells: () => ({ version: 'sim', cells: [{ id: 'SIM-P0', title: 'synthetic task', status: 'yellow', priority: 'P0', paths: [] }] }),
        readHints: () => hints,
        hint: (cell, seat, _by, at) => { hints[cell] = { seat, until: new Date(at.getTime() + 45 * 60_000).toISOString() }; },
        unhint: cell => { const present = cell in hints; delete hints[cell]; return present; },
        modelFor: () => ({ line: 'synthetic model', tier: 'sim' }),
        post: (_key, to, text) => store.post({ from: 'DSP', to, kind: 'request', body: text }, { dedupe: false }).id,
        wake: () => 'synthetic wake',
      };
      const outcome = await tickAgent(dsp, createDspBody({ stateRoot, card: dsp }, dspDeps), { memory, post: () => null, beat: () => {}, speak: () => {} }, now);
      dspActions = [...outcome.acted];
      inbox = await runOwnInboxPass({ address: 'DSP', l0: 'OP', stateRoot, store, now, noFold: true, voice: async () => ({ reply: 'Assignment request received.', refs: [], folded: false }) });
    }
    const opMail = store.list('OP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('steward-mail:brief')).map(m => ({ id: m.id, refs: m.refs }));
    const result = { ids: requests.map(r => r.id), before, after, reports, incidents, unreadable, dspActions, inbox, opMail, ownerMail: ownerMail.map(m => ({ id: m.id, refs: m.refs, status: store.messageStatus('DSP', m.id), receipts: store.listReceipts({ messageId: m.id }).map(r => ({ recipient: r.recipient, state: r.state })) })), failures };
    ctx.recorder.event(`decision-routing:${name}`, result);
    return result;
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CEO-COORDINATOR-DECISION-ROUTING',
  title: 'Coordinator authority routing, receipts and OP supervision',
  async run(ctx) {
    const routing = loadDecisionRouting();
    if (!routing) throw new Error('decision-routing policy unreadable');
    const supervision = ['org', 'kpi', 'liaison'].map(kind => routeDecision(routing, { kind, from: 'HAND-40', fallback: 'OP' }).to);
    const normal = await exercise(ctx, 'normal', 'none', false);
    const read = await exercise(ctx, 'read-failure', 'read', false);
    const write = await exercise(ctx, 'write-failure', 'write', false);
    const concurrent = await exercise(ctx, 'concurrent', 'none', true);
    const restart = await exercise(ctx, 'restart', 'restart', false);
    const direct = normal.after[String(normal.ids[0])];
    ctx.recorder.event('decision-routing:supervision', { supervision, direct });
    // A delegate receipt proves handoff, not that the owner actually completed the request.
    const opReceipts = normal.ids.slice(1).map(id => normal.after[String(id)]?.cls);
    const routeAndAction = direct?.answeredSeat === 'DSP' && JSON.stringify(normal.dspActions) === '["assign:SIM-P0@SIM-HAND"]' && normal.ownerMail.some(mail => mail.refs?.includes(`msg:${normal.ids[0]}`)) && JSON.stringify(supervision) === '["OP","OP","OP"]' && JSON.stringify(opReceipts) === '["brief","brief","brief"]' && normal.ids.slice(1).every(id => normal.opMail.some(mail => mail.refs?.includes(`msg:${id}`))) && !normal.opMail.some(mail => mail.refs?.includes(`msg:${normal.ids[0]}`));
    const doneReceipt = normal.ownerMail.some(mail => mail.refs?.includes(`msg:${normal.ids[0]}`) && mail.receipts.some(r => r.recipient === 'DSP' && r.state === 'done'));
    const boundaries = routeAndAction && doneReceipt;
    const ledgerFailures = read.failures.includes('ledger read failed') && read.unreadable.some(line => line.includes('ledger read failed')) && Object.keys(read.after).length === 0 && write.failures.includes('ledger write failed') && write.ownerMail.length === 0 && !write.after[String(write.ids[0])] && write.ids.slice(1).every(id => write.after[String(id)]?.cls === 'brief');
    const concurrentRestart = concurrent.ownerMail.length === 1 && concurrent.ownerMail[0]?.status === 'done' && concurrent.ids.slice(1).every(id => concurrent.after[String(id)]?.cls === 'brief') && restart.failures.includes('interrupted before receipt') && !restart.before[String(restart.ids[0])] && restart.after[String(restart.ids[0])]?.answeredSeat === 'DSP' && restart.ownerMail.length === 1 && restart.ownerMail[0]?.status === 'done' && restart.ids.slice(1).every(id => restart.after[String(id)]?.cls === 'brief');
    ctx.recorder.event('decision-routing:checks', { boundaries, ledgerFailures, concurrentRestart, opReceipts });
    if (!routeAndAction) return { ok: false, reason: 'authority routing, DSP action or OP handoff differs', diff: `decision_routing_authority_boundaries_and_op_supervision: ${JSON.stringify({ direct, dspActions: normal.dspActions, ownerMail: normal.ownerMail, opMail: normal.opMail, supervision, opReceipts })}` };
    if (!doneReceipt) return { ok: false, reason: 'DSP assignment is not linked to the delegated request by a done receipt', diff: `decision_routing_authority_boundaries_and_op_supervision: expected DSP done and OP supervision; observed ${JSON.stringify({ direct, dspActions: normal.dspActions, ownerMail: normal.ownerMail, supervision, opReceipts })}` };
    if (!ledgerFailures) return { ok: false, reason: 'ledger failure handling differs', diff: `decision_routing_ledger_failures: ${JSON.stringify({ read, write })}` };
    if (!concurrentRestart) return { ok: false, reason: 'concurrency or restart receipt differs', diff: `decision_routing_concurrency_restart: ${JSON.stringify({ concurrent, restart })}` };
    return { ok: true };
  },
}];
