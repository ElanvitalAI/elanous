import { oldFormText, readGraphFile } from '../../../graph-v2/graph-document.js';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { hostScheduleRun } from '../../../loops/host-schedule-run.js';
import { liveLauncher } from '../../../loops/trigger-cli.js';
import { runLaunchChild } from '../../../loops/trigger-launch.js';
import { triggerPathIssues } from '../../../loops/trigger-install-check.js';
import {
  goalHolds, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers,
  triggerDeclSha, triggerRegistryPath, triggerRegistryPolicyPath, type TriggerRunInput,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const repo = join(import.meta.dir, '../../..', '..');
const file = 'graphs/triggers/hq-backup-chain-tail.yaml';
const policy = new URL('../../worlds/packs/ops/backup-chain-tail-home-literal.yaml', import.meta.url);
type Mode = 'portable' | 'same-host' | 'legacy' | 'legacy-existing';

export function triggerHomeLiterals(): string[] {
  const dir = join(repo, 'graphs/triggers');
  return readdirSync(dir).filter(name => /\.ya?ml$/.test(name) &&
    /\/(?:Users|home)\//.test(readFileSync(join(dir, name), 'utf8')));
}

export async function exerciseBackupChainTail(base: string, mode: Mode) {
  const { fixture } = parse(readFileSync(policy, 'utf8'));
  const sourceHome = join(base, fixture.sourceHome);
  const targetHome = mode === 'same-host' || mode === 'legacy-existing' ? sourceHome : join(base, fixture.targetHome);
  const runtime = (home: string) => join(home, 'install/current/node_modules/elanous');
  const sourceRoot = mode === 'portable' || mode === 'legacy-existing' ? join(sourceHome, 'checkout') : runtime(sourceHome);
  const targetRoot = runtime(targetHome);
  const sourceState = join(sourceHome, mode === 'legacy-existing' ? 'mirrored-state' : 'state');
  const stateRoot = join(targetHome, 'state');
  const seatState = join(targetHome, 'seat-state');
  for (const root of new Set([sourceRoot, targetRoot])) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), oldFormText(readFileSync(join(repo, file), 'utf8'), join(repo, file)));   // the copy stands outside the package
  }
  // The launcher reads timeouts from the pinned install when realpath changes the root.
  const targetPolicy = triggerRegistryPolicyPath(targetRoot);
  mkdirSync(dirname(targetPolicy), { recursive: true });
  copyFileSync(triggerRegistryPolicyPath(repo), targetPolicy);

  const source = openTriggerRegistry(sourceState, sourceRoot);
  let storedFile: string;
  try {
    const declaration = readTriggerDecl(join(sourceRoot, file), sourceRoot);
    storedFile = registerTrigger(source, declaration, { packageRoot: sourceRoot, now: new Date(fixture.registeredAt) }).row.file;
    if (mode === 'legacy' || mode === 'legacy-existing') {
      // Synthesize a pre-fix row in the test universe, including its original declaration hash.
      const legacy = { ...declaration, file: join(sourceRoot, file) };
      source.query('UPDATE graph_trigger_registry SET decl_json = ?, decl_sha = ? WHERE graph_id = ?')
        .run(JSON.stringify(legacy), triggerDeclSha(legacy), legacy.graphId);
    }
  } finally {
    source.close();
  }
  if (sourceState !== stateRoot) {
    mkdirSync(stateRoot, { recursive: true });
    copyFileSync(triggerRegistryPath(sourceState), triggerRegistryPath(stateRoot));
    if (sourceHome !== targetHome) rmSync(sourceHome, { recursive: true });
  }

  const db = openTriggerRegistry(stateRoot, targetRoot);
  try {
    const [row] = listTriggers(db);
    const pinnedRoot = realpathSync(targetRoot);
    const issues = triggerPathIssues(pinnedRoot, [row]).map(issue => issue.reason);
    const now = new Date(fixture.clock);
    const vars = { seatState, stateRoot };
    let launchedGraph: string | undefined;
    let wouldRun: unknown;
    const events = await tickTriggers(db, {
      now: () => now, vars,
      launcher: {
        ...liveLauncher(targetRoot, stateRoot),
        load: () => ({ load1: null, ncpu: 1 }),
        start: async launch => {
          await runLaunchChild(db, launch.runId, stateRoot, async (graphPath, launchInput) => {
            launchedGraph = graphPath;
            const graph = readGraphFile(graphPath);
            const result = await hostScheduleRun({
              input: launchInput as TriggerRunInput,
              nodeInput: graph.nodes.find((node: { node_id: string }) => node.node_id === graph.entry_node).input,
            }, { dryRun: true, home: targetHome, runtimeRoot: targetRoot });
            wouldRun = result.wouldRun;
            return { status: result.outcome === 'ok' ? 'done' : 'failed' };
          }, () => now);
          return { pid: process.pid, pidStartedAt: now.toISOString() };
        },
      },
      runGraph: async () => { throw new Error('Expected detached launch'); },
      postCard: async () => { throw new Error('Unexpected card'); },
      scheduleAction: async () => { throw new Error('Unexpected legacy schedule action'); },
    });
    return {
      storedFile, file: row.file, stage: row.stage, issues, launchedGraph,
      events: events.map(event => event.event), details: events.map(event => event.detail),
      targetGraph: join(pinnedRoot, file),
      wouldRun,
      goal: goalHolds(row, now.toISOString(), vars).why,
      expectedGoal: `goal file missing: ${stateRoot}/loops/host-schedule/hq-backup-chain-tail.stamp`,
      expectedCommand: `[ -r ${seatState}/OP/tools/gcp-auto-env.sh ] && . ${seatState}/OP/tools/gcp-auto-env.sh; bun ${targetRoot}/scripts/hq-backup-chain.ts tail`,
    };
  } finally {
    db.close();
  }
}

