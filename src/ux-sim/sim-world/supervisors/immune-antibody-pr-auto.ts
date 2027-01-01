import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, writeAntibodyGoals, type AntibodyPolicy, type TreatmentCase } from '../../../kit/immune/b-cell.js';
import { ensureAntibodyRepairCell } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const signature: AntigenSignature = { zone: 'queue', antigen: 'sim-car', cause: 'unloaded', target: 'fixture' };
const now = '2026-12-09T00:00:00.000Z';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = parse(readFileSync(join(repo, 'graphs/policies/immune-antibody.yaml'), 'utf8')) as AntibodyPolicy;
  const cases7d: TreatmentCase[] = [1, 2, 3].map(n => ({ eventId: `sim-treatment-${n}`, signature, at: `2026-12-0${n + 5}T00:00:00.000Z`, evidence: `sim receipt ${n}` }));
  const input = { signature, why: 'Repeated queue recovery', cases7d, bMemory: [], now, policy };
  const first = designAntibody(input);
  const repeated = designAntibody(input);
  const cells = new Map<string, Record<string, unknown>>();
  const board = {
    has: (id: string) => cells.has(id),
    add: (cell: Record<string, unknown>) => {
      if (cells.has(String(cell.id))) throw new Error('duplicate repair cell');
      cells.set(String(cell.id), cell);
    },
  };
  const dir = join(ctx.universeRoot, 'immune-antibody-pr-auto');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'goals.json');
  writeAntibodyGoals(first.goals, path, (file, data) => writeFileSync(file, data), first.repairCell, board);
  await Promise.all([
    Promise.resolve(ensureAntibodyRepairCell(repeated.repairCell!, board)),
    Promise.resolve(ensureAntibodyRepairCell(repeated.repairCell!, board)),
  ]);

  const interruptedCells = new Map<string, Record<string, unknown>>();
  let interrupt = true;
  const interruptedBoard = {
    has: (id: string) => interruptedCells.has(id),
    add: (cell: Record<string, unknown>) => {
      interruptedCells.set(String(cell.id), cell);
      if (interrupt) {
        interrupt = false;
        throw new Error('simulated cut after commit');
      }
    },
  };
  try { ensureAntibodyRepairCell(first.repairCell!, interruptedBoard); } catch { /* the committed row is retried below */ }
  ensureAntibodyRepairCell(first.repairCell!, interruptedBoard);

  const cell = [...cells.values()][0];
  const goals = JSON.parse(readFileSync(path, 'utf8')) as unknown[];
  const c1 = first.goals.length === 1 && first.events.length === 1
    && cells.size === 1 && goals.length === 1
    && cell?.title === '항체 = 구조 수리 칸 자동'
    && typeof cell.body === 'string'
    && cell.body.includes('liaison-map organ: GUARDIAN')
    && !('owner' in cell)
    && interruptedCells.size === 1;
  ctx.recorder.event('immune.antibody.repair-cell', {
    antigenId: signatureKey(signature),
    detections: cases7d.length,
    repairCells: cells.size,
    ownerUnset: !('owner' in (cell ?? {})),
    liaisonMapOrgan: 'GUARDIAN',
    cutRetryCells: interruptedCells.size,
    llmCalls: 0,
    c1,
  });
  return c1 ? { ok: true } : simWorldFailure(`C1 assertion failed: goals=${first.goals.length}, events=${first.events.length}, cells=${cells.size}, goalsFile=${goals.length}, title=${JSON.stringify(cell?.title)}, body=${JSON.stringify(cell?.body)}, owner=${JSON.stringify(cell?.owner)}, hasOwner=${'owner' in (cell ?? {})}, cutCells=${interruptedCells.size}`);
}

function signatureKey(signature: AntigenSignature): string {
  return `${signature.zone}:${signature.antigen}:${signature.cause}`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'IMMUNE-ANTIBODY-PR-AUTO', title: 'Repeated antigen detections create one ownerless GUARDIAN repair cell', engines: ['graph'], run },
];
