// UPDATE-ALL-GRAPH: `els update-all` = a thin door to graphs/triggers/els-update-all.yaml. The door does only what needs this
// terminal — the caller actor (seat · env · a person at the terminal) and the OP terminal approval — then runs the graph and
// prints the same summary and table from the wave ledger. No new flags: the rail (scripts/rail-update-register.sh) and the
// release traffic graph call the same `els update-all`, so every caller goes through the same graph.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { terminalOf } from '../kit/stage-ledger/rail.js';
import { liveActor, liveRailIo } from '../kit/stage-ledger/rail-live.js';
import { desiredSha } from '../nexus/host-registry/desired-sha.js';
import { readInstalledIdentity } from '../cli/self-update.js';
import { readStandingApproval, standingApprovalPath } from './update-all-op-approval.js';
import { renderUpdateAllWave, type StepResult, type UpdateAllGraphInput } from './update-all-graph.js';
import { fileWaveIo } from './update-all-wave.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export const UPDATE_ALL_GRAPH_PATH = resolve(import.meta.dir, '../../graphs/triggers/els-update-all.yaml');

export async function launchUpdateAllGraph(o: {
  readonly sender: () => string | null;
  readonly approvedTarget: string | undefined;
  readonly askTerminal: () => Promise<boolean>;
  /** The graph runner (injected by the CLI — src/els never imports the eln core, boundary.test direction 1). */
  readonly runGraph: (path: string, options: { input: unknown; quiet: boolean }) => Promise<{ nodes: readonly { nodeId: string; output?: unknown }[] }>;
}): Promise<{ stdout: string; stderr: string; rc: number }> {
  const seat = o.sender();
  const terminal = terminalOf();
  const { io } = liveRailIo();
  const actor = seat ? { actor: seat, basis: 'caller' } : io ? liveActor(io.policy, process.env, terminal) : null;
  // ELS-UPDATE-ALL-BY-OP: the terminal question stays here (graph nodes have no terminal). A standing approval for the
  // installed target, or a non-terminal caller, leaves the decision to the install node (standing or «needs approval»).
  let approved = false;
  if (isOpFaceSeat(seat) && terminal.tty && o.approvedTarget) {
    const standing = readStandingApproval(standingApprovalPath(elanousStateRoot()));
    const installedIsTarget = readInstalledIdentity().installedCommit.toLowerCase() === o.approvedTarget.toLowerCase()
      && (desiredSha() ?? '').toLowerCase() === o.approvedTarget.toLowerCase();
    if (!(standing && installedIsTarget)) {
      approved = await o.askTerminal();
      if (!approved) return { stdout: '', stderr: 'els update-all: Migration cancelled\n', rc: 1 };
    }
  }
  const input: UpdateAllGraphInput = { launch: 'cli', actor: actor?.actor ?? null, actorBasis: actor?.basis ?? null, sender: seat,
    approved, expectedDesired: o.approvedTarget ?? null };
  const state = await o.runGraph(UPDATE_ALL_GRAPH_PATH, { input, quiet: true });
  // The caller-actor step is the graph's entry node (graphs/triggers/els-update-all.yaml entry_node) — read, not hardcoded.
  const entryNode = (parseYaml(readFileSync(UPDATE_ALL_GRAPH_PATH, 'utf8')) as { entry_node?: unknown } | null)?.entry_node;
  const actorNode = typeof entryNode === 'string' ? state.nodes.find(node => node.nodeId === entryNode) : undefined;
  const actorOutcome = actorNode ? parseOutcome(actorNode.output) : null;
  return renderUpdateAllWave(fileWaveIo(elanousStateRoot()).read(), actorOutcome, process.cwd());
}

function parseOutcome(output: unknown): StepResult | null {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? '');
  const lines = text.trim().split('\n').reverse();
  for (const line of lines) {
    try {
      const o = JSON.parse(line) as { outcome?: unknown; detail?: unknown };
      if (typeof o.outcome === 'string') return { outcome: o.outcome, ...(typeof o.detail === 'string' ? { detail: o.detail } : {}) };
    } catch { /* not the JSON line */ }
  }
  return null;
}
