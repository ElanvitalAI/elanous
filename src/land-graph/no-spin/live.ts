/**
 * LAND-NO-SPIN — the live edges: the loop breaker book and the shard verdict book under <land state>/land-graph/, the PR-own diff
 * identity of the land graph (kit/receipt-identity through landReceiptIdentity), git for the base diff, the land mail door for
 * the ONE loop card, and the stacked child's state (git first: a `(#N)` squash on main = MERGED · then one governed `gh pr view`
 * per child per cache window). Every knob is graphs/policies/land-no-spin.yaml.
 */
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { landReceiptIdentity } from '../../cli/land-graph-cli.js';
import { createLoopBreaker, type LoopBreaker } from './loop-breaker.js';
import { loadNoSpinPolicy, type NoSpinPolicy } from './policy.js';
import { createShardCarry, type ShardCarry } from './verdict-carry.js';

export interface LiveNoSpin {
  breaker: LoopBreaker;
  shardCarry: ShardCarry;
  card(to: string, body: string, subject: string): void;
  loopOwner(): string;
  stackPolicy(): NoSpinPolicy['stack'];
  childState(child: number): { state: string; base: string } | null;
  baseChanged(fromMain: string, toMain: string): string[] | null;
}

const lives = new Map<string, LiveNoSpin>();

/** Loop and review-cap alerts report decisions already recorded in the train ledger. */
export function postLandMail(to: string, body: string, correlationId: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const store = openMsgStore();
  try {
    const informational = correlationId.startsWith('land-no-spin:car:') || correlationId.startsWith('land-no-spin:round-cap:');
    store.post({ from: 'land-graph', to, body, correlationId,
      kind: informational ? 'event' : 'request',
      intent: informational ? 'info' : 'request',
      needsAck: !informational,
    });
  } finally { try { (store as { close?: () => void }).close?.(); } catch { /* ignore */ } }
}

export function liveNoSpin(paths: { stateRoot: string; repo: string }): LiveNoSpin {
  const key = `${paths.stateRoot}\0${paths.repo}`;
  const hit = lives.get(key);
  if (hit) return hit;
  const home = join(paths.stateRoot, 'land-graph');
  const g = gitAt(paths.repo, { timeoutMs: 60_000 });
  const diffs = new Map<string, string[] | null>();
  const baseChanged = (a: string, b: string): string[] | null => {
    const k = `${a}..${b}`;
    if (diffs.has(k)) return diffs.get(k)!;
    const r = g(['diff', '--name-only', '--no-renames', a, b]);
    const v = r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : null;
    if (diffs.size > 2000) diffs.clear();
    diffs.set(k, v);
    return v;
  };
  const children = new Map<number, { at: number; v: { state: string; base: string } | null }>();
  const live: LiveNoSpin = {
    breaker: createLoopBreaker(() => loadNoSpinPolicy().loop, { file: join(home, 'no-spin-loops.json') }),
    shardCarry: createShardCarry({
      policy: () => loadNoSpinPolicy().carry,
      sameIdentity: (pr, a, b) => { try { return landReceiptIdentity(paths.stateRoot, paths.repo).carries(pr, 'pregate-green', a, b).same; } catch { return false; } },
      baseChanged,
      file: join(home, 'shard-verdicts.json'),
    }),
    card: (to, body, subject) => postLandMail(to, body, `land-no-spin:${subject}`),
    loopOwner: () => loadNoSpinPolicy().loop.cardOwner,
    stackPolicy: () => loadNoSpinPolicy().stack,
    childState(child) {
      // A squash merge's SUBJECT ends with `(#N)` — a body that merely mentions #N is not a merge of N.
      const landed = g(['log', 'origin/main', '--format=%s', '--fixed-strings', `--grep=(#${child})`, '--since=30.days']);
      const squashed = landed.status === 0 && landed.stdout.split('\n').some((l) => l.trimEnd().endsWith(`(#${child})`));
      const c = children.get(child);
      // a squash subject is a hint, not proof: GitHub confirms it (once — the pair is dropped right after)
      if (!squashed && c && Date.now() - c.at < loadNoSpinPolicy().stack.childStateTtlSec * 1000) return c.v; // stack.child_state_ttl_sec
      let v: { state: string; base: string } | null = null;
      try {
        const r = runGhCliWithResult(['pr', 'view', String(child), '--json', 'state,baseRefName'], { cwd: paths.repo, timeoutMs: 30_000 });
        if (r.exitCode === 0) { const j = JSON.parse(r.stdout.toString('utf8')) as { state?: string; baseRefName?: string }; if (j.state) v = { state: j.state, base: j.baseRefName ?? '' }; }
      } catch { v = null; }
      children.set(child, { at: Date.now(), v });
      return v;
    },
    baseChanged,
  };
  lives.set(key, live);
  return live;
}
