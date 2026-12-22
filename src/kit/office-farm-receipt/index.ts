// S: farm evidence has no judge intake. C: a receipt can cover several cells/PRs, or arrive before PR metadata.
// Q: can one replay attach only the exact covered heads, once? A: persist parked bindings and reuse winStore rows.
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { winPolicy, winStore } from '../../land-graph/win-real-machine.js';
import { bindsCell, prCellBinding } from '../../land-graph/cell-link.js';
import { guardReceiptArch } from '../../land-graph/win-receipt-runner-target.js';
import { readMeta } from '../pr-facts/meta-batch.js';
import { butlerHome } from '../../judge-butler/memory.js';
import type { PrMeta } from '../../judge-butler/collector.js';

interface Coverage { cell: string; pr: number; head: string }
export interface FarmReceipt {
  schema: 'office-farm-receipt/1'; id: string; hostHandle: string;
  arch: 'arm64' | 'x86_64'; result: 'pass' | 'fail'; pass: number; fail: number; covers: Coverage[];
}
interface Binding extends Coverage { status: 'attached' | 'parked'; reason: string }
export interface FarmIntake { receipt: FarmReceipt; rows: Binding[] }
export interface FarmPorts {
  store: ReturnType<typeof winStore>;
  resolve(pr: number): PrMeta | undefined;
}
const digest = /^[a-f0-9]{64}$/;
function parseReceipt(text: string): FarmReceipt {
  const r = JSON.parse(text) as FarmReceipt;
  if (!r || r.schema !== 'office-farm-receipt/1' || typeof r.id !== 'string' || !digest.test(r.id) ||
      typeof r.hostHandle !== 'string' || !digest.test(r.hostHandle) || !['arm64', 'x86_64'].includes(r.arch) ||
      !['pass', 'fail'].includes(r.result) || ![r.pass, r.fail].every(n => Number.isSafeInteger(n) && n >= 0) ||
      (r.result === 'pass' ? r.pass === 0 || r.fail !== 0 : r.fail === 0) || !Array.isArray(r.covers) || !r.covers.length ||
      !r.covers.every(c => c && typeof c.cell === 'string' && /^[A-Z][A-Z0-9-]*$/.test(c.cell) &&
        Number.isSafeInteger(c.pr) && c.pr > 0 && typeof c.head === 'string' && /^[a-f0-9]{40}$/.test(c.head))) {
    throw new Error('Invalid farm receipt');
  }
  // Allowlisted fields only: never retain raw logs, workstation names, credentials or producer extension fields.
  const covers = [...new Map<string, Coverage>(r.covers.map(c => {
    const row = { cell: c.cell, pr: c.pr, head: c.head };
    return [JSON.stringify(row), row];
  })).values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { schema: r.schema, id: r.id, hostHandle: r.hostHandle, arch: r.arch,
    result: r.result, pass: r.pass, fail: r.fail, covers };
}

/** Real judge intake. The farm worker supplies stdin; PR resolution is a port, never producer-supplied authority.
 * Observation/memory: private journal with every binding and reason. Recovery: replay the same receipt after metadata refresh.
 * Locks fail closed; a crashed writer's lock requires operator inspection/removal before replay. */
export function intakeFarmReceipt(root: string, text: string, ports: FarmPorts): FarmIntake & { added: number } {
  const receipt = parseReceipt(text);
  const dir = join(root, winPolicy().receipt_dir, 'farm-intake');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, receipt.id + '.json');
  const lock = file + '.lock';
  mkdirSync(lock, { mode: 0o700 });
  try {
    let prior: FarmIntake | undefined;
    try { prior = JSON.parse(readFileSync(file, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (prior && JSON.stringify(prior.receipt) !== JSON.stringify(receipt)) throw new Error('Farm receipt identity conflict');
    const rows: Binding[] = [];
    const save = () => {
      writeFileSync(file + '.tmp', JSON.stringify({ receipt, rows }), { mode: 0o600 });
      renameSync(file + '.tmp', file);
    };
    // Persist before side effects. Recovery checks canonical rows too (crash after append, before journal update).
    save();
    let added = 0;
    const groups = new Map<string, Coverage[]>();
    for (const c of receipt.covers) {
      const key = c.pr + ':' + c.head;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    for (const group of groups.values()) {
      const { pr, head } = group[0]!;
      let reason = '';
      try {
        const meta = ports.resolve(pr);
        if (!meta?.head || !meta.files || meta.body === undefined || meta.state !== 'MERGED') reason = 'pr-unknown';
        else if (meta.head !== head) reason = 'head-mismatch';
        else if (group.some(c => !bindsCell(prCellBinding({ ...meta, title: meta.title ?? '' }, group.map(x => ({ id: x.cell }))), c.cell).ok)) reason = 'cell-unbound';
        else if (guardReceiptArch(receipt.arch, { number: pr, files: [...meta.files], labels: [...(meta.labels ?? [])],
          title: meta.title ?? '', body: meta.body ?? '' })) reason = 'arch-mismatch';
        else if (!ports.store.show(pr).some(r => r.head === head && r.farmReceipt === receipt.id)) {
          ports.store.write({ pr, head, result: receipt.result, host: receipt.hostHandle, arch: receipt.arch,
            summary: `${receipt.pass} pass · ${receipt.fail} fail`, farmReceipt: receipt.id, cells: group.map(c => c.cell) });
          added++;
        }
      } catch { reason = 'intake-unavailable'; }
      rows.push(...group.map(c => ({ ...c, status: reason ? 'parked' as const : 'attached' as const, reason: reason || 'exact-head' })));
      save();
    }
    return { receipt, rows, added };
  } finally { rmdirSync(lock); }
}

export async function liveFarmIntake(root: string, repo: string, text: string) {
  const { landReceiptIdentity } = await import('../../cli/land-graph-cli.js');
  const meta = readMeta(join(butlerHome(root), 'pr-meta.json'));
  return intakeFarmReceipt(root, text, {
    store: winStore(root, head => landReceiptIdentity(root, repo).patchId(head), undefined, repo),
    resolve: pr => meta[pr],
  });
}
