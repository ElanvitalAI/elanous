// RECEIPT-WRITE-IDENTITY scenes — the WRITE side of the smart receipt, end to end on a real git repo:
//   gate desk pregate-light (runPregateLightJob ⊕ the live writer pregateIdentityWriter) writes a GREEN that records its identity
//   (base ⊕ patchIdVerbatim ⊕ identities[<pr>]) and puts one `pregate` row into the receipt ledger → the PR merges main (new head,
//   same own diff) → the land reader (reuseByIdentity ⊕ no-spin pregateCarryTouched — the train's receipt lookup) carries that GREEN
//   with no new pregate · the old receipt shape (no base) is refused by the same reader · an own-diff change is never carried ·
//   a remote hand's lane delivered to HQ (deliverReceipt) becomes a ledger row with its recorded identity.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { trainReceipt } from '../../../land-graph/train/live.js';
import { simCli } from '../../in-process-cli.js';
import { pregateIdentityWriter, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { pregateLaneDir, readReceiptRows, writePregateReceipt } from '../../../kit/receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { EMPTY_OWN_DIFF_ODI } from '../../../kit/receipt/write-identity.js';
import { packB64 } from '../../../kit/work-pull/pregate-receipt-deliver.js';
import type { SimWorldScenario } from '../types.js';

const PR = 45201;

/** A repo with origin/main: base M0 → PR commit A (own file) → main moves (unrelated file) → B = A merged with main (same own diff)
 *  → C = B plus one more own line (own diff changed). */
export function identityRepo(root: string): { repo: string; A: string; B: string; C: string } {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 's@x', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 's@x' } }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'core.ts'), 'export const core = 1;\n');
  writeFileSync(join(repo, 'other.ts'), 'export const other = 1;\n');
  g('add', '.'); g('commit', '-qm', 'M0');
  g('checkout', '-qb', 'pr');
  writeFileSync(join(repo, 'feature.ts'), 'export const feature = 1;\n');
  // ee8e07f6cd: affected-root carry must read the focused test named by the receipt.
  writeFileSync(join(repo, 'feature.test.ts'), "import { feature } from './feature';\nexport const observed = feature;\n");
  g('add', '.'); g('commit', '-qm', 'A');
  const A = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'main');
  writeFileSync(join(repo, 'other.ts'), 'export const other = 2;\n');
  g('commit', '-qam', 'M1');
  g('update-ref', 'refs/remotes/origin/main', 'main');
  g('checkout', '-q', 'pr');
  g('merge', '-q', '--no-edit', 'main');
  const B = g('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'feature.ts'), 'export const feature = 2;\n');
  g('commit', '-qam', 'C');
  const C = g('rev-parse', 'HEAD');
  return { repo, A, B, C };
}

