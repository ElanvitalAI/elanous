import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fedStatePath, readFacts, recordFact, type Fact } from '../../fed-state/ledger.js';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { MsgStore } from '../../msg/msg-store.js';
import { HAND_POOL_SOURCE, quarantinedSeats } from '../hand-pool-scale/index.js';
import { liveHandPoolScalePolicy } from '../hand-pool-scale/live.js';
import { workProgress } from './zombie.js';
import { liveQuarantinedHands, zombieObservations } from './zombie-live.js';

const KEYS = ['ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'] as const, before = KEYS.map(k => process.env[k]), dirs: string[] = [];
afterEach(() => { KEYS.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; }); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the rows a stall judgement needs give the same answer as the whole ledger (STALL-READS-ITS-ROWS)', () => {
  const root = mkdtempSync(join(tmpdir(), 'zombie-live-')); dirs.push(root);
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  const now = Date.now(), H = 3_600_000, at = (h: number) => new Date(now - h * H).toISOString(), path = fedStatePath(root);
  const put = (f: Partial<Fact> & { ts: string; type: Fact['type'] }) => expect(recordFact(f as Fact, path)).toBe(true);
  put({ ts: at(400), type: 'work', state: 'claimed', seat: 'HAND-1' }); // its last sign of work is far older than every window
  put({ ts: at(300), type: 'hand', state: 'quarantined', seat: 'HAND-2', source: 'stall-elan' }); // over
  put({ ts: at(3), type: 'mail', state: 'sent', seat: 'HAND-1' });
  put({ ts: at(2), type: 'hand', state: 'quarantined', seat: 'HAND-3', source: 'stall-elan' });
  put({ ts: at(0.5), type: 'hand', kind: 'working-without-cell', seat: 'HAND-4', source: HAND_POOL_SOURCE, result: at(1) });
  put({ ts: at(0.2), type: 'turn', state: 'mail', seat: 'HAND-4' });
  const store = new MsgStore(defaultMsgStorePath(), { now: () => new Date(now - H) });
  try { for (const to of ['HAND-1', 'HAND-9', 'OP']) store.post({ from: 'TC', to, kind: 'request', body: `for ${to}` }); } finally { store.close(); }

  const all = readFacts({ until: new Date(now + 1) }).facts, policy = liveHandPoolScalePolicy(), got = zombieObservations(now, 10, ['HAND-1', 'hand-4']);
  expect(all).toHaveLength(6);
  expect(got.progress).toEqual(workProgress(all));
  expect([...got.progress.keys()].sort()).toEqual(['HAND-1', 'HAND-4']);
  expect(got.quarantined).toEqual(quarantinedSeats(all, now, policy));
  expect([...liveQuarantinedHands(now)]).toEqual(['HAND-3']);
  expect([...got.pool]).toEqual([['HAND-4', Date.parse(at(1))]]);
  expect([...got.mail.keys()]).toEqual(['HAND-1']); // a hand that is not judged is not read
});
