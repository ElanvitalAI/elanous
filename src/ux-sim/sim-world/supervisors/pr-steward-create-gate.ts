// SIM-WORLD supervisors · PR-STEWARD-CREATE-GATE (CEO 12-19 16:5x · OP 조직 결정 PR-INVENTORY-RNR · A = TC · R = PR-STEWARD).
// Real entry point = the governed gh door (src/git-fs/gh-cli.ts runGhCliWithResult) every automated `gh pr create` goes through ·
// the real graphs/policies/pr-steward.yaml. Fakes are boundaries only: the gh binary (a script that counts creates), the shared
// open-PR snapshot file (gh-governor/open-prs-*.json in this universe), the author env (a run id = an agent).
// Scenes: (1) a PR without a cell id → refused · 0 creates · a reason row (2) an open PR of the same cell on another branch → 0 new
// PRs · the answer names that PR (exit 1 · no URL the caller could mistake for its own) · a routed row (3) a new cell → 1 create (4) a person's branch without a cell → 1 create (exempt)
// (5) the live umbrella cell stacks (1 create) (6) no `--head`: the checkout's branch decides (own branch 1 · other branch routed)
// (7) a missing / corrupt policy refuses an agent at the real door (reason row) · a person passes (8) repair off (ELANOUS_PR_CREATE_GATE=off) → scenes 1 and 2 each create a PR — the judge reads RED for both.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGhCliWithResult } from '../../../git-fs/gh-cli.js';
import { governorHome } from '../../../kit/gh-governor/index.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => simWorldFailure(JSON.stringify(diff), reason);