function scenario(id: string, title: string, mode: Mode): SimWorldScenario {
  return { id, title, async run(ctx) {
    const modes: Mode[] = mode === 'same-host' ? ['same-host', 'legacy', 'legacy-existing'] : [mode];
    const homeLiterals = mode === 'same-host' ? triggerHomeLiterals() : [];
    const results: Awaited<ReturnType<typeof exerciseBackupChainTail>>[] = [];
    for (const variant of modes) {
      const result = await exerciseBackupChainTail(join(ctx.universeRoot, variant), variant);
      results.push(result);
    }
    ctx.recorder.event('backup-tail.trigger-load', { results, homeLiterals });
    const ok = homeLiterals.length === 0 && results.every((result, index) => {
      const variant = modes[index]!;
      const home = join(ctx.universeRoot, variant, variant === 'same-host' || variant === 'legacy-existing' ? 'Users/host-a' : 'home/host-b');
      const root = join(home, 'install/current/node_modules/elanous');
      const seat = join(home, 'seat-state');
      return result.storedFile === 'graphs/triggers/hq-backup-chain-tail.yaml' &&
        result.file === 'graphs/triggers/hq-backup-chain-tail.yaml' && result.stage === 'live' &&
        result.issues.length === 0 && result.launchedGraph === join(root, 'graphs/triggers/hq-backup-chain-tail.yaml') &&
        result.events.includes('launched') && result.events.includes('fired') &&
        result.wouldRun === `[ -r ${seat}/OP/tools/gcp-auto-env.sh ] && . ${seat}/OP/tools/gcp-auto-env.sh; bun ${root}/scripts/hq-backup-chain.ts tail` &&
        result.goal === `goal file missing: ${home}/state/loops/host-schedule/hq-backup-chain-tail.stamp`;
    });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ results, homeLiterals }) };
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario('BACKUP-CHAIN-TAIL-HOME-LITERAL', 'A new backup tail registration survives a move between homes', 'portable'),
  scenario('BACKUP-CHAIN-TAIL-HOME-LITERAL-EDGES', 'Same-host backup tail still launches and shipped triggers have portable templates', 'same-host'),
  scenario('BACKUP-CHAIN-TAIL-HOME-LITERAL-EVENT', 'A mirrored legacy row resolves and launches the backup tail on the receiving host', 'legacy'),
];
