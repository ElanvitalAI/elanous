import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { taskAgentStatePath, updateTaskCardsAtomically } from '../../task-agent/task-card-state.js';
import { TASK_CARD_PREFIX } from '../../task-agent/task-card-prefix.js';
import type { TaskCard } from '../../task-agent/task-hand.js';
import { findKnownHoles, type Hole } from './known-holes.js';

type Receipt = { day: string; holes: Hole[] };
type Request = (input: string, init: RequestInit) => Promise<Response>;

/** A daily receipt is committed before card handoff, so a cut is resumed without another query. */
export async function runDailyHoles(input: { lockfile: string; stateRoot: string; now?: Date; request?: Request }) {
  const now = input.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const dir = join(input.stateRoot, 'quality', 'known-holes');
  mkdirSync(dir, { recursive: true });
  const lock = await acquireLockAsync(join(dir, 'daily.lock'), { breakDeadHolder: true, maxTries: 2400 });
  try {
    const file = join(dir, 'latest.json');
    let receipt: Receipt | undefined;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid vulnerability receipt');
      receipt = parsed as Receipt;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (receipt && (!/^\d{4}-\d{2}-\d{2}$/.test(receipt.day) || !Array.isArray(receipt.holes) || receipt.holes.some(h => !h || typeof h.id !== 'string' || !h.id.trim() || typeof h.package !== 'string' || !h.package || typeof h.version !== 'string' || !h.version))) throw new Error('Invalid vulnerability receipt');
    if (receipt && receipt.day > day) throw new Error('Vulnerability receipt is from the future');
    const handoff = (pending: Receipt) => {
      const byId = new Map<string, Hole[]>();
      for (const hole of pending.holes) byId.set(hole.id, [...(byId.get(hole.id) ?? []), hole]);
      updateTaskCardsAtomically(taskAgentStatePath(input.stateRoot), current => {
        if (!lock.stillHeld()) throw new Error('Vulnerability check lost its lock');
        const cards: TaskCard[] = [];
        for (const [id, findings] of byId) {
          const cardId = `${TASK_CARD_PREFIX}vuln-${createHash('sha256').update(id).digest('hex').slice(0, 40)}`;
          if (current[cardId]) continue;
          cards.push({ id: cardId, status: 'handed', createdAt: now.toISOString(), history: [],
            text: `Investigate known vulnerability ${id}\nAffected locked npm packages: ${findings.map(h => `${h.package}@${h.version}`).join(', ')}\nSource: https://osv.dev/vulnerability/${encodeURIComponent(id)}\nDetermine exposure and remediate or document why unreachable.` });
        }
        return cards.length ? cards : undefined;
      });
      return byId.size;
    };
    // Finish the previous handoff before replacing its receipt, including after midnight.
    if (receipt) handoff(receipt);
    const reused = receipt?.day === day;
    if (!reused) {
      const holes = await findKnownHoles(input.lockfile, input.request);
      receipt = { day, holes };
      if (!lock.stillHeld()) throw new Error('Vulnerability check lost its lock');
      const temp = join(dir, `latest.${process.pid}.tmp`);
      writeFileSync(temp, JSON.stringify(receipt));
      renameSync(temp, file);
    }
    if (!receipt || !lock.stillHeld()) throw new Error('Vulnerability check lost its lock');
    const cards = handoff(receipt);
    return { day, reused, holes: receipt.holes, cards };
  } finally { lock.release(); }
}

export async function dailyHolesMain() {
  const repo = resolve(import.meta.dir, '../../..');
  const result = await runDailyHoles({ lockfile: join(repo, 'bun.lock'), stateRoot: effectiveInstanceRoot() });
  console.log(JSON.stringify({ outcome: 'ok', ...result }));
}
if (import.meta.main) await dailyHolesMain();
