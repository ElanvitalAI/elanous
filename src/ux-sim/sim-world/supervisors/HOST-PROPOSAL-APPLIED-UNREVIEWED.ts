import { join } from 'node:path';
import { hostRowOf, writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { liveConsumeProposals } from '../../../resource-ledger/host-proposals.js';
import { readResourceLedger, recordSlotCapacityPolicy, requestSlotLease } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const path = join(ctx.universeRoot, 'host-proposal-ledger.jsonl');
  const time = new Date('2026-12-22T12:00:00.000Z');
  let sequence = 0;
  const write = (w: Omit<HostWrite, 'reason'>) => writeHost({ ...w, reason: 'synthetic scene' }, { ledgerPath: path, now: new Date(time.getTime() + sequence++) });
  const row = (host: string) => hostRowOf(foldWorld(readResourceLedger(path), time).actors, host);
  write({ op: 'add', host: 'scene-a', by: 'GUARDIAN', addTags: ['role:release-host'] });
  write({ op: 'add', host: 'scene-b', by: 'GUARDIAN', addTags: ['role:hand'] });
  for (const host of ['scene-c', 'scene-d']) {
    write({ op: 'add', host, by: 'GUARDIAN', addTags: ['role:hand'] });
    write({ op: 'set', host, by: 'GUARDIAN', health: 'ready' });
  }
  recordSlotCapacityPolicy({ kind: 'gate-slot', host: 'scene-b', capacity: 1 }, time, path);
  const lease = requestSlotLease({ requestId: 'scene-work', kind: 'gate-slot', host: 'scene-b', runId: 'scene-run', consumer: 'scene', purpose: 'scene', ttlMs: 600000, env: { imageFresh: true, namespace: 'scene', providersAvailable: 1 } }, { path, now: time, policy: { capacity: 1, writtenBy: 'RES' } });
  const door = write({ op: 'tag', host: 'scene-a', by: 'OP', addTags: ['os:linux'] });
  write({ op: 'tag', host: 'scene-a', by: 'OP', addTags: ['arch:arm64'] });
  write({ op: 'tag', host: 'scene-a', by: 'OP', removeTags: ['role:release-host'] });
  write({ op: 'retire', host: 'scene-b', by: 'OP' });
  write({ op: 'set', host: 'scene-c', by: 'OP', capacity: { 'eligible.ta-launch': 0 } });
  write({ op: 'set', host: 'scene-d', by: 'OP', capacity: { 'eligible.ta-launch': 0 } });
  const pass = liveConsumeProposals(new Date(time.getTime() + 60000), { ledgerPath: path });
  const second = liveConsumeProposals(new Date(time.getTime() + 120000), { ledgerPath: path });
  const third = liveConsumeProposals(new Date(time.getTime() + 180000), { ledgerPath: path });
  const a = row('scene-a'); const b = row('scene-b');
  const answers = [...(pass?.answered ?? []), ...(second?.answered ?? [])];
  const checks = {
    disclosure: /appl/i.test(door.why) && /check/i.test(door.why) && /tick|pulse/i.test(door.why) && /without|no judgment|no review/i.test(door.why),
    tags: !!a?.tags.includes('os:linux') && !!a.tags.includes('arch:arm64'),
    lastRole: !!a?.tags.includes('role:release-host') && answers.some(x => x.verdict === 'refused' && x.why.includes('role:release-host')),
    running: lease.status === 'granted' && b?.state === 'active' && answers.some(x => x.verdict === 'refused' && x.why.includes('scene-b')),
    purpose: answers.some(x => x.proposal.host === 'scene-c' && x.verdict === 'applied') && answers.some(x => x.proposal.host === 'scene-d' && x.verdict === 'refused' && x.why.includes('ta-launch')),
    repeat: third?.answered.length === 0,
  };
  ctx.recorder.event('host-proposal-checks', checks);
  return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'host proposal checks', diff: JSON.stringify({ checks, door: door.why, answers, a, b, lease }) };
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'HOST-PROPOSAL-APPLIED-UNREVIEWED', title: 'Host proposals disclose automatic application and protect work and roles', run }];