interface Observed { creates: number; ok: boolean; stdout: string; stderr: string }

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `pr-steward-gate-s${ctx.seed}`);
  const stateRoot = join(root, 'state');
  mkdirSync(governorHome(stateRoot), { recursive: true });
  const cell = `CELL-STEWARD-A${ctx.seed}`;
  const openPr = 70000 + ctx.seed;
  writeFileSync(join(governorHome(stateRoot), 'open-prs-sim.json'), JSON.stringify({ v: 1, fetchedAt: Date.parse('2026-12-19T08:00:00Z'), prs: [
    { number: openPr, headRefOid: 'a'.repeat(40), headRefName: 'fleet/implement-first', title: `first impl (${cell})`, body: `칸: ${cell}\n`, state: 'OPEN', files: [] },
    { number: openPr + 1, headRefOid: 'b'.repeat(40), headRefName: 'fleet/implement-acp-a', title: 'acp child a (ACP-PARITY)', body: '칸: ACP-PARITY\n', state: 'OPEN', files: [] },
  ] }));
  // a real checkout for the no-`--head` case: gh opens the current branch, so the gate must read it from cwd
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: root } });
  if (!existsSync(join(repo, '.git'))) {
    git('init', '-q'); git('-c', 'user.email=sim@example.invalid', '-c', 'user.name=sim', 'commit', '-q', '--allow-empty', '-m', 'seed');
  }
  const counter = join(root, 'creates.log');
  const fakeGh = join(root, 'fake-gh');
  writeFileSync(fakeGh, `#!/bin/sh\necho create >> "${counter}"\necho "https://github.com/o/r/pull/99999"\n`);
  chmodSync(fakeGh, 0o755);
  const creates = (): number => (existsSync(counter) ? readFileSync(counter, 'utf8').split('\n').filter(Boolean).length : 0);
  const agentEnv = { ELANOUS_TA_RUN_ID: `ta-run-${ctx.seed}` };
  const run = (title: string, head: string | { checkout: string }, env: Record<string, string>): Observed => {
    const before = creates();
    if (typeof head !== 'string') git('checkout', '-q', '-B', head.checkout);
    const childEnv: Record<string, string> = { HOME: root, PATH: process.env.PATH ?? '', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PR_CREATE_GATE: 'on', ...env };
    const r = runGhCliWithResult(['pr', 'create', '--draft', ...(typeof head === 'string' ? ['--head', head] : []), '--title', title, '--body', 'sim body'], {
      bin: fakeGh, cwd: typeof head === 'string' ? root : repo, env: childEnv as NodeJS.ProcessEnv,
    });
    return { creates: creates() - before, ok: r.ok, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') };
  };
  const judgeNoCell = (o: Observed): boolean => o.creates === 0 && !o.ok && /create refused/.test(o.stderr);
  const judgeSameCell = (o: Observed): boolean => o.creates === 0 && !o.ok && o.stderr.includes(`routed to open #${openPr}`) && !/\/pull\/\d+/.test(o.stdout);

  const ledger = join(stateRoot, 'pr-steward', 'create-gate.jsonl');
  const ledgerRows = () => (existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { decision: string; routedTo?: number; branch?: string }) : []);
  const rowsBefore = ledgerRows().length; // a re-run in the same universe never counts an older run's rows
  const noCell = run('tidy some things', 'fleet/implement-nocell', agentEnv);
  if (!judgeNoCell(noCell)) return fail('no-cell-not-refused', noCell);
  const sameCell = run(`second impl (${cell})`, 'fleet/implement-second', agentEnv);
  if (!judgeSameCell(sameCell)) return fail('same-cell-not-routed', sameCell);
  const fresh = run(`new work (CELL-STEWARD-B${ctx.seed})`, 'fleet/implement-fresh', agentEnv);
  if (fresh.creates !== 1 || !fresh.ok) return fail('new-cell-blocked', fresh);
  const human = run('tidy by hand', 'person/tidy', {});
  if (human.creates !== 1 || !human.ok) return fail('human-branch-gated', human);
  // umbrella cell (live policy stack_cells) with an open PR → a second child PR is created, not routed
  const umbrella = run('acp child b (ACP-PARITY)', 'fleet/implement-acp-b', agentEnv);
  if (umbrella.creates !== 1 || !umbrella.ok) return fail('umbrella-cell-routed', umbrella);
  // no `--head`: the checkout's branch decides — the open PR's own branch passes (gh answers for it) · another branch routes
  const sameBranch = run(`more (${cell})`, { checkout: 'fleet/implement-first' }, agentEnv);
  if (sameBranch.creates !== 1) return fail('no-head-same-branch-routed', sameBranch);
  const otherBranch = run(`more (${cell})`, { checkout: 'fleet/implement-third' }, agentEnv);
  if (otherBranch.creates !== 0 || !otherBranch.stderr.includes(`routed to open #${openPr}`)) return fail('no-head-other-branch-not-routed', otherBranch);
  const rows = ledgerRows().slice(rowsBefore);
  if (!rows.some(r => r.decision === 'refuse') || !rows.some(r => r.decision === 'route' && r.routedTo === openPr && r.branch === 'fleet/implement-second')
    || !rows.some(r => r.decision === 'route' && r.branch === 'fleet/implement-third')) return fail('ledger-rows-missing', rows);

  // a missing or corrupt policy at the real door → an agent's create is refused (fail closed) with a reason row · a person still passes
  const corrupt = join(root, 'pr-steward-corrupt.yaml');
  writeFileSync(corrupt, 'create_gate: { enabled: true }\n');
  for (const [label, path] of [['missing', join(root, 'no-such-policy.yaml')], ['corrupt', corrupt]] as const) {
    const before = ledgerRows().length;
    const o = run(`work (${cell}-NEW)`, `fleet/implement-${label}`, { ...agentEnv, ELANOUS_PR_STEWARD_POLICY: path });
    const added = ledgerRows().slice(before);
    if (o.creates !== 0 || o.ok || !/unreadable/.test(o.stderr) || !added.some(r => r.decision === 'refuse')) return fail(`policy-${label}-not-fail-closed`, { o, added });
    const person = run('tidy by hand', `person/${label}`, { ELANOUS_PR_STEWARD_POLICY: path });
    if (person.creates !== 1) return fail(`policy-${label}-blocked-person`, person);
  }

  // repair off → each rule's judge must read RED (a new PR is created both times)
  const offNoCell = run('tidy some things', 'fleet/implement-nocell', { ...agentEnv, ELANOUS_PR_CREATE_GATE: 'off' });
  const offSame = run(`second impl (${cell})`, 'fleet/implement-second', { ...agentEnv, ELANOUS_PR_CREATE_GATE: 'off' });
  if (judgeNoCell(offNoCell) || offNoCell.creates !== 1) return fail('repair-off-no-cell-still-green', offNoCell);
  if (judgeSameCell(offSame) || offSame.creates !== 1) return fail('repair-off-same-cell-still-green', offSame);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PR-STEWARD-CREATE-GATE', title: 'PR create gate — no cell refused · same-cell open PR routed (0 new) · new cell and person pass · gate off reads RED', run: scene },
];
