import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit, type DeskStore } from '../../../kit/gate-desk/index.js';

const kinds = () => parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
const head = 'a'.repeat(40);
const mains = ['b', 'c', 'd'].map(c => c.repeat(40));
const now = Date.parse('2026-12-22T03:00:00Z');

// Synthetic requests enter the same submit function used by liveSubmitAsk.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd)
// are not applicable: this scene mutates only the desk ledger and starts no processes.
for (const kind of ['cheap-check', 'pregate-light']) {
  test(`PREGATE-SUPERSEDE-MAIN-PIN: ${kind} three mains leave one queued`, () => {
    const root = mkdtempSync(join(tmpdir(), 'supersede-main-'));
    try {
      const store = fileDeskStore(root), policy = kinds();
      const ask = (main: string, pr = '42', h = head) => submit(store, policy,
        { kind, by: 'sim', params: { pr, head: h, main } }, now);
      const otherPr = ask(mains[0]!, '43').job;
      const otherHead = ask(mains[0]!, '42', 'e'.repeat(40)).job;
      const pins = mains.map(main => ask(main).job);
      expect(pins.map(j => store.read(j.key)?.status)).toEqual(['cancelled', 'cancelled', 'queued']);
      expect(pins.slice(0, 2).map(j => store.read(j.key)?.cancellation)).toEqual([
        { by: 'gate-desk', why: 'superseded' }, { by: 'gate-desk', why: 'superseded' },
      ]);
      expect(store.read(otherPr.key)?.status).toBe('queued');
      if (kind === 'pregate-light') {
        expect(store.read(otherHead.key)?.status).toBe('cancelled');
        expect(store.read(otherHead.key)?.cancellation).toEqual({
          by: 'gate-desk', why: 'superseded:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        });
        expect(ask(mains[0]!, '42', 'e'.repeat(40)).job.status).toBe('cancelled');
      } else {
        expect(store.read(otherHead.key)?.status).toBe('queued');
      }
      expect(ask(mains[2]!).reused).toBe(true);
      expect(ask(mains[0]!).job.status).toBe('cancelled'); // stale replay cannot revive a pin
      expect(store.read(pins[2]!.key)?.status).toBe('queued');
      const events = readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
      expect(events.filter(e => e.ev === 'cancelled' && e.why === 'superseded')).toHaveLength(2);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test(`PREGATE-SUPERSEDE-MAIN-PIN: ${kind} preserves running and dispatch-racing jobs`, () => {
    const root = mkdtempSync(join(tmpdir(), 'supersede-running-'));
    try {
      const base = fileDeskStore(root), policy = kinds();
      let racingKey: string | undefined;
      const store: DeskStore = { ...base, withLock(key, fn) {
        // Dispatch wins after submit's queue snapshot but before cancellation takes the job lock.
        if (key === racingKey) {
          racingKey = undefined;
          const job = base.read(key)!;
          base.write({ ...job, status: 'running', startedAt: new Date(now).toISOString() });
        }
        return base.withLock(key, fn);
      } };
      const ask = (main: string) => submit(store, policy, { kind, by: 'sim', params: { pr: '42', head, main } }, now).job;
      const first = ask(mains[0]!);
      base.write({ ...first, status: 'running' });
      const second = ask(mains[1]!);
      racingKey = second.key;
      const third = ask(mains[2]!);
      expect([first, second, third].map(j => base.read(j.key)?.status)).toEqual(['running', 'running', 'queued']);
      expect(base.list().some(j => j.cancellation)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
