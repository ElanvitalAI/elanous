/**
 * DIRECT-LAND-IDENTITY (P0 · 12-11 스마트 영수 감사 «direct-land 의 batch-receipt · JUD hold 조회가 head 일치만 본다»).
 *
 * S: graphs/ops/direct-land.yaml asked «receipt prs[pr] == head» and «hold-<pr>-<head12>.json» — a main merge (new head, same PR change)
 *    lost its batch receipt (three preflights again), and a JUD HOLD written on the previous head of the same change did not stop the
 *    merge of the new one (a veto dodged by merging main).
 * C: «which head was measured» was used as «which change was measured» — the land graph and the review runner already ask the shared
 *    identity door (src/kit/receipt-identity · PR-own diff keyed by patch-id) and direct land did not.
 * A: both direct-land lookups ask the same door: a receipt / a HOLD of `oldHead` stands for `head` iff carries(kind, oldHead, head).
 *    The receipt also carries when its recorded `identities[pr].patchIdVerbatim` equals the head's (field names shared with
 *    RECEIPT-WRITE-IDENTITY: ownDiffId · patchIdVerbatim · base). A HOLD whose identity cannot be measured stops the merge (fail closed);
 *    a receipt whose identity cannot be measured does not carry (the preflights run).
 * 세 얼굴: 관측 = the node's stdout line (`OK batch-preflight … via=patch-id` · `STOP verdict-hold-at-merge(<file> via=…)`) in the ops-graphs
 *   ledger / 판단 근거 = graphs/policies/land-review-hold.yaml `identity:` (carry switches) ⊕ git / 수복과 인계 = no carry → the
 *   preflights run (receipt) · a carried HOLD → STOP to TRAIN-MANAGER (the graph's incident edge).
 */
import { FAST_CHECKS, heavyReason, inCut } from '../land-graph/train/fast-lane.js';
import { parseLandTrainPolicy } from '../land-graph/train/plan.js';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { carryReceipt } from '../kit/receipt-carry/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy, type IdentityMatch, type ReceiptKind, type RecordedPatchId } from '../kit/receipt-identity/index.js';

const SHA40 = /^[0-9a-f]{40}$/u;

export interface IdentityDeps {
  carries(kind: ReceiptKind, oldHead: string, head: string, recorded?: RecordedPatchId): IdentityMatch;
  isAncestor(a: string, b: string): boolean;
  nowSec(): number;
}

/** TRAIN-LIGHT batch receipt: passed · ≤ maxAgeSec old · its main an ancestor of the run's main · this PR's receipt head carries to `head`. */
export function batchReceiptCarries(raw: unknown, pr: string, head: string, main: string, maxAgeSec: number, d: IdentityDeps): { ok: true; via: string } | { ok: false; why: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, why: 'receipt is not an object' }; // null · list · number → preflights
  const r = raw as Record<string, unknown>;
  if (r.status !== 'passed') return { ok: false, why: `status ${String(r.status)}` };
  const age = d.nowSec() - Number(r.epoch ?? Number.NaN);
  if (!(age >= 0 && age < maxAgeSec)) return { ok: false, why: age < 0 ? 'epoch in the future' : 'expired' }; // a future epoch never skips the preflights
  if (typeof r.main !== 'string' || !d.isAncestor(r.main, main)) return { ok: false, why: 'receipt main not an ancestor of main' };
  const prs = (r.prs && typeof r.prs === 'object' ? r.prs : {}) as Record<string, unknown>;
  const old = typeof prs[pr] === 'string' ? String(prs[pr]).toLowerCase() : '';
  if (!SHA40.test(old)) return { ok: false, why: `PR ${pr} not in the receipt` };
  if (old === head) return { ok: true, via: 'same-head' };
  const ids = (r.identities && typeof r.identities === 'object' ? r.identities : {}) as Record<string, Record<string, unknown> | undefined>;
  const v = ids[pr]?.patchIdVerbatim;
  const m = d.carries('pregate-green', old, head, typeof v === 'string' && v ? { patchId: v, whitespaceCounts: true } : undefined);
  return m.same ? { ok: true, via: m.via } : { ok: false, why: m.reason };
}

/** JUD keeps the veto: a HOLD verdict file of this PR (hold-·jud-·judb-·jud3-·judb-security-) on this head — or on an older head of the
 *  same change — stops the merge. Unmeasured identity of an older head's HOLD = stop (fail closed). */
