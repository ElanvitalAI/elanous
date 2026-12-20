import { expect, test } from 'bun:test';
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { answerOwnInbox } from '../../../loop-agent/own-inbox.js';
import { capacityDoor } from '../../../kit/capacity-door/index.js';
import { liveCapacityDoorPolicy, liveCapacityDoorPorts } from '../../../kit/capacity-door/live.js';
import { liveHandPoolScalePolicy } from '../../../kit/hand-pool-scale/live.js';
import { showRows } from '../../../kit/ops-values/live.js';
import { loadReviewHostCapsPolicy } from '../../../kit/review-host-caps/index.js';
import { trainWorkers } from '../../../land-graph/train/live.js';
import { loadLeasesStrict, resRoot } from '../../../res-graphs/burst.js';
import { activeResourcePools, declareResourcePool, readResourceLedger, recordSlotCapacityPolicy, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';

test('GOAL-GUARDIAN-CAPACITY-DOOR-ALL-POOLS-PROOF · real inbox, isolated ledgers, zero voice turns', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'guardian-pools-'));
  const now = new Date(), ledger = resourceLedgerPath(stateRoot), policy = liveCapacityDoorPolicy();
  const store = new MsgStore(join(stateRoot, 'msg.db'), { now: () => now });
  try {
    const poolCapsFile = join(stateRoot, 'caps.json');
    writeFileSync(poolCapsFile, JSON.stringify({ review_cap: { fixture: 1 } }));
    const review = () => ({ policy: { ...loadReviewHostCapsPolicy(), poolCapsFile }, waitP50: null,
      hosts: [{ host: 'fixture', ncpu: 8, ramGiB: 32, load1: 0, cap: JSON.parse(readFileSync(poolCapsFile, 'utf8')).review_cap.fixture }] });
    {
      const kind = 'train-slot', purpose = 'land';
      const host = `fixture-${purpose}`;
      declareResourcePool({ purpose, fanoutGroupId: purpose,
        members: [{ host, count: 1, digest: `sha256:${'a'.repeat(64)}`, role: 'executor' }],
        fanoutGroup: { shard: { kind: 'code', input: 'pr', result: 'verdict', fingerprint: 'v1' } },
        fingerprint: { runtime: 'bun', environment: 'linux', skillPacks: [] }, cleanup: { procedure: 'clean', verify: 'check' } }, now, ledger);
      recordSlotCapacityPolicy({ kind, host, capacity: 3 }, now, ledger);
    }
    const dir = join(resRoot(stateRoot), 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: ['fixture-a', 'fixture-b'].map(host => ({ host, market: 'spot', state: 'ready', hourlyUsd: 1 })) }));
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: now, monthSpendUsd: 0, runRateUsd: 0, hoursLeft: 1 }));
    const ports = liveCapacityDoorPorts(policy, { now, stateRoot, seatState: stateRoot, review });
    async function ask(from: string, body: string, refs: string[] = []) {
      const { id } = store.post({ from, to: 'GUARDIAN', kind: 'request', intent: 'request', body, refs });
      const report = await answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now, voice: async m => {
        const a = await capacityDoor({ ...m, body: m.rawBody ?? m.body }, policy, ports, now);
        if (!a) throw new Error('fell through to voice');
        return { reply: a.reply, refs: [...a.refs], folded: false };
      } });
      expect(report.answered).toBe(1);
      return (store.db.query('SELECT body FROM msg_messages WHERE reply_to = ?').get(id) as { body: string }).body;
    }
    expect(await ask('OP', 'review-slot 슬롯 2개 늘려')).toContain('1→3');
    expect(await ask('OP', 'scale', ['capacity:train-slot:+2'])).toContain('1→3');
    expect(trainWorkers(6, stateRoot)).toBe(8);
    expect(review().hosts[0]!.cap).toBe(3);
    expect(await ask('TC', 'hand 슬롯 2개 늘려')).toContain('30→32');
    expect(liveHandPoolScalePolicy(undefined, stateRoot).maxHands).toBe(32);
    const registry = showRows({ stateRoot, now });
    expect(registry.error).toBeNull();
    for (const pool of policy.pools.filter(p => p.opsKey)) {
      expect(registry.rows.find(row => row.key === pool.opsKey)).toMatchObject({
        source: 'ledger', effective: pool.kind === 'train-slot' ? 8 : 32,
      });
    }
    expect(await ask('TC', 'hand 슬롯 2개 늘려')).toContain('daily hand budget exceeded');
    expect(liveHandPoolScalePolicy(undefined, stateRoot).maxHands).toBe(32);
    expect(await ask('DIRECTOR', 'spot 슬롯 2개 늘려')).toContain('0→2');
    expect(loadLeasesStrict(resRoot(stateRoot)).map(l => l.host)).toEqual(['fixture-a', 'fixture-b']);
    expect(await ask('RANDOM', 'hand 슬롯 1개 늘려')).toContain('not authorised');
    expect(await ask('CLAUDE-OP', 'train-slot 슬롯 1개 늘려')).toContain('insufficient budget');
    expect(trainWorkers(6, stateRoot)).toBe(8);
    const events = readResourceLedger(ledger);
    expect(activeResourcePools(events).map(p => [p.purpose, p.members[0]!.count]).sort()).toEqual([['land', 3]]);
    expect(events.flatMap(e => e.event === 'res-decision' ? [[e.row.action, e.row.decision]] : [])).toEqual([
      ['review-slot+2', 'allow'], ['train-slot+2', 'allow'], ['hand+2', 'allow'], ['hand+2', 'deny'], ['spot+2', 'allow'], ['hand+1', 'deny'], ['train-slot+1', 'deny']]);
  } finally { store.close(); rmSync(stateRoot, { recursive: true, force: true }); }
});
