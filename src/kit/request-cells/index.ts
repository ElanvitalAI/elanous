// A PR list in an authorized request is a board operation. The inbox owns reply deduplication.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import type { Message } from '../../msg/msg-store.js';
import type { DoorReply } from '../../loop-agent/own-inbox.js';
import { readBoardPointer } from '../../ops-dashboard/current-version.js';
import { addItems, listChecklist, setItemIfSnapshot, unassignItem, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';
import { liveGhGovernorPolicy } from '../gh-governor/index.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';

function policy() {
  const path = resolve(import.meta.dir, '../../../graphs/policies/request-cells.yaml');
  const y = parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  function seats(key: string): string[] {
    const xs = y[key];
    if (!Array.isArray(xs) || !xs.every(x => typeof x === 'string' && x.trim())) throw Error(key);
    return xs.map(x => x.trim().toUpperCase());
  }
  const priority = y.priority;
  if (priority !== 'P0' && priority !== 'P1' && priority !== 'P2') throw Error('priority');
  if (typeof y.cell_prefix !== 'string' || !/^[A-Z][A-Z0-9-]+-$/.test(y.cell_prefix)) throw Error('cell_prefix');
  const bytes = Number(y.tsv_max_bytes);
  if (!Number.isSafeInteger(bytes)) throw Error('tsv_max_bytes');
  return { actors: seats('actors'), senders: seats('senders'), clear: seats('clear_owners'),
    prefix: y.cell_prefix, priority, maxBytes: Math.max(1, Math.min(bytes, 16 * 1024 * 1024)) } as const;
}

function collectTsv(path: string, maxBytes: number, prs: Set<number>) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > maxBytes) throw Error('Invalid TSV');
  const [header, ...rows] = readFileSync(path, 'utf8').split(/\r?\n/);
  const col = header?.split('\t').findIndex(x => x.trim().toLowerCase() === 'pr') ?? -1;
  if (col < 0) throw Error('Missing pr column');
  for (const row of rows) {
    const value = row.split('\t')[col]?.trim().replace(/^#/, '');
    if (value && /^\d{4,7}$/.test(value)) prs.add(Number(value));
  }
}

const pending: DoorReply = { retry: true, durableRetry: true, reply: '', refs: [] };

