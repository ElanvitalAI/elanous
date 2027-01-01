// REPAIR-CARD-ONCE-ACROSS-RESTART (0.5.1 P2).
// Extends #50956 (REPAIR-CARD-WITHOUT-RECEIPT) across a real process restart:
// 1. Write a repair card for a failed head with no receipt row in process 1 (via liveReviewWaiverPorts + runReviewWaiver), then exit.
// 2. Reopen the same ledger in process 2: re-recording the card returns the exact same card id (name), no second card row is added,
//    and running the waiver owner again triggers no second repair launch (total launches = 1).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readReceiptPrCard, readReceiptRows } from '../../../kit/receipt/index.js';
import { loadReceiptLedgerShape, receiptLedgerPath } from '../../../kit/receipt/ledger-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CODE = resolve(import.meta.dir, '../../../..');

const childSource = `
import { writeFileSync } from 'node:fs';
import { DecisionLedger } from '${CODE}/src/decisions/decision-ledger.ts';
import { liveReviewWaiverPorts } from '${CODE}/src/cli/land-graph-cli.ts';
import { setElanousConfigDir } from '${CODE}/src/elanous-config-dir.ts';
import { loadReviewTriagePolicy } from '${CODE}/src/land-graph/review-finding-triage.ts';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '${CODE}/src/land-graph/review-hold.ts';
import { loadReviewWaiverPolicy, runReviewWaiver } from '${CODE}/src/land-graph/review-waiver.ts';

const { root, pr, head, phase } = JSON.parse(process.env.SIM_REPAIR_RESTART);
setElanousConfigDir(root);
const now = new Date('2026-12-22T03:00:00Z');
const failAt = new Date(now.getTime() - 120 * 60_000).toISOString();
const finding = 'core: the refusal path is not wired';
const info = {
  number: pr,
  head,
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: 'fix(x): y (CELL-X)',
  author: 'sim',
  files: ['src/x.ts', 'src/x.test.ts'],
  headRef: 'fleet/implement-x',
};

const live = liveReviewWaiverPorts({ stateRoot: root, now: () => now, post: () => {} });
let launches = 0;
const repairOwner = {
  ...live.repairOwner,
  cellStatus: (id) => (id === 'CELL-X' ? 'yellow' : null),
  liveHolder: () => null,
  goalRows: () => [],
  launch: (_argv, _goalsFile, logFile) => {
    launches++;
    writeFileSync(logFile, 'started\\n', { flag: 'a' });
    return { ok: true, pid: 1001 };
  },
  close: async () => false,
  pushedAt: () => new Map(),
};

let rereadCardId = null;
if (phase === 'restart') {
  const reread = repairOwner.recordCard({
    pr,
    head,
    cell: 'LAND-REPAIR-' + pr,
    status: 'launched',
    owner: 'FLEET-BATCH#1001',
    batch: 'rro-restart-dup',
    ref: 'sim-restart',
  });
  rereadCardId = 'id' in reread ? reread.id : null;
}

const hold = loadReviewHoldPolicy();
const policy = loadReviewWaiverPolicy();
const ledger = new DecisionLedger({
  stateDir: root + '/decisions',
  now: () => now,
  resolveVersion: () => ({ released: '0.5.0', dev: '0.5.1' }),
});

const result = await runReviewWaiver({
  now: () => now,
  stateRoot: root,
  listPrs: async () => [info],
  admission: (p) => reviewAdmission({
    pr: p.number,
    head: p.head,
    title: p.title,
    labels: [],
    files: p.files,
    landHold: null,
    pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
    reviews: [{
      head: p.head,
      verdict: 'FAIL',
      reviewer: 'terra',
      at: failAt,
      must: 1,
      proof: { findings: [{ text: finding, class: 'core' }] },
    }],
    waivers: readReviewWaivers(root, hold, p.number),
    carries: () => ({ same: false, unmeasured: false, reason: 'different' }),
  }, hold),
  pregate: (p) => ({ status: 'GREEN', head: p.head, carried: false }),
  review: () => ({ securityFindings: [], mustFix: [finding], reviewer: 'terra', failAt }),
  securityPathContact: () => false,
  comments: async () => [],
  comment: async () => true,
  prState: async () => 'OPEN',
  prNow: async () => ({ ...info, mergeableNow: true }),
  prUrl: () => null,
  diffStats: () => '2 files changed, 40 insertions(+), 4 deletions(-)',
  ledger,
  cardMessage: () => null,
  cardStatus: () => {},
  crownIds: () => [],
  sendBack: async () => ({ mailed: false, commented: false }),
  digest: async () => true,
  reviewHoldPolicy: () => hold,
  callLLM: null,
  reviewTriagePolicy: () => loadReviewTriagePolicy(),
  repairOwner,
}, policy, { root: root + '/graph-state' });

const cardAfter = repairOwner.repairCard(pr, head);
const launchedOutcome = result.owners.find((o) => o.pr === pr);
console.log('RESTART_RESULT ' + JSON.stringify({
  launches,
  rereadCardId,
  launchedCardId: launchedOutcome?.card ?? null,
  stage: cardAfter.stage,
  rounds: cardAfter.rounds,
  ownerKind: launchedOutcome?.kind ?? null,
  ownerStatus: launchedOutcome?.status ?? null,
  resultStatus: result.status,
  resultPath: result.path,
  waiting: result.waiting,
  held: result.held,
}));
process.exit(0);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REPAIR-CARD-ONCE-ACROSS-RESTART',
    title: 'A failed head with no receipt row keeps one repair card and one repair across process restarts',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-restart-s${ctx.seed}-`));
      try {
        const repo = join(root, 'repo');
        const state = join(root, 'state');
        mkdirSync(repo);
        mkdirSync(join(state, 'land-graph'), { recursive: true });
        mkdirSync(join(state, 'review-results'), { recursive: true });
        const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', ...args], {
          cwd: repo,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
        const commit = (file: string, text: string) => {
          writeFileSync(join(repo, file), text);
          git('add', '.');
          git('commit', '-qm', file);
          return git('rev-parse', 'HEAD');
        };
        git('init', '-q', '-b', 'main');
        commit('base.txt', 'base\n');
        git('remote', 'add', 'origin', repo);
        git('fetch', '-q', 'origin');
        git('checkout', '-q', '-b', 'topic');
        const head = commit('fix.txt', 'fix\n');
        writeFileSync(join(state, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));

        const child = join(root, 'child.ts');
        writeFileSync(child, childSource);

        const pr = 46731;
        const runChild = (phase: 'first' | 'restart') => {
          const text = execFileSync(process.execPath, [child], {
            cwd: CODE,
            encoding: 'utf8',
            // source: src/ux-sim/sim-world/supervisors/REPAIR-CARD-WITHOUT-RECEIPT.ts
            timeout: 120_000,
            env: {
              ...process.env,
              HOME: root,
              GH_REPO: '',
              SIM_REPAIR_RESTART: JSON.stringify({ root: state, pr, head, phase }),
            },
          });
          return JSON.parse(/^RESTART_RESULT (.+)$/mu.exec(text)?.[1] ?? '{}') as {
            launches: number;
            rereadCardId: string | null;
            launchedCardId: string | null;
            stage: { s: string; owner?: string; batch?: string } | null;
            rounds: number;
            ownerKind: string | null;
            ownerStatus: string | null;
          };
        };

        const first = runChild('first');
        const second = runChild('restart');

        const ledgerPath = receiptLedgerPath(state, loadReceiptLedgerShape());
        const rows = readReceiptRows<Record<string, unknown>>(ledgerPath).filter(r => r.pr === pr && r.kind === 'repair');
        const launchingRows = rows.filter(r => r.status === 'launching');
        const launchedRows = rows.filter(r => r.status === 'launched');
        const prCard = readReceiptPrCard(ledgerPath, pr);

        const observed = {
          firstLaunches: first.launches,
          secondLaunches: second.launches,
          sameCardId: !!first.launchedCardId && first.launchedCardId === second.rereadCardId,
          launchingRowCount: launchingRows.length,
          launchedRowCount: launchedRows.length,
          totalRepairRows: rows.length,
          prCardStage: prCard?.repair?.s ?? null,
          secondRounds: second.rounds,
        };
        ctx.recorder.event('repair.card.restart', { observed, first, second });

        const want = {
          firstLaunches: 1,
          secondLaunches: 0,
          sameCardId: true,
          launchingRowCount: 1,
          launchedRowCount: 1,
          totalRepairRows: 2,
          prCardStage: 'launched',
          secondRounds: 1,
        };
        if (JSON.stringify(observed) !== JSON.stringify(want)) {
          return simWorldFailure('observed ≠ expected', JSON.stringify({ observed, want, first, second }));
        }
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
