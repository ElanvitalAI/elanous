/** A carrier's usable memory observation, shared by the office and Mac guest discovery. */
import type { CarrierSh } from './win-scenario-prlctl-transport.js';

/**
 * Read macOS memory the same way every carrier consumer does: free, inactive and
 * speculative pages are reclaimable.  A partial vm_stat is not an observation.
 */
export function readCarrierMemoryMb(sh: CarrierSh): number | null {
  let result: { status: number | null; stdout: string };
  try { result = sh('vm_stat'); } catch { return null; }
  if (result.status !== 0) return null;
  const page = /page size of\s+(\d+)\s+bytes/i.exec(result.stdout);
  if (!page) return null;
  const pages: number[] = [];
  for (const kind of ['free', 'inactive', 'speculative'] as const) {
    const match = new RegExp(`^Pages ${kind}:\\s*([\\d.]+)`, 'im').exec(result.stdout);
    if (!match) return null;
    const count = Number(match[1]!.replace(/\./g, ''));
    if (!Number.isSafeInteger(count) || count < 0) return null;
    pages.push(count);
  }
  const bytes = Number(page[1]) * pages.reduce((sum, count) => sum + count, 0);
  if (!Number.isSafeInteger(Number(page[1])) || Number(page[1]) <= 0 || !Number.isFinite(bytes)) return null;
  return Math.floor(bytes / 1024 ** 2);
}
