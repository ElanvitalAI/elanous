// READY-BY-BODY — the free seats of 12-22 replayed on the real sweep judge, the shipped contract and the real captain room.
// Synthetic hosts and brain rows: this proves the admission rule, not that any live host can finish work.
import { captainReadyRoom } from '../../../kit/elan-organ/captain-readiness.js';
import type { BrainEvidence, BrainRow } from '../../../kit/host-readiness/body-ready.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { liveReadinessGate, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { rowFor, sweepHostSync } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T04:00:00Z');
const at = (min: number): string => new Date(NOW - min * 60_000).toISOString();
const PASSED = ['base', 'work_tree', 'git_identity', 'eln_version', 'root_disk', 'impl_role', 'worker_identity', 'mission_launch', 'gh'];
const DIRECT = ['gh_auth', 'tsc_slot'];

const REGISTERED = '2026-12-01T00:00:00Z', NEW = '2026-12-22T05:30:00Z';
/** `unasked` = abilities no sweep has asked this host about yet (no measurement row at all). */
function fact(host: string, passed: string[], measuredMinAgo = 1, o: { registeredAt?: string; unasked?: string[] } = {}): HostFact {
  const readiness = { verdict: 'ready' as const, at: at(measuredMinAgo), passed: [...PASSED, ...passed], failed: [], repoLagH: 0 };
  const capability = Object.fromEntries(Object.entries(healMeasurements(readiness, null)).filter(([id]) => !o.unasked?.includes(id)));
  return { host, registeredAt: o.registeredAt ?? REGISTERED, roles: ['hand'], tags: ['role:hand', 'billing:fixed'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1,
    ncpu: 8, note: null, source: 'ledger', state: 'active', registryHealth: 'ready', readiness, capability };
}
const brain = (host: string, provider: string, account: string, o: Partial<BrainRow> = {}): BrainRow =>
  ({ host, provider, account, factAccount: account, signedIn: null, signinAt: null, lastOkAt: null, lastFail: null, hold: null, ...o });

/** The fixed worker's relay, as the periodic sweep itself records it. */
function relayMeasured(probe: string): boolean {
  const policy = loadReadinessPolicy();
  const h = fact('relay-worker', []);
  const r = sweepHostSync({ policy, done: null, now: () => new Date(NOW) }, h,
    () => ({ status: 0, stdout: probe, stderr: '', startMs: NOW, endMs: NOW }));
  return !!rowFor(r, undefined, policy)?.passed?.includes('relay_status');
}

export function bodyReadyScene(nowMs = NOW) {
  const answered = { lastOkAt: at(5) }, login = { signedIn: true, signinAt: at(5) };
  const hosts = [
    fact('no-login-no-harvest', []), fact('no-login-harvest', ['hq_harvest']), fact('no-type-check-seat', ['gh_auth', 'hq_harvest']),
    fact('brain-never-measured', DIRECT, 1, { unasked: ['relay_status'] }), fact('only-default-account', DIRECT), fact('answer-too-old', DIRECT),
    fact('one-brain-held', DIRECT), fact('login-only', DIRECT), fact('relay-only', [...DIRECT, 'relay_status']), fact('sweep-too-old', DIRECT, 24 * 60),
    fact('harvest-never-asked', [], 1, { unasked: ['hq_harvest'] }), fact('new-harvest-never-asked', [], 1, { registeredAt: NEW, unasked: ['hq_harvest'] }),
    fact('new-brain-never-measured', DIRECT, 1, { registeredAt: NEW }), fact('one-sweep-missed', DIRECT, 17), fact('sweeps-missed', DIRECT, 40),
    fact('brain-check-late', DIRECT), fact('late-then-failed', DIRECT), fact('late-then-signed-out', DIRECT),
  ];
  const brains: BrainEvidence = { maxAgeS: 7200, skewS: 120, rows: [
    ...['no-login-no-harvest', 'no-login-harvest', 'no-type-check-seat', 'sweep-too-old', 'harvest-never-asked', 'new-harvest-never-asked', 'one-sweep-missed', 'sweeps-missed'].map(h => brain(h, 'agy', '*', answered)),
    brain('only-default-account', 'codex', '*', login), brain('only-default-account', 'codex', 'default', answered),
    brain('answer-too-old', 'agy', '*', { lastOkAt: at(600) }),
    brain('one-brain-held', 'agy', '*', { ...answered, hold: 'quota' }), brain('one-brain-held', 'codex', 'team', answered),
    brain('login-only', 'grok', '*', login), brain('brain-check-late', 'grok', '*', { signedIn: true, signinAt: at(200) }),
    brain('late-then-failed', 'grok', '*', { signedIn: true, signinAt: at(200), lastFail: { at: at(190), class: 'auth' } }),
    brain('late-then-signed-out', 'grok', '*', { signedIn: false, signinAt: at(130), lastOkAt: at(200) }),
  ] };
  const gate = liveReadinessGate(NOW);
  const slots = Object.fromEntries(hosts.map(h => [h.host, 1]));
  const room = captainReadyRoom({ slots, skipped: [] }, { hosts }, 'fleet-goal', brains, nowMs, gate);
  return { open: Object.keys(room.slots), skipped: room.skipped };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-READY-BY-BODY-PROOF',
  title: 'A host is a free seat only for a body it can finish: fresh abilities, one brain, one way to deliver',
  async run(ctx) {
    const { open, skipped } = bodyReadyScene();
    const why = (host: string) => skipped.find(s => s.startsWith(host + ':')) ?? '';
    const wantOpen = ['no-login-harvest', 'no-type-check-seat', 'brain-never-measured', 'one-brain-held', 'login-only', 'relay-only', 'harvest-never-asked', 'one-sweep-missed', 'brain-check-late'];
    const wantWhy: [string, string][] = [['no-login-no-harvest', 'no delivery path'], ['new-brain-never-measured', 'agy: never measured'],
      ['new-harvest-never-asked', 'harvest lacks hq_harvest'],
      ['only-default-account', 'codex: no usable account named'], ['answer-too-old', 'agy: evidence is stale'], ['late-then-failed', 'grok: evidence is stale'], ['late-then-signed-out', 'grok: evidence is stale'], ['sweeps-missed', 'missing root_disk (last pass 40m ago)'], ['sweep-too-old', 'readiness stale']];
    const wrong = [
      ...(JSON.stringify(open) === JSON.stringify(wantOpen) ? [] : [`open ${open.join(',')}`]),
      ...wantWhy.flatMap(([host, text]) => why(host).includes(text) ? [] : [`${host}: ${why(host) || 'admitted'}`]),
      ...(relayMeasured('relay_session=ok') && !relayMeasured('epoch=1') ? [] : ['a fixed worker’s relay answer was not recorded']),
    ];
    ctx.recorder.event('ready-by-body', { open, skipped });
    return wrong.length ? simWorldFailure(wrong.join(' | ')) : { ok: true };
  },
}, {
  id: 'GOAL-READY-BY-BODY-GRACE-ENDS',
  title: 'After its grace a login closes only when it was asked and failed, and HEAL hears about it a day before',
  async run(ctx) {
    const { bodyReady, bodyTransition, graceNotices } = await import('../../../kit/host-readiness/body-ready.js');
    const contract = liveReadinessGate(NOW).contract!;
    const ended = { ...contract, bodies: { ...contract.bodies!, signedInPassesUntilMs: NOW } };
    const f = fact('worker', DIRECT);
    const evidence = (o: Partial<BrainRow>): BrainEvidence => ({ maxAgeS: 7200, skewS: 120, rows: [brain('worker', 'grok', '*', o)] });
    const login = evidence({ signedIn: true, signinAt: at(5) });
    const asked = evidence({ signedIn: true, signinAt: at(5), lastFail: { at: at(-1), class: 'auth' } });
    const askedBefore = evidence({ signedIn: true, signinAt: at(5), lastFail: { at: at(30), class: 'timeout' } });
    const got = [bodyReady(f, 'subagent', login, NOW, contract), bodyReady(f, 'subagent', login, NOW, ended), bodyReady(f, 'subagent', askedBefore, NOW, ended),
      bodyReady(f, 'subagent', asked, NOW, ended), bodyReady(f, 'subagent', evidence({ lastOkAt: at(5) }), NOW, ended)].map(v => `${v.open}/${v.provisional}`);
    const soon = (h: number) => ({ ...contract, bodies: { ...contract.bodies!, signedInPassesUntilMs: NOW + h * 3_600_000 } });
    const told = [graceNotices([f], login, NOW, soon(contract.bodies!.graceNoticeH + 1)), graceNotices([f], login, NOW, soon(contract.bodies!.graceNoticeH - 1)),
      graceNotices([f], evidence({ lastOkAt: at(5) }), NOW, soon(1))].map(n => n.map(x => x.host).join());
    const shut = bodyTransition('worker', true, bodyReady(f, 'subagent', asked, NOW, ended));
    const said = (shut?.brains as { brain: string; at: string | null; why: string }[] | undefined)?.find(b => b.brain === 'grok');
    if (said?.at !== at(-1) || !said.why.includes('last failure auth')) return simWorldFailure(`the closing event does not say what failed when: ${JSON.stringify(shut)}`);
    if (bodyTransition('worker', false, bodyReady(f, 'subagent', asked, NOW, ended))) return simWorldFailure('an unchanged body was announced again');
    ctx.recorder.event('ready-by-body-grace', { got, told, shut });
    const want = 'true/true true/true true/true false/false true/false | ,worker,';
    const have = `${got.join(' ')} | ${told.join()}`;
    return have === want ? { ok: true } : simWorldFailure(have);
  },
}];
