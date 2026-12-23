// COREFIX-52394-1: PR-triage on_main_closes_max must only cap the new close kind that hit it inside its triage window,
// never legacy closes (cleanup / green cell / git-exact) or the other new kind, and must expire after every_hours.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { triageFleetStep } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, type TriagePr } from '../../../kit/pr-aging/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BASE = 'first\nsecond\nthird\n';

function buildRepo(root: string) {
  const cwd = join(root, 'clone'), origin = join(root, 'origin.git');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'SimKit'], ['user.email', 'sim@example.invalid'], ['commit.gpgSign', 'false']] as const) {
    git('config', k, v);
  }
  git('remote', 'add', 'origin', origin);

  const put = (file: string, value: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), value);
  };
  const branch = (n: number, file: string, value: string) => {
    git('checkout', '-qb', `p${n}`, 'main');
    put(file, value);
    git('add', '.');
    git('commit', '-qm', `change ${n}`);
    git('checkout', '-q', 'main');
  };

  for (let i = 1; i <= 22; i++) put(`f${i}.txt`, BASE);
  git('add', '.');
  git('commit', '-qm', 'base');

  // 1..21: each modifies its own file; main later lands a larger change covering all of them (linesInMain = true).
  // 22: modifies f22.txt; main later lands the exact same patch with (CELL-22) so cleanupOf triggers legacy cleanup close.
  for (let i = 1; i <= 22; i++) branch(i, `f${i}.txt`, 'first\nsecond changed\nthird\n');
  // 23..24: share one unlanded commit (for green-cell + twin test).
  branch(23, 'green_twin.txt', 'green twin work\n');
  // 25..26: share another unlanded commit (for pure twin test).
  branch(25, 'pure_twin.txt', 'pure twin work\n');

  const landed = 'first of all\nsecond changed\nthird\nfourth\n';
  for (let i = 1; i <= 21; i++) put(`f${i}.txt`, landed);
  git('add', '.');
  git('commit', '-qm', 'Larger change (#900)');

  put('f22.txt', 'first\nsecond changed\nthird\n');
  git('add', '.');
  git('commit', '-qm', 'Land f22 (CELL-22) (#901)');

  const mapBranch = (n: number) => (n === 24 ? 23 : n === 26 ? 25 : n);
  const allIds = Array.from({ length: 26 }, (_, i) => i + 1);
  git('push', '-q', 'origin', 'main', ...allIds.map(n => `p${mapBranch(n)}:refs/pull/${n}/head`));

  return {
    cwd,
    head: (n: number) => git('rev-parse', `p${mapBranch(n)}`),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52394-1',
  title: 'on_main_closes_max scopes by close kind and expires after every_hours without blocking legacy closes',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = buildRepo(root);
    const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'queue');
    writeFileSync(queue, '');

    const { loadReadinessPolicy } = await import('../../../kit/host-readiness/index.js');
    const at = join(root, loadReadinessPolicy().repoPaths[0]!);
    mkdirSync(dirname(at), { recursive: true });
    execFileSync('ln', ['-s', repo.cwd, at]);

    const nowMs = Date.parse('2026-12-23T00:00:00Z');
    const closed = new Map<number, string>();
    const policy = livePrTriagePolicy()!;

    const runStep = async (specs: { pr: number; cell?: { id: string; status: string } | null; files?: string[] }[], hours: number) => {
      const inputs: TriagePr[] = specs.map(s => ({
        pr: s.pr,
        head: repo.head(s.pr),
        headRef: `fleet/p${s.pr}`,
        base: 'main',
        title: s.cell ? `Fix (${s.cell.id})` : `Change ${s.pr}`,
        draft: false,
        held: false,
        labels: [],
        files: s.files ?? [`f${s.pr}.txt`],
        green: null,
        reviewFail: s.cell ? false : undefined,
        olderReceipt: false,
        redSteps: [],
        landRefusals: [],
        headAt: { at: nowMs - 90 * 3_600_000, source: 'commit' },
        cell: s.cell ?? null,
      }));
      await triageFleetStep(
        { stateRoot: root },
        inputs.map(p => ({
          ...p,
          createdAt: undefined,
          number: p.pr,
          state: 'OPEN' as const,
          files: [...p.files!],
          labels: [],
          author: 'OP',
          authorLogin: 'joosung80',
        })),
        inputs,
        policy,
        new Date(nowMs + hours * 3_600_000),
        { enabled: true, force: true, started: Date.now() },
        {
          close(n, comment) { closed.set(n, comment); return { ok: true }; },
          ready: () => ({ ok: false }),
          alive: () => false,
          incidents: () => null,
          notifySuperseded: () => ({ ok: true }),
        },
        {
          queue,
          board: [],
          decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
          judge: { dispatch: () => ({ ok: false }), readOut: () => null },
          route: command => ({
            status: 'ok',
            host: 'fixture',
            exitCode: 0,
            stdout: execFileSync('sh', ['-c', command], { cwd: repo.cwd, encoding: 'utf8', env: { ...process.env, HOME: root } }),
          }),
        },
      );
    };

    // Phase 1: close 20 lines-in-main PRs across two runs (per_run.close = 10) at t = 0h and t = 0.5h.
    await runStep(Array.from({ length: 10 }, (_, i) => ({ pr: i + 1 })), 0);
    await runStep(Array.from({ length: 10 }, (_, i) => ({ pr: i + 11 })), 0.5);
    if (closed.size !== 20) {
      return simWorldFailure(`Phase 1 expected 20 closes, got ${closed.size}`, [...closed.keys()].join(','));
    }

    // Phase 2 (t = 1h, inside 24h window):
    // - #21 (lines-in-main #21) must wait for the cap.
    // - #22 (legacy cleanup close with cell CELL-22 and matching patch-id) must close.
    // - #23/#24 (legacy green-cell close on #23 while #24 shares the same head) must close #23.
    // - #25/#26 (pure twin) must close #26 because twin has its own cap separate from lines-in-main.
    closed.clear();
    await runStep([
      { pr: 21 },
      { pr: 22, cell: { id: 'CELL-22', status: 'done' } },
      { pr: 23, files: ['green_twin.txt'] },
      { pr: 24, cell: { id: 'CELL-24', status: 'green' }, files: ['green_twin.txt'] },
      { pr: 25, files: ['pure_twin.txt'] },
      { pr: 26, files: ['pure_twin.txt'] },
    ], 1);

    if (closed.has(21)) {
      return simWorldFailure('Phase 2 closed 21st lines-in-main PR inside the same 24h window', [...closed.keys()].join(','));
    }
    if (!closed.has(22)) {
      return simWorldFailure('Phase 2 blocked legacy cleanup PR #22 after 20 lines-in-main closes', [...closed.keys()].join(','));
    }
    if (!closed.has(24)) {
      return simWorldFailure('Phase 2 blocked legacy green-cell PR #24 with a twin after 20 lines-in-main closes', [...closed.keys()].join(','));
    }
    if (!closed.has(26)) {
      return simWorldFailure('Phase 2 blocked twin PR #26 after 20 lines-in-main closes', [...closed.keys()].join(','));
    }

    // Phase 3 (t = 25h, past 24h window): #21 must now close without human intervention.
    closed.clear();
    await runStep([{ pr: 21 }], 25);
    if (!closed.has(21)) {
      const book = join(home, 'pr-triage-on-main.jsonl');
      return simWorldFailure('Phase 3 kept lines-in-main PR #21 blocked past the 24h window', readFileSync(book, 'utf8'));
    }

    ctx.recorder.event('corefix.52394', { ok: true });
    return { ok: true };
  },
}];
