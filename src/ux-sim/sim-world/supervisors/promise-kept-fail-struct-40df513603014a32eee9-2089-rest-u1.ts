import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINE = 'REVIEW fleet unavailable for device-BROWSER';
const TOPICS = ['BROWSER-A', 'BROWSER-B'];
const T0 = Date.parse('2026-12-23T04:00:00Z');

function writeLiveDeviceTick(root: string, atMs: number) {
  mkdirSync(butlerHome(root), { recursive: true });
  const since = new Date(atMs - 30 * 60_000).toISOString();
  writeFileSync(join(butlerHome(root), 'last-tick.json'), JSON.stringify({
    at: new Date(atMs).toISOString(),
    level: 'live',
    queue: TOPICS.map(cell => ({ cell, since, lane: 'butler' })),
    deviceTopics: TOPICS,
    fleetGoals: [],
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FAIL-STRUCT-40DF513603014A32EEE9-2089-REST-U1',
  title: 'Live device topics recover with empty fleet goals',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'empty-goals-recovery');
    writeLiveDeviceTick(root, T0);

    // Enter through the live review-loop door. Only the outside room is fake;
    // the tick reader, act body, recoverFleet and failure inbox are real.
    const act = reviewFleet(root, T0, null, 0, () => ({ review: [], judge: [] }));
    if (!act) return simWorldFailure('no-act', 'The live device-topic tick did not reach act');
    const launched = await act.act();
    const opened = failures(root).filter(f => f.line === LINE && f.closed === undefined);
    const tick = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as {
      fleetGoals?: unknown[];
      deviceTopics?: string[];
    };

    // C1: empty fleetGoals must not make act skip the live device topics or
    // recoverFleet; the first device-BROWSER incident is count=1.
    if (tick.fleetGoals?.length !== 0) return simWorldFailure('fleet-goals-not-empty', 'Expected literal empty fleetGoals');
    if (JSON.stringify(tick.deviceTopics) !== JSON.stringify(TOPICS)) return simWorldFailure('device-topics-not-read', 'Expected the literal live device topics');
    if (launched !== 0) return simWorldFailure(`launched=${String(launched)}`, 'No fleet goals should launch a judge job');
    if (opened.length !== 1 || opened[0]!.count !== 1 || opened[0]!.ref !== 'device-BROWSER') {
      return simWorldFailure(JSON.stringify(opened), 'Expected one device-BROWSER incident with literal count=1');
    }
    if (!opened[0]!.evidence?.includes('BROWSER-A, BROWSER-B')) {
      return simWorldFailure(String(opened[0]!.evidence), 'The incident did not retain the live device-topic evidence');
    }

    // The already-delivered recovery behavior remains idempotent on the next
    // live tick: the same open topic family does not become a second incident.
    writeLiveDeviceTick(root, T0 + 60_000);
    const next = reviewFleet(root, T0 + 60_000, null, 0, () => ({ review: [], judge: [] }));
    if (!next) return simWorldFailure('no-next-act', 'The next live device-topic tick did not reach act');
    await next.act();
    const stillOpen = failures(root).filter(f => f.line === LINE && f.closed === undefined);
    if (stillOpen.length !== 1 || stillOpen[0]!.count !== 1) {
      return simWorldFailure(JSON.stringify(stillOpen), 'The open device incident was recounted');
    }

    ctx.recorder.event('promise-kept-empty-fleet-goals-device-recovery', {
      fleetGoals: [],
      deviceTopics: TOPICS,
      firstIncidentCount: 1,
      repeatedOpenIncidentCount: 1,
    });
    return { ok: true };
  },
}];
