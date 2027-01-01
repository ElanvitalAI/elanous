/**
 * Fake two-host world for the handback graph (SimKit scenes + bun tests). No real host, lease, or credential is touched.
 * Each knob reproduces one failure shape seen on 12-13 (DR live drill) or listed by OP for the return run.
 */
import type { DeskJob, HandbackInput, HandbackPorts, MailPrint } from './move-handback.js';

/** Fake clock origin (arbitrary fixed instant · scenes are deterministic). */
const simEpoch = Date.parse('2026-12-11T14:40:00.000Z');

export interface FakeKnobs {
  /** `hq handback` resolves the wrong direction (hqcfg without federation.yaml / ~/.elanous on the cloud host). */
  wrongDirection?: boolean;
  /** ⑤b service lookup fails (tg-op-bot not-found · 12-13 18:18). */
  step5bNotFound?: boolean;
  /** Another holder renews between read and release (CAS race) — first attempt only. */
  leaseRace?: boolean;
  /** Telegram main poller still alive on the cloud host after services start. */
  stalePollerOnFrom?: boolean;
  /** Nexus port already taken on the primary — first start attempt only. */
  portConflictOnce?: boolean;
  /** Nexus never comes up on the primary. */
  primaryServicesDead?: boolean;
  /** Primary had unfenced writers during the gap and the return sync dropped them. */
  returnSyncDropsGapMail?: boolean;
  /** Ledger merge conflict on the first final-sync attempt. */
  syncConflictOnce?: boolean;
  /** Reviews run on the test universe / node18 → zero real verdicts (the 19:10 «fake LLM» state). */
  reviewFakeLlm?: boolean;
  /** Both hosts run land-train-serve. */
  dualTrain?: boolean;
  /** Entry point retarget fails once. */
  entryFailOnce?: boolean;
  /** Duplicate gate jobs cannot be cancelled. */
  dupJobsStuck?: boolean;
  /** State-home items missing on the primary (12-13: 15 items). */
  homeItemsMissing?: readonly string[];
  /** Cloud-only home items (host-specific `host-local.list` · 12-14 DRF-LIVE-1214c/e). */
  cloudHomeExtra?: readonly string[];
  /** Cloud backup tail age (12-14 DRF-LIVE-1214e: 85 m — the cloud tail never ran) · default 12. */
  tailAgeMin?: number;
  /** Minutes the cloud HQ served before the return (gap start) · default 360. */
  gapStartAgoMin?: number;
  /** Job kinds that no literal list knows (pregate-light · sim-scene · e4-evidence) — reconcile must still match them. */
  unknownJobKinds?: boolean;
  /** Primary desk refuses the re-submission once. */
  requeueFailOnce?: boolean;
  /** Primary services resolve to the test universe (fake LLM) — 12-13 23:01. */
  fakeUniverse?: boolean;
  /** Some cloud jobs may only be re-submitted by their owner (judge-butler) — the desk refuses ours. */
  ownerOnlyJobs?: boolean;
  /** Crown answer. */
  crown?: 'yes' | 'no' | 'timeout';
  /** Throw at this port once (process crash) — the scene then resumes. */
  crashAt?: string;
}

export interface FakeWorld {
  readonly ports: HandbackPorts;
  readonly input: HandbackInput;
  readonly state: {
    holder: string | null;
    generation: number;
    services: Record<string, boolean>;
    pollers: Record<string, number>;
    trains: string[];
    mail: Record<string, MailPrint[]>;
    upstream: string;
    vmsRunning: boolean;
    calls: string[];
    jobsDouble: number;
    jobs: Record<string, DeskJob[]>;
  };
}

