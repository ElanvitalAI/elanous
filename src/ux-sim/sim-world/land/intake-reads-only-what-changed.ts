import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { utimesSync } from 'node:fs';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake, type GreenPr } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INTAKE-READS-ONLY-WHAT-CHANGED',
  title: 'A new green passes 76 unchanged parked PRs in the same round',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'green'), queue = fileQueueStore(join(root, 'queue'));
    let now = Date.UTC(2026, 11, 20), unread = new Set<number>();
    const heads = new Map<number, string>(), holds = new Map<number, string | null>(), calls: number[][] = [];
    const rows: Record<string, unknown>[] = [];
    const head = (n: number) => n.toString(16).padStart(40, '0');
    const publish = (pr: number, sha: string, suffix: string, time: number) => {
      const name = `${pr}-${sha.slice(0, 12)}-${suffix}`;
      writePregateReceipt(join(dir, name), { pr, head: sha, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, name, 'receipt.json'), time / 1000, time / 1000);
    };
    for (let pr = 1; pr <= 76; pr++) {
      const sha = head(pr * 2 ** 28); heads.set(pr, sha); holds.set(pr, 'review'); publish(pr, sha, 'first', now - pr * 1000);
    }
    const inputs = () => new Map([...heads].map(([pr, sha]) => [pr, { head: sha, hold: holds.get(pr) ?? null }]));
    const intake = createGreenIntake({ dir, queue, ledgerFile: join(root, 'ledger'), ledger: row => rows.push(row), now: () => now,
      parkedInputs: inputs,
      facts: async prs => {
        calls.push([...prs]);
        return new Map(prs.filter(pr => !unread.has(pr)).map(pr => [pr, {
          head: heads.get(pr)!, state: 'OPEN', draft: false, roundCap: false, held: holds.get(pr),
        } satisfies GreenPr]));
      },
      readCurrent: pr => ({ head: heads.get(pr)!, state: 'OPEN', draft: false }),
    }, { cap: 3, tickMs: 1000, windowMs: 86_400_000 });
    await intake.sweep();
    assert.deepEqual(calls[0], Array.from({ length: 76 }, (_, i) => i + 1));
    assert.deepEqual(parseQueue(queue.snapshot()), []);
    const sha77 = head(77 * 2 ** 28); heads.set(77, sha77); holds.set(77, null); publish(77, sha77, 'new', ++now);
    await intake.sweep();
    assert.deepEqual(calls[1], [77]);
    assert.deepEqual(parseQueue(queue.snapshot()).map(q => q.pr), [77]);
    const observation = rows.filter(r => r.event === 'train.green-intake-facts');
    assert.deepEqual(observation[1]?.skipped, Array.from({ length: 76 }, (_, i) => i + 1));
    ctx.recorder.event('rounds', { asked: calls.slice(0, 2), skipped: observation.map(r => r.skipped), line: queue.snapshot() });

    // Each changed key is asked immediately; missing answers are retried rather than cached.
    const sha1 = 'f'.repeat(40); heads.set(1, sha1); publish(1, sha1, 'head', ++now);
    holds.set(2, null);
    publish(3, heads.get(3)!, 'new-receipt', ++now);
    unread = new Set([3]);
    await intake.sweep();
    assert.deepEqual(new Set(calls[2]), new Set([1, 2, 3]));
    assert.ok(parseQueue(queue.snapshot()).some(q => q.pr === 2));
    unread.clear();
    await intake.sweep();
    assert.deepEqual(calls[3], [3]);
    now += 60_001;
    await intake.sweep();
    assert.ok(calls[4]!.includes(3)); // time bound detects unwritten changes
    ctx.recorder.event('recovery', { changed: calls[2], retry: calls[3], expired: calls[4] });
    // A cached held orphan stays unseen while other PRs are read, then boards after release.
    {
      const dir = join(root, 'held-orphan'), queue = fileQueueStore(join(root, 'held-orphan-queue'));
      let time = now;
      const heads = new Map<number, string>(), holds = new Map<number, string | null>();
      const publish = (pr: number, age: number) => {
        const sha = head(pr * 2 ** 28), name = `${pr}-${sha.slice(0, 12)}-receipt`;
        heads.set(pr, sha);
        writePregateReceipt(join(dir, name), { pr, head: sha, status: 'LIGHT_PASS_NOT_FULL_GATE' });
        utimesSync(join(dir, name, 'receipt.json'), (time - age) / 1000, (time - age) / 1000);
      };
      const intake = createGreenIntake({ dir, queue, ledgerFile: join(root, 'held-orphan-ledger'), ledger: () => {}, now: () => time,
        parkedInputs: () => new Map([...heads].map(([pr, sha]) => [pr, { head: sha, hold: holds.get(pr) ?? null }])),
        facts: async prs => new Map(prs.map(pr => [pr, { head: heads.get(pr)!, state: 'OPEN', draft: false, roundCap: false, held: holds.get(pr) } satisfies GreenPr])),
        readCurrent: pr => ({ head: heads.get(pr)!, state: 'OPEN', draft: false }),
      }, { cap: 3, tickMs: 1000, windowMs: 10_000 });
      holds.set(101, 'review'); publish(101, 20_000);
      await intake.sweep();
      holds.set(102, null); publish(102, 0);
      await intake.sweep();
      time++;
      holds.set(103, null); publish(103, 0);
      await intake.sweep();
      holds.set(101, null);
      await intake.sweep();
      assert.ok(parseQueue(queue.snapshot()).some(q => q.pr === 101));
    }

    // More cached orphans than the sweep budget must not hide an older fresh orphan.
    {
      const dir = join(root, 'orphan-budget'), queue = fileQueueStore(join(root, 'orphan-budget-queue'));
      let time = now;
      const heads = new Map<number, string>(), holds = new Map<number, string | null>(), asked: number[][] = [];
      const publish = (pr: number, age: number) => {
        const sha = head(pr * 2 ** 28), name = `${pr}-${sha.slice(0, 12)}-receipt`;
        heads.set(pr, sha);
        writePregateReceipt(join(dir, name), { pr, head: sha, status: 'LIGHT_PASS_NOT_FULL_GATE' });
        utimesSync(join(dir, name, 'receipt.json'), (time - age) / 1000, (time - age) / 1000);
      };
      const intake = createGreenIntake({ dir, queue, ledgerFile: join(root, 'orphan-budget-ledger'), ledger: () => {}, now: () => time,
        parkedInputs: () => new Map([...heads].map(([pr, sha]) => [pr, { head: sha, hold: holds.get(pr) ?? null }])),
        facts: async prs => {
          asked.push([...prs]);
          return new Map(prs.map(pr => [pr, { head: heads.get(pr)!, state: 'OPEN', draft: false, roundCap: false, held: holds.get(pr) } satisfies GreenPr]));
        },
        readCurrent: pr => ({ head: heads.get(pr)!, state: 'OPEN', draft: false }),
      }, { cap: 3, tickMs: 1000, windowMs: 10_000, orphanPerSweep: 2 });
      for (const pr of [201, 202, 203]) { holds.set(pr, 'review'); publish(pr, 0); }
      await intake.sweep();
      time += 11_000;
      holds.set(204, null); publish(204, 20_000);
      await intake.sweep();
      assert.deepEqual(asked[1], [204]);
      assert.ok(parseQueue(queue.snapshot()).some(q => q.pr === 204));
    }
    return { ok: true };
  },
}];