const passingRemote = (head: string) => ({ kind: 'done' as const, rc: 0, stderr: '',
  stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({ head, grade: 'L2', focused: ['feature.test.ts'], steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }], focusedRaw: 'ok 1' })}\n__GATE_DESK_PREGATE_END__\n` });

function deskJob(head: string): Job {
  return { key: `pregate-light-sim-${head.slice(0, 8)}`, kind: 'pregate-light', by: 'OP', params: { pr: String(PR), head }, host: 'sim-host', attempt: 1,
    status: 'running', submittedAt: '2026-12-11T00:00:00Z' } as unknown as Job;
}

/** The live land deps the train serve holds (defaultLandDeps · land.graph.repo = the scene repo · ELANOUS_SEAT_STATE = the scene seat
 *  state), asked the train's ONE receipt question (trainReceipt): same-head GREEN, else an older head carried by identity ⊕ no-spin. */
async function withLand<T>(root: string, seatState: string, repo: string, run: (d: ReturnType<typeof defaultLandDeps>) => T | Promise<T>): Promise<T> {
  const cfg = join(root, 'cfg');
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(cfg, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
  const saved = { seat: process.env.ELANOUS_SEAT_STATE, green: process.env.ELANOUS_PREGATE_GREEN_DIR, hq: process.env.ELANOUS_HQ_ROOT };
  process.env.ELANOUS_SEAT_STATE = seatState;
  delete process.env.ELANOUS_PREGATE_GREEN_DIR; delete process.env.ELANOUS_HQ_ROOT;
  setElanousConfigDir(cfg);
  try { return await run(defaultLandDeps({ stateRoot: join(root, 'land-state') })); } finally {
    resetElanousConfigDir();
    for (const [k, v] of [['ELANOUS_SEAT_STATE', saved.seat], ['ELANOUS_PREGATE_GREEN_DIR', saved.green], ['ELANOUS_HQ_ROOT', saved.hq]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECEIPT-WRITE-IDENTITY',
  title: 'A gate-desk GREEN records its own-diff identity and a ledger row; a main-merge head carries it with no new pregate, an own-diff change does not',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'receipt-write-identity-'));
    const { repo, A, B, C } = identityRepo(root);
    const stateRoot = join(root, 'state');
    const seatState = join(root, 'seat-state');
    const remoteRuns: string[] = [];   // the external execution boundary: every remote pregate the gate desk starts
    const writer = pregateIdentityWriter(stateRoot, gitAt(repo, { timeoutMs: 60_000 }));
    const gate = (head: string) => runPregateLightJob(deskJob(head), { stateRoot, seatState, timeoutMs: 60_000, ratchet: null, ...writer,
      ensureCommit: () => ({ ok: true }), runRemote: (h) => { remoteRuns.push(h); return passingRemote(h); } });
    // The train's re-gate loop, head by head: ask the train's receipt door → none → the gate desk runs pregate-light on that head.
    const asked: Record<string, string | null> = {};
    await withLand(root, seatState, repo, (d) => {
      for (const [name, head] of [['A', A], ['B', B], ['C', C]] as const) {
        const got = trainReceipt(d, PR, head);
        asked[name] = got ? ('reusedFrom' in got && typeof got.reusedFrom === 'string' ? `carried:${got.reusedFrom.slice(0, 8)}` : 'same-head') : null;
        if (!got) gate(head);
      }
    });
    // An empty own diff (PR head = a main commit · identity «empty») is a lane too: one row, odi = EMPTY_OWN_DIFF_ODI, a re-put folds.
    const M0 = execFileSync('git', ['-C', repo, 'merge-base', 'origin/main', A], { encoding: 'utf8' }).trim();
    const emptyJob = { ...deskJob(M0), params: { pr: String(PR + 2), head: M0 } } as Job;
    runPregateLightJob(emptyJob, { stateRoot, seatState, timeoutMs: 60_000, ratchet: null, ...writer, ensureCommit: () => ({ ok: true }), runRemote: (h) => passingRemote(h) });
    const emptyLane = join(pregateLaneDir('PREGATE-GREEN', seatState), `${PR + 2}-${M0.slice(0, 12)}-sim-host`);
    const emptyAgain = writer.ledgerRow?.(emptyLane) ?? '';
    const laneA = join(pregateLaneDir('PREGATE-GREEN', seatState), `${PR}-${A.slice(0, 12)}-sim-host`);
    const raw = JSON.parse(readFileSync(join(laneA, 'receipt.json'), 'utf8')) as Record<string, any>;
    const rows = readReceiptRows<Record<string, unknown>>(receiptLedgerPath(stateRoot, loadReceiptLedgerShape()));
    const base = execFileSync('git', ['-C', repo, 'merge-base', 'origin/main', A], { encoding: 'utf8' }).trim();
    ctx.recorder.event('receipt.write-identity', { emptyAgain, asked, remoteRuns: remoteRuns.map(h => h.slice(0, 8)), base: raw.base, odi: raw.patchIdVerbatim, rows: rows.length });
    const ok = raw.base === base && /^[0-9a-f]{40}$/u.test(raw.patchIdVerbatim ?? '')
      && raw.identities?.[String(PR)]?.ownDiffId === raw.patchIdVerbatim && raw.identities?.[String(PR)]?.base === base
      // A: no receipt → 1 run · B (main merged): carried from A → 0 runs · C (own line changed): not carried → 1 run
      && asked.A === null && asked.B === `carried:${A.slice(0, 8)}` && asked.C === null && remoteRuns.length === 2 && remoteRuns[0] === A && remoteRuns[1] === C
      && rows.length === 3 && rows.every(r => r.kind === 'pregate' && r.status === 'GREEN')
      && rows[0]!.odi === raw.patchIdVerbatim && rows[0]!.head === A && rows[1]!.head === C && rows[1]!.odi !== rows[0]!.odi
      && rows[2]!.pr === PR + 2 && rows[2]!.odi === EMPTY_OWN_DIFF_ODI && /\(twin\)/u.test(emptyAgain);
    return ok ? { ok: true } : { ok: false, reason: 'train receipt door: A gated · B carried (0 runs) · C gated · identity ⊕ ledger rows', diff: JSON.stringify({ asked, remoteRuns, raw: { base: raw.base, pv: raw.patchIdVerbatim, identities: raw.identities }, base, rows }) };
  },
}, {
  id: 'RECEIPT-WRITE-IDENTITY-EDGE',
  title: 'The pre-12-11 receipt shape (no base) is never carried; a remote hand lane delivered to HQ becomes a ledger row with its recorded identity',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'receipt-write-identity-edge-'));
    const { repo, A, B, C } = identityRepo(root);
    // (1) the old gate-desk shape — no base, no patch-id: the train's receipt door refuses the carry (what re-pregated every main merge)
    const seatState = join(root, 'seat-state');
    const oldLane = join(pregateLaneDir('PREGATE-GREEN', seatState), `${PR}-${A.slice(0, 12)}-sim-host`);
    writePregateReceipt(oldLane, { pr: PR, head: A, host: 'sim-host', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', focused: ['feature.test.ts'], rawDir: oldLane, steps: [{ name: 'focused', exit: 0 }] },
      { pr: PR, head: A, host: 'sim-host', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const before = await withLand(root, seatState, repo, (d) => trainReceipt(d, PR, B));
    // (2) a remote hand's pregate.py lane (records patchIdVerbatim · bytes bound by SUMMARY sha) pushed through the real CLI word
    //     `eln work pregate-receipt` (its own process): the first put fails (ledger unwritable) → the re-push («already») writes the row.
    const id = createReceiptIdentity({ git: gitAt(repo, { timeoutMs: 60_000 }), policy: loadReceiptIdentityPolicy });
    const measured = id.of(A);
    const pv = measured.ok ? measured.patchId : '';
    const rLane = join(root, 'remote', `${PR}-${A.slice(0, 12)}-hand-1`);
    writePregateReceipt(rLane, { pr: PR, head: A, host: 'hand-1', status: 'LIGHT_PASS_NOT_FULL_GATE', patchIdVerbatim: pv, base: measured.ok ? measured.mergeBase : '' },
      { pr: PR, head: A, host: 'hand-1', status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const hqGreen = pregateLaneDir('PREGATE-GREEN', join(root, 'hq'));
    const state = join(root, 'cli-state');
    const ledgerPath = receiptLedgerPath(state, loadReceiptLedgerShape());
    const push = async () => {
      const run = await simCli(['work', 'pregate-receipt', '--pr', String(PR), '--head', A, '--host', 'hand-1', '--receipt-b64', packB64(readFileSync(join(rLane, 'receipt.json'))),
        '--summary-b64', packB64(readFileSync(join(rLane, 'SUMMARY.json'))), '--json'],
      { mode: 'spawn', stateRoot: state, allowPaths: [['work', 'pregate-receipt']], timeoutMs: 120_000, env: { ELANOUS_PREGATE_GREEN_DIR: hqGreen } });
      return { rc: run.exitCode, out: JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as { state?: string; ledgerRow?: string } };
    };
    // (3) collect: a lane another hand kept (PR2 @ C) that HQ lacks, pulled by the real `eln work pregate-receipt --collect` from a
    //     mounted host dir — first collect with the ledger unwritable (delivered · no row), the next collect («already») writes it.
    const PR2 = PR + 1;
    const cId = id.of(C);
    const pvC = cId.ok ? cId.patchId : '';
    const hand2 = join(root, 'hand-2', 'PREGATE-GREEN');
    writePregateReceipt(join(hand2, `${PR2}-${C.slice(0, 12)}-hand-2`), { pr: PR2, head: C, host: 'hand-2', status: 'LIGHT_PASS_NOT_FULL_GATE', patchIdVerbatim: pvC },
      { pr: PR2, head: C, host: 'hand-2', status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const collect = async () => {
      const run = await simCli(['work', 'pregate-receipt', '--collect', '--from-dir', hand2, '--json'],
        { mode: 'spawn', stateRoot: state, allowPaths: [['work', 'pregate-receipt']], timeoutMs: 120_000, env: { ELANOUS_PREGATE_GREEN_DIR: hqGreen } });
      return { rc: run.exitCode, out: JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as { delivered?: number } };
    };
    mkdirSync(ledgerPath, { recursive: true });   // the ledger path is a directory → the first put fails (never the delivery)
    const first = await push();
    const firstCollect = await collect();
    rmSync(ledgerPath, { recursive: true, force: true });
    const second = await push();
    const third = await push();
    const secondCollect = await collect();
    const thirdCollect = await collect();   // a re-collect after the row exists: no second row (twin fold)
    const rows = readReceiptRows<Record<string, unknown>>(ledgerPath);
    ctx.recorder.event('receipt.write-identity.edge', { beforeCarried: before !== null, first: first.out, second: second.out, third: third.out, firstCollect: firstCollect.out, secondCollect: secondCollect.out, thirdCollect: thirdCollect.out, rows: rows.length });
    const pushRow = rows.find(r => r.pr === PR);
    const collectRow = rows.find(r => r.pr === PR2);
    const ok = before === null && first.rc === 0 && first.out.state === 'delivered' && !/^ledger pregate:/u.test(first.out.ledgerRow ?? '')
      && second.out.state === 'already' && /^ledger pregate:/u.test(second.out.ledgerRow ?? '') && /\(twin\)/u.test(third.out.ledgerRow ?? '')
      && firstCollect.rc === 0 && firstCollect.out.delivered === 1 && secondCollect.rc === 0 && secondCollect.out.delivered === 0 && thirdCollect.rc === 0
      && rows.length === 2 && rows.filter(r => r.pr === PR2).length === 1 && pushRow?.odi === pv && pushRow.head === A && collectRow?.odi === pvC && collectRow.head === C;
    return ok ? { ok: true } : { ok: false, reason: 'old shape refused ⊕ real push and collect: a failed first put is recovered by the next delivery · twin fold', diff: JSON.stringify({ before, first, second, third, firstCollect, secondCollect, rows }) };
  },
}];
