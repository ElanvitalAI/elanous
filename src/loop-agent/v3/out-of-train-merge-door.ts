// MAIN-OUT-OF-TRAIN-MERGE-DETECT doors for the carrier loop agent.
//
// C: no new runner · timer · script — the check rides the EXISTING tick of the carrier named in graphs/policies/out-of-train-merge.yaml
//    (`carrier: admin` → the obligation-ledger.observe body's land slot, beside LAND100-10H-CHALLENGE).
// A: policy (repo) ⊕ doors (git first-parent read via liveLandGit · <stateRoot>/land-graph ledger.jsonl + train.jsonl read ·
//    <agent home>/out-of-train-state.json · the carrier's deduped post · GATE-DESK pregate-light submit) → kit/out-of-train-merge.
//    Both ledgers absent (a host that does not land) = inert (one fact, no alert).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { emptyOutOfTrainState, outOfTrainTick, parseOutOfTrainPolicy, type OutOfTrainDoors, type OutOfTrainPolicy, type OutOfTrainState, type ReadText } from '../../kit/out-of-train-merge/index.js';

const REPO = resolve(import.meta.dir, '../../..');
export const OUT_OF_TRAIN_POLICY_PATH = join(REPO, 'graphs', 'policies', 'out-of-train-merge.yaml');
export const OUT_OF_TRAIN_STATE_FILE = 'out-of-train-state.json';

export function readOutOfTrainPolicy(path = OUT_OF_TRAIN_POLICY_PATH): { policy: OutOfTrainPolicy | null; why: string | null } {
  try {
    const r = parseOutOfTrainPolicy(readFileSync(path, 'utf8'));
    return r.policy ? { policy: r.policy, why: null } : { policy: null, why: r.errors.slice(0, 3).join(' · ') };
  } catch (e) { return { policy: null, why: e instanceof Error ? e.message : String(e) }; }
}

const readText = (path: string): ReadText => {
  try { return { ok: true, text: existsSync(path) ? readFileSync(path, 'utf8') : null }; }
  catch (e) { return { ok: false, why: e instanceof Error ? e.message : String(e) }; }
};

export interface OutOfTrainLive {
  stateRoot: string;
  /** The carrier's home (the detector state lives there). */
  home: string;
  git: OutOfTrainDoors['git'];
  /** The carrier's deduped mail (obligation-kind post): number|string = sent · null = already sent · false = failed. */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  /** The re-gate request · default = GATE-DESK pregate-light submit. */
  recheck?: OutOfTrainDoors['recheck'];
}

export function liveOutOfTrainDoors(o: OutOfTrainLive): OutOfTrainDoors {
  const statePath = join(o.home, OUT_OF_TRAIN_STATE_FILE);
  return {
    git: o.git,
    readLedger: () => readText(join(o.stateRoot, 'land-graph', 'ledger.jsonl')),
    readTrain: () => readText(join(o.stateRoot, 'land-graph', 'train.jsonl')),
    readState() {
      try {
        if (!existsSync(statePath)) return emptyOutOfTrainState();
        const v = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<OutOfTrainState> | null;
        if (!v || typeof v !== 'object' || !Array.isArray(v.pending) || !Array.isArray(v.done)) return null;
        return { head: typeof v.head === 'string' ? v.head : null, pending: v.pending, done: v.done.filter((s): s is string => typeof s === 'string') };
      } catch { return null; }
    },
    writeState(state) {
      const tmp = `${statePath}.tmp-${process.pid}`;
      try {
        mkdirSync(dirname(statePath), { recursive: true });
        writeFileSync(tmp, JSON.stringify(state));
        renameSync(tmp, statePath);
        return null;
      } catch (e) { return e instanceof Error ? e.message : String(e); }
    },
    alert(key, to, body) {
      const r = o.post(key, to, body, 'alert');
      return r === false ? 'failed' : r === null ? 'dup' : 'sent';
    },
    recheck: o.recheck ?? ((pr, sha) => {
      try {
        const gd = require('../../kit/gate-desk/live.js') as typeof import('../../kit/gate-desk/live.js');
        const { submit } = require('../../kit/gate-desk/index.js') as typeof import('../../kit/gate-desk/index.js');
        const { job } = submit(gd.liveDeskStore(o.stateRoot), gd.loadJobKinds(),
          { kind: 'pregate-light', by: 'out-of-train-merge', params: { pr: String(pr ?? 0), head: sha, regate: 'out-of-train' } }, Date.now());
        return { ok: true, job: job.key };
      } catch (e) { return { ok: false, why: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; }
    }),
  };
}

/** One detection step on the carrier's tick — facts for the tick report ([] = not this carrier). Never throws. */
export function runOutOfTrainMergeDetect(agentId: string, live: Omit<OutOfTrainLive, 'git'> & { git?: OutOfTrainDoors['git'] }, now: Date,
  o: { policy?: () => { policy: OutOfTrainPolicy | null; why: string | null } } = {}): string[] {
  try {
    const { policy, why } = (o.policy ?? readOutOfTrainPolicy)();
    if (!policy) return why && existsSync(OUT_OF_TRAIN_POLICY_PATH) ? [`OUT-OF-TRAIN 정책 거부: ${why}`] : [];
    if (policy.carrier !== agentId) return [];
    let git = live.git;
    if (!git) {
      const landGit = (require('./land-challenge-door.js') as typeof import('./land-challenge-door.js')).liveLandGit(policy.ref);
      git = (args) => landGit(args, now.getTime());
    }
    const tick = outOfTrainTick(policy, liveOutOfTrainDoors({ ...live, git }), now.getTime());
    // Force land: observe the first-parent diff on discovery, before the alert grace period.
    const c = tick.classes;
    if (c) for (const commit of [...c.pending, ...c.exempt, ...c.outOfTrain.map(o => o.commit)]) {
      if (!commit.pr || commit.firstSeenMs !== now.getTime()) continue;
      const diff = git(['diff', '--name-only', commit.sha + '^1', commit.sha]);
      if (diff.ok) {
        const { landedDiff } = require('../../land-graph/pre-rebase.js') as typeof import('../../land-graph/pre-rebase.js');
        landedDiff(live.stateRoot, { pr: commit.pr, at: new Date(commit.atMs).toISOString(), files: diff.lines });
      } else tick.facts.push('Pre-rebase diff unavailable: ' + diff.why);
    }
    return tick.facts;
  } catch (e) {
    return [`OUT-OF-TRAIN 틱 예외: ${e instanceof Error ? e.message : String(e)}`];
  }
}
