// MAIN-OUT-OF-TRAIN-MERGE-DETECT doors for the carrier loop agent.
//
// C: no new runner · timer · script — the check rides the EXISTING tick of the carrier named in graphs/policies/out-of-train-merge.yaml
//    (`carrier: admin` → the obligation-ledger.observe body's land slot, beside LAND100-10H-CHALLENGE).
// A: policy (repo) ⊕ doors (git first-parent read via liveLandGit · <stateRoot>/land-graph ledger.jsonl + train.jsonl read ·
//    <agent home>/out-of-train-state.json · the carrier's deduped post · GATE-DESK pregate-light submit) → kit/out-of-train-merge.
//    Both ledgers absent (a host that does not land) = inert (one fact, no alert).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { emptyOutOfTrainState, outOfTrainTick, parseOutOfTrainPolicy, type OutOfTrainDoors, type OutOfTrainPolicy, type OutOfTrainState, type ReadText, type SeenCommit } from '../../kit/out-of-train-merge/index.js';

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
  /** Optional PR login resolver (defaults to local pr-meta.json + gh pr view when a GitHub remote exists). */
  prLogin?: OutOfTrainDoors['prLogin'];
  /** Optional landing server resolver (defaults to stateRoot land-graph receipts). */
  landingServer?: OutOfTrainDoors['landingServer'];
}

function readJsonRecord(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null;
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

function serverFromReceipt(r: Record<string, unknown> | null): string | null {
  if (!r) return null;
  for (const k of ['server', 'host', 'actualHost'] as const) {
    const v = r[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

function defaultLandingServer(stateRoot: string, commit: SeenCommit): string | null {
  const lg = join(stateRoot, 'land-graph');
  const sha12 = commit.sha.slice(0, 12);
  const candidates = [
    join(lg, 'train-receipts', `${sha12}.json`),
    join(lg, 'land-receipts', `${sha12}.json`),
    join(lg, 'land-receipts', `${commit.sha}.json`),
    ...(commit.pr !== null ? [
      join(lg, 'land-receipts', `${commit.pr}.json`),
      join(lg, 'smart-merge', `${commit.pr}-${sha12}.json`),
    ] : []),
  ];
  for (const path of candidates) {
    const srv = serverFromReceipt(readJsonRecord(path));
    if (srv) return srv;
  }
  return null;
}

function defaultPrLogin(stateRoot: string, pr: number, git: OutOfTrainDoors['git']): string | null {
  const meta = readJsonRecord(join(stateRoot, 'loop-agents', 'judge-butler', 'pr-meta.json'));
  const entry = meta?.[String(pr)];
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    const mergedBy = rec.mergedBy;
    if (typeof mergedBy === 'string' && mergedBy.trim()) return mergedBy.trim();
    if (mergedBy && typeof mergedBy === 'object' && !Array.isArray(mergedBy)) {
      const login = (mergedBy as Record<string, unknown>).login;
      if (typeof login === 'string' && login.trim()) return login.trim();
    }
  }
  const remote = git(['remote', 'get-url', 'origin']);
  if (!remote.ok || !remote.lines.some(l => /github\.com/iu.test(l))) return null;
  try {
    const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
    const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'mergedBy', '--jq', '.mergedBy.login // ""'], {
      timeoutMs: 5_000,
    });
    if (r.ok) {
      const login = (typeof r.stdout === 'string' ? r.stdout : r.stdout.toString('utf8')).trim();
      if (login) return login;
    }
  } catch { /* fail open to committer / not known */ }
  return null;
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
    prLogin: o.prLogin ?? ((pr) => defaultPrLogin(o.stateRoot, pr, o.git)),
    landingServer: o.landingServer ?? ((commit) => defaultLandingServer(o.stateRoot, commit)),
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
