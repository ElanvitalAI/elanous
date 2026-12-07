import type { BodyFact, HeteroCli } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';
import { env, poolWorld } from './fleet-pool.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POOL-HETERO-CLI',
  title: 'CLI placement by host room, account cap and work fit',
  async run(ctx) {
    const payers = { codex: 'openai-codex', claude: 'claude', agy: 'agy', grok: 'grok' } as const;
    const clis = Object.keys(payers) as HeteroCli[];
    const bodies: BodyFact[] = ['host-a', 'host-b', 'host-c'].flatMap((host, i) => clis.map((cli) => ({
      id: `${host}/${cli}`, host, kind: 'hetero-cli', cli, payer: payers[cli], universe: 'prod', online: true,
      ramTotalMb: 12000, ramFreeMb: i === 0 ? 1800 : 3000, cpus: i === 2 ? 1 : 2,
      cliProbe: i === 0 && cli === 'agy' ? { at: 0, reason: 'gatekeeper: first launch held' } : { at: 0 },
    })));
    // A paced Claude pool can serve two tasks. The other AGY hosts are at their payer's cap.
    const w = poolWorld({ bodies, random: ctx.random, gates: {
      claude: { concurrency: 16, factor: 0.125 }, agy: { concurrency: 8, factor: 0 },
    } });
    const input = { payer: null, workKind: 'code' } as const;
    w.pool.launch(env(1, input));
    w.pool.launch(env(2, { ...input, payer: 'claude', workKind: 'doc' }));
    w.pool.launch(env(3, { ...input, payer: 'claude', workKind: 'doc' }));
    const waiting = w.pool.launch(env(4, { ...input, payer: 'claude', workKind: 'doc' }));
    w.pool.launch(env(5, { ...input, workKind: 'research' }));
    w.pool.launch(env(6, input));
    const initial = w.pending.map(({ env: task, body }) => [task.taskId, body.cli, body.host]);
    const expected = [
      ['t01', 'codex', 'host-a'], ['t02', 'claude', 'host-b'], ['t03', 'claude', 'host-a'],
      ['t05', 'grok', 'host-b'], ['t06', 'codex', 'host-c'],
    ];
    const held = w.events.some((e) => e.kind === 'skip' && e.bodyId === 'host-a/agy' && e.reason.includes('gatekeeper'));
    for (const event of w.events) ctx.recorder.event(`fleet-pool.${event.kind}`, { ...event });
    if (JSON.stringify(initial) !== JSON.stringify(expected))
      return { ok: false, reason: 'Placement or host room changed', diff: JSON.stringify({ initial, expected }) };
    if (!held || !waiting.accepted || waiting.placement.kind !== 'wait' || !waiting.placement.reason.includes('account claude paced (2/2'))
      return { ok: false, diff: JSON.stringify({ held, waiting }), reason: 'Missing Gatekeeper skip or Claude account wait' };
    await w.finish((p) => p.env.taskId === 't02');
    if (!w.pending.some((p) => p.env.taskId === 't04' && p.body.cli === 'claude'))
      return { ok: false, diff: JSON.stringify(w.where()), reason: 'Claude wait did not resume when its payer freed a slot' };
    await w.drain();
    const s = w.pool.snapshot();
    return s.delivered === 6 && s.failed === 0 && s.leases.length === 0
      ? { ok: true } : { ok: false, diff: JSON.stringify(s), reason: 'Every task must deliver once and release its lease' };
  },
}];
