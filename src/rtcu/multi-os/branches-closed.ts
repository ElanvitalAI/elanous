import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { runOfficeJob, type OfficeHost, type OfficePC, type OfficeReceipt } from '../office-fanout-job.js';
import type { OutputCardStatus } from '../output-card-types.js';

type Row = { code: string; cash: bigint; card: bigint; total: bigint };
type Input = { pc: string; identity: string; rows: Row[] };

export interface BranchesClosedOptions {
  /** Business date (YYYY-MM-DD) expected in shop tables; defaults to today. */
  readonly date?: string;
  /** Clock override for tests/simulations. */
  readonly now?: () => Date;
}

export interface BranchesClosedCard {
  readonly id: string;
  readonly title: string;
  readonly result: string;
  readonly includedCount: number;
  readonly totalShops: number;
  readonly missingPcs: readonly string[];
  readonly retry?: {
    readonly label: string;
    readonly missingPcs: readonly string[];
    run(): Promise<BranchesClosedReceipt>;
  };
}

export interface BranchesClosedReceipt extends OfficeReceipt {
  readonly cardId: string;
  readonly card: BranchesClosedCard;
  retryMissing(pcId?: string): Promise<BranchesClosedReceipt>;
}

function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// Monetary values are decimal strings, never binary floating point. Refuse unrecognised cells.
function money(value: unknown): bigint {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const m = /^(-?)(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw Error('Invalid money');
  const n = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -n : n;
}
function display(value: bigint): string {
  const sign = value < 0n ? '-' : '';
  const n = value < 0n ? -value : value;
  return `${sign}${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
}

// Keep the observed adapter error, but make the expected contract explicit on the card.
// This is deliberately text-only: an unread table is never turned into a zero.
function failureText(observed: string, expected: string): string {
  return observed.includes('(expected ') ? observed : `${observed} (expected ${expected}; observed ${observed})`;
}

function readShop(pc: string, file: string, expectedDay: string, checkMtime: boolean): Input {
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (checkMtime && localDay(new Date(Number(stat.mtimeMs))) !== expectedDay) {
      throw Error('Result file is from another day');
    }
    const wb = XLSX.read(readFileSync(fd), { type: 'buffer', raw: true, cellFormula: true });
    if (wb.SheetNames.length !== 1) throw Error('Expected one sheet');
    const sheet = wb.Sheets[wb.SheetNames[0]!]!;
    if (!sheet['!ref']) throw Error('Empty table');
    const range = XLSX.utils.decode_range(sheet['!ref']);
    if (range.s.r !== 0 || range.s.c !== 0 || (range.e.c !== 3 && range.e.c !== 4) || range.e.r < 1) {
      throw Error('Invalid table shape');
    }
    const cols = range.e.c + 1;
    const rows: unknown[][] = [];
    for (let r = 0; r <= range.e.r; r++) {
      const row: unknown[] = [];
      for (let c = 0; c < cols; c++) {
        const cell = sheet[XLSX.utils.encode_cell({ r, c })];
        if (!cell || cell.f || cell.t === 'e') throw Error('Invalid table cell');
        row.push(cell.v);
      }
      rows.push(row);
    }
    const hasDate = cols === 5;
    const expectedHead = hasDate ? ['code', 'cash', 'card', 'total', 'date'] : ['code', 'cash', 'card', 'total'];
    if (JSON.stringify(rows[0]) !== JSON.stringify(expectedHead)) throw Error('Invalid table headings');
    return {
      pc,
      identity: `${stat.dev}:${stat.ino}`,
      rows: rows.slice(1).map(row => {
        if (typeof row[0] !== 'string' || !row[0].trim()) throw Error('Invalid code');
        if (hasDate) {
          const rowDate = typeof row[4] === 'string' ? row[4].trim() : '';
          if (rowDate !== expectedDay) throw Error('Result file is from another day');
        }
        return { code: row[0], cash: money(row[1]), card: money(row[2]), total: money(row[3]) };
      }),
    };
  } finally { closeSync(fd); }
}

/** Collect three tagged PCs with the office fan-out and put verified daily amounts on its one card.
 * Each returned file must have code,cash,card,total (or optional date) headings; all money is in the same currency.
 * Preserves completed shops across selective retries and updates the same cardId.
 */
export async function closeThreeBranches(
  request: string,
  targetTags: string[],
  host: OfficeHost,
  options: BranchesClosedOptions = {},
): Promise<BranchesClosedReceipt> {
  if (typeof request !== 'string' || !request.trim()) throw Error('Request is required');
  if (!host.guests) throw Error('Three guest PCs are required');
  const guests = host.guests;
  const now = options.now ?? (() => new Date());
  const expectedDay = options.date ?? localDay(now());
  const checkMtime = options.now === undefined && options.date === undefined;
  const cardId = randomUUID();

  let targetPcs: OfficePC[] = [];
  const includedInputs = new Map<string, Input>();
  const pcFailures = new Map<string, { pc: string; status: OutputCardStatus; reason: string; retrySafe?: boolean }>();
  const lastDeviceReceipts = new Map<string, NonNullable<OfficeReceipt['deviceReceipts']>[number]>();
  let inFlight: Promise<BranchesClosedReceipt> | null = null;
  let lastReceipt!: BranchesClosedReceipt;

  function buildSummary(rejectedList: { pc: string; reason: string }[], missingNames: string[]): string {
    const totals = new Map<string, bigint>(), differences: string[] = [];
    for (const input of includedInputs.values()) {
      for (const row of input.rows) {
        totals.set(row.code, (totals.get(row.code) ?? 0n) + row.total);
        if (row.cash + row.card !== row.total) {
          differences.push(`${input.pc} / ${row.code}: cash ${display(row.cash)} + card ${display(row.card)} != total ${display(row.total)}`);
        }
      }
    }
    const amounts = [...totals].map(([code, amount]) => `${code}: ${display(amount)}`);
    const parts = [
      `${includedInputs.size} of 3 shops`,
      amounts.length ? `Totals by code: ${amounts.join('; ')}` : 'No valid shop totals available',
      differences.length ? `Differences: ${differences.join('; ')}` : 'No differences in included shops',
      ...(rejectedList.length ? [`Not included: ${rejectedList.map(r => `${r.pc}: ${r.reason}`).join('; ')}`] : []),
      ...(missingNames.length ? [`Retry: Ask ${missingNames.join(', ')} again`] : []),
    ];
    return parts.join('. ');
  }

  async function runSubset(subsetIds: readonly string[] | null): Promise<BranchesClosedReceipt> {
    const rejected: { pc: string; reason: string }[] = [];
    const seen = new Set<string>();
    let summary = '';

    const wrapped: OfficeHost = {
      ...host,
      ledger: async signal => {
        const pcs = await host.ledger(signal);
        if (subsetIds === null) {
          const selected = pcs.filter(pc => targetTags.some(tag => pc.tags.includes(tag)));
          if (selected.length !== 3 || new Set(selected.map(pc => pc.id)).size !== 3) {
            throw Error('Exactly three unique shop PCs are required');
          }
          targetPcs = selected;
          return pcs;
        }
        return pcs.filter(pc => subsetIds.includes(pc.id));
      },
      guests: {
        ...guests,
        combine: async files => {
          const freshInputs: Input[] = [];
          for (const item of files) {
            seen.add(item.pc);
            try {
              freshInputs.push(readShop(item.pc, item.file, expectedDay, checkMtime));
            } catch (err) {
              const reason = err instanceof Error && err.message === 'Result file is from another day'
                ? failureText('Result file is from another day', `a table dated ${expectedDay}`)
                : failureText('Could not read a valid daily table', `one sheet headed code,cash,card,total[,date] with decimal money`);
              rejected.push({ pc: item.pc, reason });
            }
          }
          // Check duplicate physical file identity across both newly submitted and already retained shops.
          const counts = new Map<string, number>();
          for (const existing of includedInputs.values()) {
            if (!freshInputs.some(f => f.pc === existing.pc)) {
              counts.set(existing.identity, (counts.get(existing.identity) ?? 0) + 1);
            }
          }
          for (const input of freshInputs) counts.set(input.identity, (counts.get(input.identity) ?? 0) + 1);
          for (const input of freshInputs) {
            if (counts.get(input.identity) === 1) {
              includedInputs.set(input.pc, input);
              pcFailures.delete(input.pc);
            } else {
              includedInputs.delete(input.pc);
              rejected.push({ pc: input.pc, reason: failureText('Result file also belongs to another shop', 'a distinct physical result file per shop') });
            }
          }
          const missingNames = targetPcs.map(p => p.id).filter(id => !includedInputs.has(id));
          summary = buildSummary(rejected, missingNames);
          return summary;
        },
      },
      publish: async (receipt, card) => {
        for (const pc of receipt.success) {
          if (summary && !seen.has(pc)) {
            includedInputs.delete(pc);
            rejected.push({ pc, reason: failureText('No daily table returned', 'one daily result file from this PC') });
          }
        }
        for (const f of receipt.failures) {
          includedInputs.delete(f.pc);
          pcFailures.set(f.pc, f);
        }
        for (const r of rejected) {
          pcFailures.set(r.pc, { pc: r.pc, status: 'failed', reason: r.reason, retrySafe: true });
        }
        for (const row of receipt.deviceReceipts ?? []) {
          lastDeviceReceipts.set(row.device, rejected.some(r => r.pc === row.device) ? { ...row, status: 'failed' } : row);
        }

        const missingNames = targetPcs.map(p => p.id).filter(id => !includedInputs.has(id));
        const allFailures = missingNames
          .map(pc => pcFailures.get(pc) ?? { pc, status: 'failed' as const, reason: 'Missing shop result', retrySafe: true });
        if (!summary) summary = buildSummary(rejected, missingNames);

        const mergedSuccess = targetPcs.map(p => p.id).filter(id => includedInputs.has(id));
        const mergedStatus: OutputCardStatus = allFailures.some(f => f.status === 'needs-human')
          ? 'needs-human'
          : allFailures.length > 0 || receipt.setupFailure
            ? 'failed'
            : 'done';
        const mergedDeviceReceipts = targetPcs.length
          ? targetPcs.map(p => lastDeviceReceipts.get(p.id) ?? { device: p.id, status: 'no-answer' as const, run: '', at: '' })
          : receipt.deviceReceipts;

        const mergedResult = `${summary}.${allFailures.length ? ` Attention: ${allFailures.map(f => `${f.pc}: ${failureText(f.reason, 'a returned daily table')}`).join('; ')}.` : ''}`;
        const mergedReceipt: OfficeReceipt = {
          ...receipt,
          status: mergedStatus,
          success: mergedSuccess,
          failures: allFailures,
          ...(mergedDeviceReceipts ? { deviceReceipts: mergedDeviceReceipts } : {}),
        };
        const publishedCard = {
          ...card,
          id: cardId,
          title: 'Three branches closed',
          result: mergedResult,
        };
        await host.publish(mergedReceipt, publishedCard);

        const cardObj: BranchesClosedCard = {
          id: cardId,
          title: publishedCard.title,
          result: mergedResult,
          includedCount: includedInputs.size,
          totalShops: 3,
          missingPcs: missingNames,
          ...(missingNames.length
            ? {
                retry: {
                  label: `Ask ${missingNames.join(', ')} again`,
                  missingPcs: missingNames,
                  run: () => retryMissing(),
                },
              }
            : {}),
        };
        lastReceipt = {
          ...mergedReceipt,
          cardId,
          card: cardObj,
          retryMissing,
        };
      },
    };

    await runOfficeJob({ kind: 'office-fanout', targetTags, task: request }, wrapped);
    return lastReceipt;
  }

  async function retryMissing(pcId?: string): Promise<BranchesClosedReceipt> {
    if (inFlight) return inFlight;
    const missing = targetPcs.map(p => p.id).filter(id => !includedInputs.has(id));
    if (pcId !== undefined) {
      if (!targetPcs.some(p => p.id === pcId)) throw Error(`Unknown shop PC: ${pcId}`);
      if (!missing.includes(pcId)) return lastReceipt;
    }
    const subset = pcId !== undefined ? [pcId] : missing;
    if (!subset.length) return lastReceipt;
    inFlight = runSubset(subset).finally(() => { inFlight = null; });
    return inFlight;
  }

  inFlight = runSubset(null).finally(() => { inFlight = null; });
  return inFlight;
}
