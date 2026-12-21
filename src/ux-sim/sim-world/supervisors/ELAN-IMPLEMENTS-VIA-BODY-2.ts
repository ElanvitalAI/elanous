import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLiveOrganCli } from '../../../loop-agent/v5/elan-organ-run.js';
import { implementHome, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-IMPLEMENTS-VIA-BODY-2',
  title: 'Land repair supervises a lease through a verified commit',
  async run(ctx) {
    const pr = 48301, cell = 'LAND-REPAIR-' + pr;
    const before = 'a'.repeat(40), after = 'b'.repeat(40);
    let head = before, starts = 0, observed = 0, measured = false;
    const at = new Date(Date.now() - 90 * 60_000).toISOString();
    const door: BodyDoorPort = {
      async start(t) { starts++; return { run: 'tab-' + t.pr, holder: 'hand' }; },
      async observe() { observed++; return { state: 'ended' }; },
      async stop() {},
    };
    const world: ElanImplementWorld = {
      now: () => new Date(), weights: () => null,
      board: () => ({ version: 'test', cells: [{ id: cell, status: 'yellow', updatedAt: at }] }),
      openPrs: () => new Map([[pr, { number: pr, head, branch: 'repair' }]]),
      commitsSince: (n, from, to) => measured && n === pr && from === before && to === after ? 1 : null,
      doors: { 'main-thread': door, subagent: door, 'harness-child': door },
    };
    const tick = () => runLiveOrganCli('land-repair', undefined, 1, true,
      { onReport: r => ctx.recorder.event('repair.tick', r) }, {
        stateRoot: ctx.universeRoot, implementWorld: world,
        repairSource: {
          rows: () => [{ pr, at, head: before, cls: 'review', why: 'failed', nextOwner: null }],
          laneTouched: () => new Set(), tried: () => new Set(), needsNewHead: () => true,
          greenReceipt: () => null, idleRepair: () => cell,
          pr: async () => ({ state: 'OPEN', isDraft: false, headRefOid: head }),
        },
      });
    if (await tick() || starts !== 1) return simWorldFailure('Expected one live lease');
    const ledger = () => readFileSync(join(implementHome(ctx.universeRoot, 'DSP'), 'ledger.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    head = after;
    if (await tick() || ledger().length !== 1) return simWorldFailure('Unmeasured commit caused a transition');
    measured = true;
    if (await tick()) return simWorldFailure('Harvest tick failed');
    const [lease, harvest, extra] = ledger();
    if (extra || starts !== 1 || observed !== 2 || lease.do !== 'lease' || lease.cell !== cell ||
        lease.run !== 'tab-' + pr || harvest?.do !== 'harvest' || harvest.run !== lease.run ||
        harvest.head !== after || harvest.commits !== 1) return simWorldFailure(JSON.stringify(ledger()));
    return { ok: true };
  },
}];
