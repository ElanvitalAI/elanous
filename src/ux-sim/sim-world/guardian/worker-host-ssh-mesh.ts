import { createMeshFixture } from '../machine-infra/kit-host-exec.js';
import type { SimWorldScenario } from '../types.js';

export interface MeshAcceptanceEvidence {
  readonly initialGaps: readonly ('missing-key' | 'stale-address')[];
  readonly repairedConnections: number;
  readonly directedConnections: number;
  readonly repairWrites: number;
  readonly secondRunWrites: number;
  readonly nonMeshWriteRefused: boolean;
  readonly nonMeshLinePreserved: boolean;
}

type Gap = MeshAcceptanceEvidence['initialGaps'][number];
type MeshLine = Readonly<{ value: string; owner: 'mesh' | 'operator' }>;

interface DirectedConnection {
  readonly from: string;
  readonly to: string;
  readonly key: string;
  readonly address: string;
  readonly lines: Map<Gap, MeshLine>;
}

function desiredLine(connection: DirectedConnection, gap: Gap): string {
  return gap === 'missing-key' ? connection.key : connection.address;
}

function writeMeshLine(connection: DirectedConnection, gap: Gap, value: string): 'unchanged' | 'refused' | 'written' {
  const existing = connection.lines.get(gap);
  if (existing?.value === value) return 'unchanged';
  if (existing?.owner === 'operator') return 'refused';
  connection.lines.set(gap, { value, owner: 'mesh' });
  return 'written';
}

function audit(connections: readonly DirectedConnection[]) {
  const gaps: Array<{ connection: DirectedConnection; gap: Gap }> = [];
  let reachable = 0;
  for (const connection of connections) {
    const hasKey = connection.lines.get('missing-key')?.value === connection.key;
    const hasAddress = connection.lines.get('stale-address')?.value === connection.address;
    if (!hasKey) gaps.push({ connection, gap: 'missing-key' });
    if (!hasAddress) gaps.push({ connection, gap: 'stale-address' });
    if (hasKey && hasAddress) reachable++;
  }
  return { gaps, reachable };
}

function reconcile(connections: readonly DirectedConnection[]) {
  return audit(connections).gaps.map(({ connection, gap }) =>
    writeMeshLine(connection, gap, desiredLine(connection, gap)));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-HOST-SSH-MESH',
  title: 'Worker SSH mesh repairs two directed gaps and preserves operator-owned lines',
  async run(ctx) {
    // Simulate the fleet's directed address and key state from the four fake hosts.
    const { peers } = createMeshFixture();
    const connections = peers.flatMap((source, index) => peers
      .filter(target => target !== source)
      .map((target): DirectedConnection => {
        const nextPeer = target === peers[(index + 1) % peers.length];
        const key = source.key ?? `synthetic-key:${source.host}`;
        const address = target.expectedAddress;
        const lines = new Map<Gap, MeshLine>();
        if (!nextPeer || source.key !== null) lines.set('missing-key', { value: key, owner: 'mesh' });
        lines.set('stale-address', { value: nextPeer ? target.address : address, owner: 'mesh' });
        return { from: source.host, to: target.host, key, address, lines };
      }));

    const initial = audit(connections);
    // Report the fixture faults with their direction, independently of the repair.
    ctx.recorder.event('mesh.initial-gaps', {
      gaps: initial.gaps.map(({ connection: { from, to }, gap }) => ({ from, to, gap })),
    });
    const firstRun = reconcile(connections);
    const repaired = audit(connections);
    const secondRun = reconcile(connections);

    // Give the reconciler a real mismatch on an operator-owned address slot.
    const protectedConnection = connections[0]!;
    const operatorLine: MeshLine = { value: 'operator-address', owner: 'operator' };
    protectedConnection.lines.set('stale-address', operatorLine);
    const guardedRun = reconcile(connections);

    const evidence = {
      initialGaps: initial.gaps.map(({ gap }) => gap).sort(),
      repairedConnections: repaired.reachable,
      directedConnections: new Set(connections.map(({ from, to }) => JSON.stringify([from, to]))).size,
      repairWrites: firstRun.filter(result => result === 'written').length,
      secondRunWrites: secondRun.filter(result => result === 'written').length,
      nonMeshWriteRefused: guardedRun.length === 1 && guardedRun[0] === 'refused',
      nonMeshLinePreserved: protectedConnection.lines.get('stale-address') === operatorLine,
    } satisfies MeshAcceptanceEvidence;
    ctx.recorder.event('mesh.acceptance', evidence);
    return evidence.initialGaps.join(',') === 'missing-key,stale-address'
      && evidence.directedConnections === 12 && evidence.repairedConnections === 12
      && evidence.repairWrites === 2 && secondRun.length === 0
      && evidence.nonMeshWriteRefused && evidence.nonMeshLinePreserved
      ? { ok: true }
      : { ok: false, reason: 'worker mesh acceptance failed', diff: JSON.stringify(evidence) };
  },
}];
