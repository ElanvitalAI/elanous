// PR #49913: exercise independent ladder expectations through the pool and real batch spawn door.
import { join } from 'node:path';
import { createFleetPool, type PoolNotification } from '../../../worker/fleet-pool.js';
import type { IsolationLevel, IsolationReader } from '../../../worker/capsule-isolation.js';
import { LOCAL } from '../worker/fleet-pool.js';
import { runLadderBatch } from './capsule-isolation-ladder.js';
import type { SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface MatrixRow {
  id: string;
  tags: string[];
  level: IsolationLevel;
  red?: boolean;
  read?: IsolationReader;
}
// Acceptance literals are deliberately independent of the resolver and its policy.
export const matrixRows: readonly MatrixRow[] = [
  { id: 'WATCH', tags: ['verb:watch'], level: 'L0' },
  { id: 'RESEARCH', tags: ['verb:research'], level: 'L0' },
  { id: 'DECIDE', tags: ['verb:decide'], level: 'L0' },
  { id: 'REMEMBER', tags: ['verb:remember'], level: 'L0' },
  { id: 'VERIFY', tags: ['verb:verify'], level: 'L1' },
  { id: 'MAKE', tags: ['verb:make'], level: 'L2a' },
  { id: 'EXECUTE', tags: ['verb:execute'], level: 'L3' },
  { id: 'MAKE-TESTS', tags: ['verb:make', 'path:src'], level: 'L2b' },
  { id: 'L2-SECURITY', tags: ['verb:make', 'path:src', 'risk:security4'], level: 'L3' },
  { id: 'L2-ENV', tags: ['verb:make', 'path:src', 'risk:host-env'], level: 'L3' },
  { id: 'WRONG-LEVEL', tags: ['verb:watch'], level: 'L0', red: true,
    read: key => key.endsWith('floor.verb.watch') ? 1 : undefined },
  { id: 'OVER-ISOLATION', tags: ['verb:make'], level: 'L2a', red: true,
    read: key => key.endsWith('floor.verb.make') ? 3 : undefined },
];
export const promotionBlocked = 'needs CAPSULE-SUBAGENT-FIRST-SCHEDULER: promotion receipt port';
export interface PromotionReceiptPort {
  attempt(levels: readonly IsolationLevel[]): Promise<{ promotions: number; stopped: boolean }>;
}
export async function promotionProof(port?: PromotionReceiptPort): Promise<SimWorldScenarioOutcome> {
  if (!port) return { ok: false, reason: promotionBlocked, diff: 'Expected a real L2b → L3 → L2b receipt; no production port is bound.' };
  const receipt = await port.attempt(['L2b', 'L3', 'L2b']);
  return receipt.promotions === 1 && receipt.stopped ? { ok: true }
    : { ok: false, reason: 'promotion loop not stopped', diff: JSON.stringify(receipt) };
}
export async function runMatrixRow(ctx: SimWorldScenarioContext, row: MatrixRow): Promise<SimWorldScenarioOutcome> {
  let observed: Awaited<ReturnType<typeof runLadderBatch>> | undefined;
  const placements: string[] = [];
  let deliver!: (note: PoolNotification) => void;
  const completed = new Promise<PoolNotification>(resolve => { deliver = resolve; });
  const pool = createFleetPool({ captain: 'matrix-fixture', deliver, ports: {
    bodies: () => [{ ...LOCAL, universe: 'sim' }], account: () => ({ concurrency: null, factor: 1 }),
    now: () => 0, store: key => `fixture:${key}`,
    async run(envelope, body) {
      placements.push(body.kind);
      observed = await runLadderBatch(join(ctx.universeRoot, row.id),
        [{ id: 'item', goal: row.tags.includes('verb:make') ? 'Analyze the work item. [write artifact]' : 'Analyze the work item.', isolationTags: JSON.parse(envelope.prompt) }], row.read ?? (() => undefined));
      return { ok: true, output: 'completed fixture' };
    },
  } });
  try {
    const launched = pool.launch({ taskId: row.id, description: `Synthetic ${row.id} goal`, prompt: JSON.stringify(row.tags),
      payer: null, universe: 'sim', shape: 'light', bodies: ['in-process'] });
    if (!launched.accepted) return { ok: false, reason: 'verb isolation mismatch', diff: JSON.stringify(launched) };
    const note = await completed;
    const rows = observed?.rows.filter(r => !r.kind) ?? [];
    const level = rows[0]?.level;
    const isL3 = row.level === 'L3';
    const ok = rows.length === 1 && level === row.level && observed?.levels.length === (isL3 ? 0 : 1)
      && (isL3 || observed?.levels[0] === row.level)
      && observed?.result.envelopes.length === 1
      && observed.result.envelopes[0]?.state === (isL3 ? 'refused' : 'done')
      && observed.folders.length === 0
      && observed.cowFolders.length === (row.level === 'L2b' ? 1 : 0)
      && observed.cowFolders.every(folder => folder !== observed!.repo)
      && observed.leases === (row.level === 'L1' || row.level === 'L2a' || row.level === 'L2b' ? 1 : 0)
      && observed.leases === observed.releases
      && observed.cowLeases === (row.level === 'L2b' ? 1 : 0)
      && observed.cowLeases === observed.cowReleases
      && placements.join(',') === 'in-process' && note.body === 'in-process' && pool.snapshot().notifications === 1;
    ctx.recorder.event('verb-ladder', { row: row.id, rows, placements, note, levels: observed?.levels });
    return ok ? { ok: true } : { ok: false, reason: 'verb isolation mismatch', diff: JSON.stringify({ row: row.id, rows, observed, placements, note }) };
  } finally { pool.cancel('scene complete'); }
}
