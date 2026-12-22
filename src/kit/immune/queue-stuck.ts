import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { fileQueueStore, parseQueue } from '../../land-graph/train/queue.js';
import { policiesDir } from '../ops-values/reader.js';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import type { QueueImmunePorts } from './queue-patrol.js';

const domain = 'immune-queue-stuck';
const parked = (note: string) => /\b(?:parked:|reboard-wait:)/u.test(note);

function trainTail(file: string, bytes: number) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(Math.min(size, bytes));
    if (readSync(fd, buf, 0, buf.length, start) !== buf.length) throw new Error('Incomplete train ledger read');
    const lines = buf.toString('utf8').split('\n');
    if (start) lines.shift();
    return { rows: lines.filter(l => l.trim()).map(l => JSON.parse(l)), truncated: start > 0 };
  } finally { closeSync(fd); }
}


/** A bounded first aid for intake starvation. Reorder only; admission, head and review checks remain the train's. */
export function patrolStuckQueue(p: QueueImmunePorts, queueFile: string, ledgerFile: string): number[] {
  const dir = p.policyDir ?? policiesDir();
  const immune = parse(readFileSync(join(dir, 'immune.yaml'), 'utf8'));
  const aid = immune.antigens?.find((a: { id: string }) => a.id === 'queue.car-stuck')?.first_aid;
  const wait = immune.queue_patrol?.stuck_wait_min;
  const tailKb = immune.queue_patrol?.tail_kb;
  const window = parse(readFileSync(join(dir, 'land-train.yaml'), 'utf8')).intake?.window;
  if (aid?.grade !== 'auto' || aid.action !== 'promote-to-intake' ||
      typeof tailKb !== 'number' || !Number.isFinite(tailKb) || typeof wait !== 'number' || !Number.isFinite(wait) || typeof window !== 'number' || !Number.isFinite(window)) return [];
  const owner = immune.antigens.find((a: { id: string }) => a.id === 'queue.car-stuck').owner;
  if (typeof owner !== 'string' || !owner.trim() || !Number.isFinite(p.now.getTime())) return [];
  const waitMin = Math.max(1, wait), width = Math.max(1, Math.floor(window));
  let promoted: { pr: number; id: string } | undefined;
  // Observe, judge and rewrite inside the SAME lock as train.take and concurrent queue writers.
  fileQueueStore(queueFile).transact(before => {
    const queue = parseQueue(before);
    const tail = trainTail(ledgerFile, Math.max(1, Math.floor(tailKb)) * 1024);
    const ledger = tail.rows;
    if (ledger.some(r => !r || typeof r !== 'object' || !Number.isFinite(Date.parse(r.at)))) return;
    const cases = readCases(p.stateRoot, domain);
    const active = new Set<string>();
    const lines = before.split('\n');
    for (const [index, car] of queue.entries()) {
      if (parked(car.note)) continue;
      const raw = lines.filter(l => Number(l.split('|', 1)[0]) === car.pr);
      if (raw.length !== 1) continue; // ambiguous duplicate notes must not be collapsed by a healer
      const id = `${car.pr}:${createHash('sha256').update(raw[0]!).digest('hex')}`;
      active.add(id);
      const previous = cases.find(c => c.id === id);
      if (index < width) {
        if (previous && previous.state !== 'resolved') moveCase(p.stateRoot, domain, id, 'resolved', {
          by: p.by, why: 'Car is visible to train intake',
        }, p.now);
        continue;
      }
      const names = (r: Record<string, unknown>) => r.pr === car.pr ||
        ['cars', 'prs', 'landed', 'culprits', 'refused', 'requeued'].some(k => Array.isArray(r[k]) && r[k].includes(car.pr)) ||
        (Array.isArray(r.skipped) && r.skipped.some(s => s?.pr === car.pr));
      const recent = ledger.some(r => names(r) && Date.parse(r.at) >= (previous ? Date.parse(previous.detectedAt) : p.now.getTime()));
      if (recent) {
        if (previous && previous.state !== 'resolved') moveCase(p.stateRoot, domain, id, 'resolved', { by: p.by, why: 'Train named this car' }, p.now);
        continue;
      }
      // A successful promotion is not repeated for the same line. If it is displaced again, leave the receipt for its owner.
      if (previous?.state === 'resolved' && previous.meta.promoted === true) continue;
      const c = openCase(p.stateRoot, { domain, id, subject: `Queue car #${car.pr} outside intake`, owner,
        slaMin: waitMin, by: p.by, why: 'Unchanged queue line has no train observation',
        meta: { antigen: 'queue.car-stuck', pr: car.pr, line: raw[0], door: queueFile },
      }, p.now);
      if (!c || p.now.getTime() - Date.parse(c.detectedAt) < waitMin * 60_000) continue;
      // A truncated history cannot prove absence unless it still covers the entire observation window.
      if (tail.truncated && (!ledger.length || Date.parse(ledger[0].at) > Date.parse(c.detectedAt))) continue;
      const next = `${raw[0]}\n${lines.filter(l => l !== raw[0]).join('\n')}`;
      // Existing P0 priority may still fill the window. Never change priority or claim a treatment that cannot help.
      if (!parseQueue(next).slice(0, width).some(q => q.pr === car.pr)) {
        if (c.state !== 'escalated' && p.alert) {
          p.alert(`queue-stuck:${id}`, owner, `Queue car #${car.pr} is blocked by priority traffic; inspect train intake.`);
          moveCase(p.stateRoot, domain, id, 'escalated', { by: p.by, why: 'Priority window full; owner notified' }, p.now);
        }
        continue;
      }
      if (!moveCase(p.stateRoot, domain, id, 'acting', { by: p.by, why: 'Promote unchanged line into intake window' }, p.now)) continue;
      promoted = { pr: car.pr, id };
      return next; // one treatment per pulse
    }
    for (const c of cases) if (!active.has(c.id) && c.state !== 'resolved') {
      moveCase(p.stateRoot, domain, c.id, 'resolved', { by: p.by, why: 'Queue line removed, changed or parked' }, p.now);
    }
  });
  if (!promoted || !parseQueue(readFileSync(queueFile, 'utf8')).slice(0, width).some(q => q.pr === promoted!.pr)) return [];
  moveCase(p.stateRoot, domain, promoted.id, 'resolved', { by: p.by, why: 'Promotion read back in intake window',
    meta: { promoted: true, treatment: 'promote-to-intake' },
  }, p.now);
  return [promoted.pr];
}