function requestedPrs(body: string) {
  return new Set(Array.from(body.matchAll(/(?<![\w/])#(\d{4,7})\b/g), x => Number(x[1])));
}

function requestedTsvs(body: string) {
  return new Set(Array.from(body.matchAll(/(?:^|[\s(«'"`=])(\/[^\s»'"`)]+\.tsv)\b/g), x => x[1]!));
}


export function requestCellsDoor(address: string, root: string, now: Date) {
  let p: ReturnType<typeof policy>;
  try { p = policy(); } catch (error) {
    debug.log('request-cells', 'invalid-policy', { error: String(error) });
    // The affected actors and senders are unknown until policy is readable. Hold
    // possible PR-list requests without granting any authority or writing work.
    return (m: Message): DoorReply | null =>
      (m.kind === 'request' || m.intent === 'request') &&
      (requestedPrs(m.body).size > 0 || requestedTsvs(m.body).size > 0) ? pending : null;
  }
  if (!p.actors.includes(address.toUpperCase())) return null;
  return (m: Message): DoorReply | null => {
    if (!p.senders.includes(m.from.trim().toUpperCase()) || (m.kind !== 'request' && m.intent !== 'request')) return null;
    const prs = requestedPrs(m.body);
    const paths = requestedTsvs(m.body);
    if (!prs.size && !paths.size) return null;
    try {
      for (const path of paths) collectTsv(path, p.maxBytes, prs);
    } catch {
      return { citeInRefsOnly: true, reply: 'No changes. Resend a readable TSV with a pr column within the size limit.', refs: ['request-cells:tsv'] };
    }
    if (!prs.size) return { citeInRefsOnly: true,
      reply: 'No changes. Resend a TSV with at least one valid PR number in the pr column.', refs: ['request-cells:tsv'] };
    // A failed board read/write must leave the mail pending instead of falling through to the voice.
    try {
      const version = readBoardPointer();
      const snapshot = readOpenPrSnapshotFile(root, { slug: null });
      const limits = liveGhGovernorPolicy()?.snapshot;
      if (!version || !snapshot || !limits || now.getTime() - snapshot.fetchedAt > limits.staleMaxSec * 1000
        || snapshot.skipped?.some(x => prs.has(x.number))) return pending;
      const open = new Map(snapshot.prs.filter(x => !x.state || x.state === 'OPEN').map(x => [x.number, x]));
      const board = listChecklist(version);
      const cells = new Map(board.items.map(x => [x.id, x]));
      const releaseReason = `Release coordinator hold for ${m.from} request msg:${m.id}`;
      const clearedIds = new Set(board.history.filter(x => x.field === 'claim' && x.to === null && x.reason === releaseReason).map(x => x.id));
      const reopenReason = `Open PR requested in msg:${m.id}`;
      const reopened = new Set(board.history.filter(x => x.field === 'status' && x.to === 'yellow' && x.reason === reopenReason).map(x => x.id));
      const conflicts = [...prs].filter(pr => open.has(pr) && (['green', 'done'].includes(cells.get(p.prefix + pr)?.status ?? '') || reopened.has(p.prefix + pr))).sort((a, b) => a - b);
      const additions: ChecklistAddInput[] = [];
      let cleared = 0, existing = 0, registered = 0, skipped = 0;
      for (const pr of [...prs].sort((a, b) => a - b)) {
        if (conflicts.includes(pr)) {
          const row = cells.get(p.prefix + pr);
          if (row && (row.status === 'green' || row.status === 'done')) {
            setItemIfSnapshot(version, row.id, { status: 'yellow', reason: reopenReason }, address, row);
          }
          const owner = row?.owner?.trim().toUpperCase().split(/[/:]/)[0];
          if (owner && row?.owner && !row.writer && p.clear.includes(owner)) {
            const result = unassignItem(version, row.id, { actor: address, expectedWriterlessOwner: row.owner, reason: releaseReason });
            if (result.outcome === 'unassigned') cleared++;
          } else if (row && clearedIds.has(row.id) && !row.owner) cleared++;
          continue;
        }
        const info = open.get(pr);
        if (!info) { skipped++; continue; }
        const id = p.prefix + pr;
        const row = cells.get(id);
        if (row) {
          if (row.source === `msg:${m.id}`) { registered++; continue; }
          if (clearedIds.has(id) && !row.owner) { cleared++; continue; }
          const owner = row.owner?.trim().toUpperCase().split(/[/:]/)[0];
          if (owner && row.owner && !row.writer && p.clear.includes(owner)) {
            const result = unassignItem(version, id, { actor: address, expectedWriterlessOwner: row.owner,
              reason: releaseReason });
            if (result.outcome === 'unassigned') { cleared++; continue; }
          }
          existing++;
          continue;
        }
        const claim = `#${pr} merges with a green same-head receipt or closes as obsolete with a reason`;
        additions.push({
          id, title: `Land repair #${pr} — ${info.title ?? ''}`.slice(0, 160), priority: p.priority, dispatchKind: 'code',
          body: `Repair PR #${pr} at ${info.headRefName ?? `pull/${pr}/head`} (${info.headRefOid}). Resolve review findings and failing checks, then push for review.`,
          doneCriterion: claim, source: `msg:${m.id}`, contract: repairCellContract(id, pr, 'supply-order', claim),
          origin: { by: 'generator', generator: 'request-cells', purpose: 'work' },
        });
      }
      if (additions.length) {
        const previous = process.env.ELANOUS_TRACK;
        try {
          process.env.ELANOUS_TRACK = address;
          const result = addItems(version, additions.map(cell => ({ ...cell, origin: cell.origin })));
          if (result.errors.length) {
            debug.log('request-cells', 'add-refused', { mail: m.id, version, first: result.errors[0] });
            return pending;
          }
        } finally {
          if (previous === undefined) delete process.env.ELANOUS_TRACK;
          else process.env.ELANOUS_TRACK = previous;
        }
      }
      const conflictReply = conflicts.length ? ` · conflict: completed repair ${conflicts.map(pr => p.prefix + pr).join(', ')} has an open PR; request a new repair cell from the coordinator.` : '';
      return { citeInRefsOnly: true, reply: `registered ${registered + additions.length} · cleared ${cleared} · existing ${existing} · skipped ${skipped}${conflictReply}`,
        refs: [`request-cells:${version}:${m.id}`] };
    } catch (error) {
      debug.log('request-cells', 'pending', { mail: m.id, error: String(error) });
      return pending;
    }
  };
}
