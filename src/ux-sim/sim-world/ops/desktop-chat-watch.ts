import { deepStrictEqual, match } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { createWatchPromise } from '../../../kit/watch-promise/index.js';
import { decisionTier } from '../../../work-canvas/hitl.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-WATCH',
  title: 'Watch promises report a change or handoff once',
  async run(ctx) {
    const stateDir = ctx.universeRoot;
    const start = new Date('2026-12-07T03:00:00Z');
    const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    const ledger = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const watch = createWatchPromise({ stateDir, now: () => start, ledger });
    const common = { every: 1, until: at(60), condition: { kind: 'changed' } as const };
    const delivery = watch.record({ ...common, owner: 'delivery', target: { url: 'https://delivery.invalid/' } });
    watch.record({ ...common, owner: 'handoff', target: { url: 'https://login.invalid/' } });
    watch.record({ ...common, owner: 'expiry', target: { url: 'https://expiry.invalid/' }, until: at(4) });
    let deliveryReads = 0;
    let loginReads = 0;
    let expiredReads = 0;
    const perTick: number[][] = [];
    for (let tick = 1; tick <= 6; tick++) {
      const result = await watch.patrolOnce(at(tick * 5), target => {
        if ('url' in target && target.url === 'https://delivery.invalid/') {
          return ++deliveryReads < 3 ? 'Packed' : 'Departed';
        }
        if ('url' in target && target.url === 'https://login.invalid/') {
          loginReads++;
          throw new Error('Login expired');
        }
        expiredReads++;
        return 'Unexpected observation';
      });
      perTick.push([result.fired, result.handoff, result.expired, result.cardErrors]);
      const { observations, ...counts } = result;
      ctx.recorder.event('watch.tick', { tick, ...counts, observations: observations.length });
    }
    const cards = ledger.list({ status: 'all' }).map(card => `${card.title} (${decisionTier(card)})`).sort();
    const status = (owner: string) => JSON.parse(readFileSync(join(stateDir, 'watch-promises', `${owner}.jsonl`), 'utf8').split('\n')[0]!).status;
    deepStrictEqual({
      perTick, cards, every: delivery.every, reads: [deliveryReads, loginReads, expiredReads],
      statuses: ['delivery', 'handoff', 'expiry'].map(status),
    }, {
      perTick: [[0, 1, 1, 0], [0, 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]],
      cards: ['Your watch condition was met (delegated)', 'Your watch needs your help (delegated)'],
      every: 5, reads: [3, 1, 0], statuses: ['fired', 'handoff', 'expired'],
    });
    const repo = join(import.meta.dir, '../../../..');
    const clock = join(stateDir, 'watch-clock.ts');
    writeFileSync(clock, `
      const now = Number(process.env.SIM_WATCH_AT);
      Date = new Proxy(Date, {
        construct: (target, args) => Reflect.construct(target, args.length ? args : [now]),
        get: (target, name, receiver) => name === 'now' ? () => now : Reflect.get(target, name, receiver),
      });
      if (import.meta.main) await import(${JSON.stringify(join(repo, 'bin/elanous.mjs'))});
    `);
    const probeFile = join(stateDir, 'watch-probe.txt');
    const add = await simCli(['watch', 'add', JSON.stringify(['/bin/cat', probeFile]),
      '--when', 'contains:Delivered', '--every', '1', '--until', at(60).toISOString()], {
      mode: 'spawn', entrypoint: clock, allowPaths: [['watch', 'add']], stateRoot: stateDir,
      env: { SIM_WATCH_AT: String(at(30).getTime()) },
    });
    deepStrictEqual(add.exitCode, 0, add.stderr);
    const saved = JSON.parse(add.stdout.trim());
    deepStrictEqual(saved.every, 5);

    const probeValues = ['Packed', 'Dispatched', 'Out for delivery', 'Delivered'];
    const tickTimes = probeValues.map((_, index) => at(35 + index * 5).getTime());
    const tickObservations = probeValues.map((value, index) => {
      writeFileSync(probeFile, value);
      const tick = spawnElanousSync(['--preload', clock, join(repo, 'src/kit/watch-promise/index.ts'), 'tick'], {
        executable: process.execPath, cwd: repo, stateDir,
        env: { ...process.env, SIM_WATCH_AT: String(tickTimes[index]) },
        encoding: 'utf8', timeout: 60_000,
      });
      deepStrictEqual(tick.status, 0, `tick ${index + 1}: ${tick.error?.message ?? String(tick.stderr)}`);
      const { observations, ...counts } = JSON.parse(String(tick.stdout));
      deepStrictEqual(counts, { probed: 1, fired: index === 3 ? 1 : 0, handoff: 0, expired: 0, cardErrors: 0 });
      return observations;
    });
    const ownerPath = join(stateDir, 'watch-promises', `uid-${userInfo().uid}.jsonl`);
    const observations = readFileSync(ownerPath, 'utf8').trim().split('\n')
      .map(line => JSON.parse(line) as { type?: string; id: string; at: number; matched: boolean; digest: string })
      .filter(row => row.type === 'observation');
    deepStrictEqual(observations.map(row => row.at), tickTimes);
    deepStrictEqual(observations.map(row => row.matched), [false, false, false, true]);
    deepStrictEqual(observations.map(row => row.id), tickTimes.map(() => saved.id));
    deepStrictEqual(tickObservations, observations.map(row => [row.id]));
    for (const row of observations) match(row.digest, /^[0-9a-f]{12}$/);
    deepStrictEqual(new Set(observations.map(row => row.digest)).size, 4);
    const cliCards = ledger.list({ status: 'all' }).filter(card => card.refs?.includes(`watch-promise:${saved.id}`));
    deepStrictEqual(cliCards.map(card => [card.title, decisionTier(card)]),
      [['Your watch condition was met', 'delegated']]);
    ctx.recorder.event('watch.cli', { saved: true, fired: 1, observations: observations.length, cards: cliCards.length });
    ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5 });
    return { ok: true };
  },
}];