export function holdStops(files: ReadonlyArray<{ name: string; read: () => Record<string, unknown> | null }>, pr: string, head: string, d: IdentityDeps): { stop: false } | { stop: true; file: string; via: string } {
  const re = new RegExp(`^(?:hold|jud|judb|jud3|judb-security)-${pr}-([0-9a-f]{12})\\.json$`, 'u');
  for (const f of files) {
    const m = re.exec(f.name);
    if (!m) continue;
    const doc = f.read();
    if (!doc || String(doc.verdict ?? '').toLowerCase() !== 'hold') continue;
    if (m[1] === head.slice(0, 12)) return { stop: true, file: f.name, via: 'same-head' };
    const full = String(doc.headCommit ?? doc.head ?? '').toLowerCase();
    if (!SHA40.test(full) || !full.startsWith(m[1]!)) return { stop: true, file: f.name, via: 'older-head-unreadable' };
    const same = d.carries('review-fail', full, head);
    if (same.same) return { stop: true, file: f.name, via: same.via };
    if (same.unmeasured) return { stop: true, file: f.name, via: 'identity-unmeasured' };
  }
  return { stop: false };
}

function liveDeps(repo: string): IdentityDeps {
  const g = gitAt(repo, { timeoutMs: 60_000 });
  const id = createReceiptIdentity({ git: g, policy: () => loadReceiptIdentityPolicy(),
    ensure: (h) => { if (g(['cat-file', '-e', `${h}^{commit}`]).status !== 0) g(['fetch', '-q', 'origin', h]); } });
  return { carries: (k, o, h, rec) => id.carries(k, o, h, rec), isAncestor: (a, b) => g(['merge-base', '--is-ancestor', a, b]).status === 0, nowSec: () => Date.now() / 1000 };
}

/** CLI (graph nodes): `receipt <file> <pr> <head> <main> [--repo d]` → 0 carries · 3 none · `hold <dir> <pr> <head> [--repo d]` → 10 stop · 0. */
export function runCli(argv: readonly string[], deps?: IdentityDeps): number {
  const [sub, a, pr, head, main] = argv;
  const ri = argv.indexOf('--repo'); const repo = ri > 0 && argv[ri + 1] ? argv[ri + 1]! : process.cwd();
  if (!a || !pr || !/^[0-9]{1,7}$/u.test(pr) || !head || !SHA40.test(head)) { process.stderr.write('usage: direct-land-identity.ts receipt <file> <pr> <head> <main> | hold <dir> <pr> <head> [--repo d]\n'); return 2; }
  const d = deps ?? liveDeps(repo);
  if (sub === 'receipt') {
    if (!main || !SHA40.test(main)) return 2;
    let r: unknown;
    try { r = JSON.parse(readFileSync(a, 'utf8')) as unknown; } catch { return 3; }
    const res = batchReceiptCarries(r, pr, head, main, 5400, d); // Source: TRAIN-LIGHT 90-min receipt window (op-direct-land-v2.sh 11-23)
    const train = r as Record<string, any> | null;
    if (train?.checks === FAST_CHECKS) {
      const root = process.env.OPS_STATE_ROOT, run = process.env.OPS_RUN_DIR;
      const paths = gitAt(repo)(['diff', '--name-only', '--no-renames', '-z', main + '...' + head]);
      // GUARD-READS-CARRIED-MAIN: the train lands a check over a main that moved without touching what the PR changes or its tests read. This
      // guard still asked for the very same main, so on 12-23 the first system landing (#52024) stopped here: four PRs had landed in the 85 s before.
      const covered = () => train.main === main || carryReceipt({ repo, stateRoot: root!, pr: Number(pr), kind: 'cheap-check', oldHead: head, newHead: head, readsLater: Object.keys(train.prs ?? {}).length === 1, mainRange: { from: train.main, to: main } }).verdict === 'carry';
      const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../graphs/policies/land-train.yaml'), 'utf8'));
      if (!root || !run || !res.ok || train.by !== 'land-train' || train.prs?.[pr] !== head ||
          !SHA40.test(train.commit) || realpathSync(a) !== join(realpathSync(root), 'land-graph', 'train-receipts', train.commit.slice(0, 12) + '.json') ||
          paths.status !== 0 || heavyReason(paths.stdout.split('\0').filter(Boolean), policy, inCut(root, new Date(), policy)) || !covered()) {
        process.stdout.write('HOLD fast receipt invalid or stale. Reboard on current main.\n');
        return 75;
      }
      writeFileSync(join(run, 'fast-verified'), main);
      return 0;
    }
    if (!res.ok) { process.stdout.write(`batch-receipt none (${res.why})\n`); return 3; }
    process.stdout.write(`OK batch-preflight receipt=${a} via=${res.via} (ratchet·tsc·isolation = 합본 1회)\n`);
    return 0;
  }
  if (sub === 'hold') {
    const files = existsSync(a) ? readdirSync(a).map(name => ({ name, read: () => { try { return JSON.parse(readFileSync(join(a, name), 'utf8')) as Record<string, unknown>; } catch { return null; } } })) : [];
    const res = holdStops(files, pr, head, d);
    if (res.stop) { process.stdout.write(`STOP verdict-hold-at-merge(${join(a, res.file)} via=${res.via})\n`); return 10; }
    return 0;
  }
  return 2;
}

if (import.meta.main) process.exitCode = runCli(process.argv.slice(2));