export function fakeHandbackWorld(knobs: FakeKnobs = {}): FakeWorld {
  const from = 'sim-cloud';
  const to = 'sim-primary';
  const input: HandbackInput = { from, to, gapStartIso: new Date(simEpoch - (knobs.gapStartAgoMin ?? 360) * 60_000).toISOString(), crownDeadlineMin: 20, workFlow: { windowMin: 15, pollSec: 60 } };
  const cloudMail: MailPrint[] = Array.from({ length: 12 }, (_, i) => ({ id: 1000 + i, print: `cloud-${i}` }));
  const gapMail: MailPrint[] = Array.from({ length: 9 }, (_, i) => ({ id: 2000 + i, print: `primary-gap-${i}` }));
  const state: FakeWorld['state'] = {
    holder: from, generation: 9,
    services: { [from]: true, [to]: false },
    pollers: { [from]: 1, [to]: 0 },
    trains: knobs.dualTrain ? [to, from] : [to],
    mail: { [from]: [...cloudMail], [to]: [...gapMail] },
    upstream: from, vmsRunning: true, calls: [], jobsDouble: 37,
    jobs: { [from]: [], [to]: [] },
  };
  // Desks: the primary queued jobs during the gap that the cloud already ran (duplicates) · the cloud still holds a queue.
  const kinds = knobs.unknownJobKinds ? ['pregate-light', 'sim-scene', 'e4-evidence'] : ['pregate', 'pr-facts', 'test-run'];
  const gapIso = input.gapStartIso;
  const later = (m: number) => new Date(Date.parse(gapIso) + m * 60_000).toISOString();
  for (let i = 0; i < 6; i++) {
    const kind = kinds[i % kinds.length]!;
    const params = { pr: String(46000 + i), head: `h${i}` };
    state.jobs[to]!.push({ key: `to-dup-${i}`, kind, by: 'TRAIN', status: 'queued', params, submittedAt: later(5) });
    state.jobs[from]!.push({ key: `from-ran-${i}`, kind, by: 'TRAIN', status: 'done', params, submittedAt: later(6) });
  }
  for (let i = 0; i < 4; i++) {
    const kind = kinds[i % kinds.length]!;
    // two heads of the same PR queued on the cloud — only the newest is re-submitted
    state.jobs[from]!.push({ key: `from-old-${i}`, kind, by: 'TRAIN', status: 'queued', params: { pr: String(47000 + i), head: `old${i}` }, submittedAt: later(10) });
    state.jobs[from]!.push({ key: `from-new-${i}`, kind, by: 'TRAIN', status: 'queued', params: { pr: String(47000 + i), head: `new${i}` }, submittedAt: later(20) });
  }
  let clock = simEpoch;
  const once = new Set<string>();
  const first = (key: string) => { if (once.has(key)) return false; once.add(key); return true; };
  const call = (name: string) => {
    state.calls.push(name);
    if (knobs.crashAt === name && first(`crash:${name}`)) throw new SimCrash(name);
  };
  let syncedMail = false;
  const returnSync = () => {
    // Return sync = cloud snapshot merged with primary gap rows (HQ-MAIL-FENCE). The knob drops the gap rows.
    state.mail[to] = [...state.mail[from]!, ...(knobs.returnSyncDropsGapMail ? [] : state.mail[to]!)];
    syncedMail = true;
  };
  const ports: HandbackPorts = {
    observe: () => { call('observe'); return { holder: state.holder, generation: state.generation, fromReachable: true, toReachable: true,
      tailAgeMin: knobs.tailAgeMin ?? 12, mirrorAgeMin: 4, fromMail: [...state.mail[from]!], toGapMail: [...state.mail[to]!] }; },
    homeItems: () => {
      const base = ['msg', 'release', 'claims', 'config.json', 'backup-key', 'signing', 'acp-token'];
      return { from: [...base, ...(knobs.cloudHomeExtra ?? [])], to: base.filter((x) => !(knobs.homeItemsMissing ?? []).includes(x)) };
    },
    universe: () => knobs.fakeUniverse
      ? { instance: 'test', llm: 'test-fake-llm', measurement: 'launchd --config-dir = explicit root' }
      : { instance: 'prod', llm: 'codex', measurement: 'launchd env → prod' },
    trialStart: () => { call('trialStart'); return { up: 4, total: 4, failed: [] }; },
    crownRaise: () => { call('crownRaise'); return { decisionId: 'D-SIM-1' }; },
    crownWait: () => knobs.crown ?? 'yes',
    finalSync: () => {
      call('finalSync');
      if (knobs.syncConflictOnce && first('sync')) return { ok: false, conflicts: 2, measurement: 'review.jsonl id conflict 2' };
      return { ok: true, measurement: 'review 22 · waivers 11 · receipts 70 merged' };
    },
    handbackPlan: () => knobs.wrongDirection
      ? { from: 'sim-warm', to: from, measurement: 'declaration hq.standby.warm=sim-warm' }
      : { from, to, measurement: 'declaration hq.standby.cloud' },
    handbackApply: () => {
      call('handbackApply');
      if (knobs.leaseRace && first('race')) { state.generation += 1; return { ok: false, failedStep: '⑥ release old lease', measurement: 'lease changed before release' }; }
      if (knobs.step5bNotFound) { state.services[from] = false; state.pollers[from] = 0; return { ok: false, failedStep: '⑤b bootout source services', measurement: 'tg-op-bot legacy lookup not-found' }; }
      state.services[from] = false; state.pollers[from] = 0;
      returnSync();
      state.holder = to; state.generation += 1;
      return { ok: true, measurement: '①~⑦ done', mailMerged: state.mail[to]!.length };
    },
    manualHandback: (_i, gen) => {
      call('manualHandback');
      if (gen !== state.generation) return { ok: false, code: 'cas', measurement: 'generation moved' };
      state.services[from] = false; state.pollers[from] = 0;
      state.holder = null; returnSync(); state.holder = to; state.generation += 1;
      return { ok: true, measurement: 'stop units → release → return sync → acquire' };
    },
    lease: () => ({ holder: state.holder, generation: state.generation }),
    startServices: () => {
      call('startServices');
      if (knobs.primaryServicesDead) return { ok: false, up: 3, total: 4, code: 'services', measurement: 'nexus exited 1' };
      if (knobs.portConflictOnce && first('port')) return { ok: false, up: 3, total: 4, code: 'port-conflict', measurement: 'nexus port in use (trial nexus left)' };
      state.services[to] = true; state.pollers[to] = 1;
      if (knobs.stalePollerOnFrom && first('poller')) state.pollers[from] = 1;
      return { ok: true, up: 4, total: 4, measurement: 'postoffice · nexus · train-manager · telegram' };
    },
    pollers: () => ({ ...state.pollers }),
    stopPoller: (host) => { call(`stopPoller:${host}`); state.pollers[host] = 0; return { ok: true, measurement: `${host} telegram unit stopped` }; },
    entryRetarget: () => {
      call('entryRetarget');
      if (knobs.entryFailOnce && first('entry')) return { ok: false, code: 'entry', measurement: 'caddy reload timeout' };
      state.upstream = to; return { ok: true, upstream: to, measurement: `op·pub upstream=${to} · discovery host=${to} · return-pointers 4/4` };
    },
    workFlow: () => {
      call('workFlow');
      if (knobs.reviewFakeLlm || !state.services[to]) return { review: 0, pregate: 1, land: 0 };
      return { review: 2, pregate: 3, land: 1 };
    },
    trainHosts: () => [...state.trains],
    backupOnce: () => { call('backupOnce'); return { ok: true, measurement: 'tail+incr once on the returned HQ' }; },
    cleanup: () => {
      call('cleanup');
      const items = [
        { name: 'ledger-sync-launchd', ok: true, measurement: 'bootout' },
        { name: 'night-v-check', ok: true, measurement: 'stopped exact pid' },
        { name: 'w1-caps', ok: true, measurement: 'policy.json · hostCaps removed' },
      ];
      return { items };
    },
    listJobs: (_i, side) => [...state.jobs[side === 'from' ? from : to]!],
    cancelJobs: (_i, keys) => {
      call('cancelJobs');
      if (knobs.dupJobsStuck) return { ok: false, measurement: `${keys.length} queued still listed` };
      for (const j of state.jobs[to]!) if (keys.includes(j.key)) (j as { status: string }).status = 'cancelled';
      state.jobsDouble = state.jobs[to]!.filter((j) => j.status === 'queued' && j.key.startsWith('to-dup')).length;
      return { ok: true, measurement: `cancelled ${keys.length}` };
    },
    submitJobs: (_i, jobs) => {
      call('submitJobs');
      if (knobs.requeueFailOnce && first('requeue')) return { ok: false, submitted: 0, measurement: 'desk busy' };
      if (knobs.ownerOnlyJobs) {
        // half the kinds are re-submitted by their own owner (version-scoped sim-scene → judge-butler) — not a loss
        const mine = jobs.filter((j, i) => i % 2 === 0);
        for (const j of mine) state.jobs[to]!.push({ ...j, key: `requeued-${j.key}`, status: 'queued', submittedAt: later(60) });
        for (const j of jobs.filter((_, i) => i % 2 === 1)) state.jobs[to]!.push({ ...j, key: `requeued-owner-${j.key}`, status: 'queued', submittedAt: later(61) });
        return { ok: false, submitted: mine.length, ownerSkipped: jobs.length - mine.length, measurement: 'owner re-submits the rest' };
      }
      for (const j of jobs) state.jobs[to]!.push({ ...j, key: `requeued-${j.key}`, status: 'queued', submittedAt: later(60) });
      return { ok: true, submitted: jobs.length, measurement: `submitted ${jobs.length}` };
    },
    mailAfter: () => { call('mailAfter'); return syncedMail ? [...state.mail[to]!] : []; },
    mailReplay: (_i, rows) => { call('mailReplay'); state.mail[to]!.push(...rows); return { ok: true, measurement: `replayed ${rows.length}` }; },
    standbyApply: (_i, choice) => { call(`standby:${choice}`); return { ok: true, measurement: choice === 'keep' ? 'warm standby state kept' : 'symlinks and units restored' }; },
    stopVms: () => { call('stopVms'); state.vmsRunning = false; return { ok: true, measurement: 'hq-cloud · w1 TERMINATED · ledger down' }; },
    backToCloud: () => {
      call('backToCloud');
      state.services[to] = false; state.pollers[to] = 0; state.services[from] = true; state.pollers[from] = 1;
      state.holder = from; state.generation += 1; state.upstream = from;
      return { ok: true, measurement: 'promote --planned --partial --apply to cloud' };
    },
    sleep: async (ms) => { clock += ms; },
    nowMs: () => clock,
  };
  return { ports, input, state };
}

export class SimCrash extends Error {
  readonly interrupt = true;
  constructor(readonly at: string) { super(`sim crash at ${at}`); }
}
