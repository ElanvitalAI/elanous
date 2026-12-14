import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formLandRepairUnits, type OpenPrFact } from '../../../kit/elan-organ/form-source.js';
import { landLedgerRefusedRows, type RefusedRow } from '../../../kit/elan-organ/sources.js';
import { loadOrgans, type OrganSpec } from '../../../kit/elan-organ/spec.js';
import { existingLandRepair, type RepairCellActivity } from '../../../kit/fleet-conductor/external-goal.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const now = new Date('2026-12-14T05:15:00Z');
const head = '123456789abc123456789abc123456789abc1234';
const claim = { claimedAt: '2026-12-14T03:40:00Z' };
const shortWait = '2026-12-14T05:05:00Z';
const agedWait = '2026-12-14T04:00:00Z';
const refusal = (pr: number, at = shortWait): RefusedRow =>
  ({ at, pr, head, cls: 'review-must-fix', why: 'review failed', nextOwner: null });

function form(
  spec: OrganSpec, rows: () => readonly RefusedRow[] | string,
  board: ReadonlyArray<readonly [number, RepairCellActivity]>,
  commits: ReadonlyMap<number, string> = new Map(),
) {
  const policy = loadRepairCellPolicy();
  const prefix = policy.cell.idPrefix;
  const cellId = (pr: number) => `${prefix}${pr}`;
  const cells = new Map(board.map(([pr, activity]) => [cellId(pr), activity]));
  return formLandRepairUnits(spec, now, {
    rows,
    laneTouched: () => new Set(),
    tried: () => new Set(),
    needsNewHead: cls => policy.reviewClasses?.includes(cls) ?? false,
    existingRepair: (pr, oid, current) => existingLandRepair(cells, {}, prefix, pr, oid, {
      now, windowMin: spec.form.repairProgressMin, headCommittedAt: current.headCommittedAt,
    }),
    idleRepair: pr => cells.has(cellId(pr)) ? cellId(pr) : undefined,
    greenReceipt: () => null,
    pr: async (pr): Promise<OpenPrFact> => ({ state: 'OPEN', isDraft: false, headRefOid: head, headCommittedAt: commits.get(pr) }),
  });
}

function scene(id: string, title: string, observe: (spec: OrganSpec, ctx: SimWorldScenarioContext) => Promise<unknown>, expected: unknown): SimWorldScenario {
  return {
    id, title,
    async run(ctx) {
      const spec = loadOrgans().find(organ => organ.name === 'land-repair')?.spec;
      if (!spec) return { ok: false, diff: 'land-repair organ spec missing' };
      const actual = await observe(spec, ctx);
      ctx.recorder.event('repair-formation', { actual });
      return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
        : { ok: false, diff: JSON.stringify({ expected, actual }) };
    },
  };
}

const ids = (result: Awaited<ReturnType<typeof form>>) => result.units.map(unit => unit.id);
const idleWhy = [
  { pr: 51, why: 'adopted from idle LAND-REPAIR-51' },
  { pr: 52, why: 'adopted from idle LAND-REPAIR-52' },
  { pr: 53, why: 'adopted from idle LAND-REPAIR-53' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('LAND-REPAIR-OWNED-BY-IDLE-CELL', 'Idle repair cells are adopted and an aged FAIL forms by itself', async (spec, ctx) => {
    const surge = await form(spec, () => [refusal(51), refusal(52), refusal(53)], [[51, {}], [52, {}], [53, {}]]);
    const dir = join(ctx.universeRoot, 'land-graph');
    mkdirSync(dir, { recursive: true });
    const repeated = [refusal(54, agedWait), refusal(54)].map(row => JSON.stringify({ ...row, event: 'refused' }));
    writeFileSync(join(dir, 'ledger.jsonl'), `${repeated.join('\n')}\n`);
    const aged = await form(spec, () => landLedgerRefusedRows(ctx.universeRoot), [[54, { ...claim, evidenceAt: '2026-12-14T03:45:00Z' }]]);
    return { formed: surge.form, units: ids(surge), adopted: surge.adopted, skipped: surge.skipped,
      agedFormed: aged.form, agedUnits: ids(aged), agedOverride: aged.reason.includes('aged-fail override'), agedAdopted: aged.adopted };
  }, {
    formed: true, units: ['51', '52', '53'], adopted: idleWhy, skipped: [],
    agedFormed: true, agedUnits: ['54'], agedOverride: true, agedAdopted: [{ pr: 54, why: 'adopted from idle LAND-REPAIR-54' }],
  }),
  scene('LAND-REPAIR-OWNED-BY-IDLE-CELL-EDGES', 'Fresh claimed repair stays owned and the formation floor and budget still apply', async spec => {
    const short = await form(spec, () => [refusal(51), refusal(52)], [[51, claim]], new Map([[51, '2026-12-14T04:55:00Z']]));
    const surplus = await form(spec, () => [refusal(52), refusal(53), refusal(54), refusal(55), refusal(56), refusal(57), refusal(58)], []);
    return { formed: short.form, units: ids(short), skipped: short.skipped, budgetFormed: surplus.form, budgetUnits: ids(surplus) };
  }, {
    formed: false, units: ['52'], skipped: [{ pr: 51, why: 'repair already owned by LAND-REPAIR-51' }],
    budgetFormed: true, budgetUnits: ['52', '53', '54', '55', '56', '57'],
  }),
  scene('LAND-REPAIR-OWNED-BY-IDLE-CELL-EVENT', 'Three ledger refusal events with idle cells form once in a test universe', async (spec, ctx) => {
    const dir = join(ctx.universeRoot, 'land-graph');
    mkdirSync(dir, { recursive: true });
    const events = [refusal(51), refusal(52), refusal(53)].map(row => JSON.stringify({ ...row, event: 'refused' }));
    writeFileSync(join(dir, 'ledger.jsonl'), `${events.join('\n')}\n`);
    const result = await form(spec, () => landLedgerRefusedRows(ctx.universeRoot), [[51, {}], [52, {}], [53, {}]]);
    return { formed: result.form, units: ids(result), adopted: result.adopted, skipped: result.skipped };
  }, { formed: true, units: ['51', '52', '53'], adopted: idleWhy, skipped: [] }),
];
