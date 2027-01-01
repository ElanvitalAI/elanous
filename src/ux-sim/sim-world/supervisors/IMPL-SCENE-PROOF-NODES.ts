import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { runProveImpl } from '../../../kit/goal-contract/prove.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PROVE_UNIT_PATH = join(REPO, 'graphs/units/prove-impl.yaml');
const IMPLEMENT_LOOP_PATH = join(REPO, 'graphs/implement-loop.yaml');

const fail = (reason: string, data?: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  ...(data !== undefined ? { diff: typeof data === 'string' ? data : JSON.stringify(data) } : {}),
}) as SimWorldScenarioOutcome;

function initGitRepo(cwd: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Simulation');
  git('config', 'user.email', 'simulation@example.com');
  writeFileSync(join(cwd, 'README.md'), 'init\n');
  git('add', 'README.md');
  git('commit', '-m', 'init');
  writeFileSync(join(cwd, 'src.ts'), 'export const v = 1;\n');
  git('add', 'src.ts');
  git('commit', '-m', 'feature');
}

function runCli(configDir: string, args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnElanousSync(['--config-dir', configDir, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: res.status, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Structural check: graphs/units/prove-impl.yaml exists and graphs/implement-loop.yaml wires implement -> prove-impl -> gate
  if (!existsSync(PROVE_UNIT_PATH)) return fail('missing-prove-impl-unit', PROVE_UNIT_PATH);
  const loopParsed = parseGraphTemplateYaml(readFileSync(IMPLEMENT_LOOP_PATH, 'utf8'), 'implement-loop.yaml');
  if (loopParsed.errors.length || !loopParsed.template) return fail('invalid-implement-loop', loopParsed.errors);
  const hasProveNode = loopParsed.template.nodes.some((n) => n.kind === 'subgraph' && n.call === 'prove-impl@1');
  if (!hasProveNode) return fail('implement-loop-missing-prove-impl-node');

  // 2. Real CLI `eln goal prove` exists and refuses invalid/empty inputs with zero state changes (E1)
  const emptyDir = join(ctx.universeRoot, 'empty');
  mkdirSync(emptyDir, { recursive: true });
  const cfgEmpty = join(ctx.universeRoot, 'cfg-empty');
  mkdirSync(cfgEmpty, { recursive: true });
  const missingRes = runCli(cfgEmpty, ['goal', 'prove', '--contract', join(emptyDir, 'MISSING.md'), '--json'], emptyDir);
  if (missingRes.stderr.includes("unknown command 'goal'")) return fail('unknown-command-goal', missingRes.stderr.trim());
  if (missingRes.status === 0) return fail('expected-refusal-on-missing-contract', missingRes);
  const emptyLedger = join(cfgEmpty, 'land-graph', 'receipts.jsonl');
  if (existsSync(emptyLedger)) return fail('state-changed-on-refusal', emptyLedger);

  // 3. Red core scene returns to implement · pinned edge is fixed by scene-author · same ownDiffId is not re-proved
  const repo = join(ctx.universeRoot, 'repo');
  mkdirSync(repo, { recursive: true });
  initGitRepo(repo);

  const contract: GoalContract = {
    contract: 'goal-contract@1',
    goal: 'IMPL-SCENE-PROOF-NODES-TEST',
    core: [{ id: 'C1', claim: 'Core proof must pass', security4: 'none', proof: { kind: 'synthetic', ref: 'bun -e "process.exit(0)"', status: 'exists' } }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: 'Pinned edge', expect: 'pinned', proof: { kind: 'synthetic', ref: 'bun -e "process.exit(1)"', status: 'exists' } }],
    universe: [{ id: 'U1', universe: 'test', event: 'Synthetic test', proof: { kind: 'synthetic', ref: 'bun -e "process.exit(0)"', status: 'exists' } }],
  };
  const goalFile = join(repo, 'GOAL.md');
  writeFileSync(goalFile, `# TEST\n\n${contractDocumentBlock(contract)}\n`);

  const cfgRepo = join(ctx.universeRoot, 'cfg-repo');
  mkdirSync(cfgRepo, { recursive: true });
  const firstRun = runCli(cfgRepo, ['goal', 'prove', '--contract', goalFile, '--cwd', repo, '--json'], repo);
  if (firstRun.status !== 0) return fail('first-prove-failed', { status: firstRun.status, stdout: firstRun.stdout, stderr: firstRun.stderr });

  const firstJson = JSON.parse(firstRun.stdout) as { outcome?: string; reused?: boolean; odi?: string; pinnedFixed?: number };
  if (firstJson.outcome !== 'ready' || firstJson.reused !== false || !firstJson.odi) {
    return fail('unexpected-first-prove-result', firstJson);
  }

  // Second run on the same commit (same ownDiffId) must reuse receipt without re-proving
  const ledgerPath = join(cfgRepo, 'land-graph', 'receipts.jsonl');
  const secondRes = await runProveImpl({ goalFile, cwd: repo, ledgerPath });
  if (secondRes.outcome !== 'ready' || secondRes.reused !== true || secondRes.odi !== firstJson.odi) {
    return fail('same-odid-re-proved', secondRes);
  }

  // Receipt row kind=proof keyed by odi exists in receipts.jsonl
  const rows = readReceiptRows<Record<string, unknown>>(ledgerPath);
  const proofRows = rows.filter((r) => r.kind === 'proof' && r.odi === firstJson.odi);
  if (proofRows.length !== 1) return fail('expected-one-proof-receipt-row', proofRows);

  // Red core scene returns `implement` in prove-impl@1 and triggers rework in orchestrator before gate
  const redCoreContract: GoalContract = {
    ...contract,
    core: [{ id: 'C1', claim: 'Red core', security4: 'none', proof: { kind: 'synthetic', ref: 'bun -e "process.exit(1)"', status: 'exists' } }],
  };
  const redGoalFile = join(repo, 'GOAL-RED.md');
  writeFileSync(redGoalFile, `# RED\n\n${contractDocumentBlock(redCoreContract)}\n`);
  writeFileSync(join(repo, 'src.ts'), 'export const v = 2;\n');
  execFileSync('git', ['add', 'src.ts'], { cwd: repo });
  execFileSync('git', ['commit', '-m', 'change2'], { cwd: repo });

  const redProve = await runProveImpl({ goalFile: redGoalFile, cwd: repo, ledgerPath });
  if (redProve.outcome !== 'implement') return fail('red-core-did-not-return-implement', redProve);

  // Orchestrator path: red core on first implement triggers prove-impl retry to implement before gate
  let implCalls = 0;
  let gateCalls = 0;
  const orchRes = await runSelfImplement({
    feature: 'IMPL-SCENE-PROOF-NODES',
    goalFile: redGoalFile,
    seams: {
      createWorktree: async () => ({ path: repo, branch: 'main', resolvedBase: 'main' }),
      changedFilesForGateRoute: () => ['src.ts'],
      implement: async () => {
        implCalls += 1;
        return { ok: true, summary: `impl-${implCalls}` };
      },
      proveImpl: async () => ({
        outcome: implCalls === 1 ? 'implement' : 'ready',
        odi: firstJson.odi,
        reused: false,
        ...(implCalls === 1 ? { reason: 'red core C1' } : {}),
      }),
      gate: async () => {
        gateCalls += 1;
        return { passed: true, log: 'ok' };
      },
      approvePr: async () => false,
      openPr: async () => ({ url: 'https://example.invalid/pr/1', number: 1 }),
    },
  });
  if (!orchRes.gate?.passed || implCalls !== 2 || gateCalls !== 1) {
    return fail('orchestrator-did-not-return-to-implement-before-gate', { orchRes, implCalls, gateCalls });
  }

  ctx.recorder.event('prove-impl', { odi: firstJson.odi, reused: secondRes.reused, redOutcome: redProve.outcome, implCalls, gateCalls });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'IMPL-SCENE-PROOF-NODES', title: 'prove-impl@1 returns red core to implement, fixes pinned edge, reuses proof receipt by ownDiffId', run },
];
