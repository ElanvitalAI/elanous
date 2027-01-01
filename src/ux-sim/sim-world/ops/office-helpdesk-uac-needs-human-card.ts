// OFFICE-HELPDESK-UAC-NEEDS-HUMAN-CARD — UAC/secure-desktop interruption produces one needs-human card and resumes once with same run ID
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createOfficeWindowsStepRunner,
  type OfficeHumanCard,
  type OfficeStep,
  type WindowsStepResult,
} from '../../../rtcu/office-windows-step-runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function createFakeDevice(universeRoot: string, seed: number, runId: string) {
  const dir = join(universeRoot, `uac-card-s${seed}-${runId}`);
  mkdirSync(dir, { recursive: true });
  const cardsPath = join(dir, 'cards.json');
  let now = 1_000;
  let ready = true;
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];
  const cards = new Map<string, OfficeHumanCard>();
  const events: string[] = [];
  const resumed: OfficeStep[] = [];
  const aborted: OfficeStep[] = [];

  const runner = createOfficeWindowsStepRunner(runId, {
    execute: async step =>
      step.pc === 'pc-unblocked'
        ? { status: 'done' }
        : { status: 'needs-human', reason: step.pc === 'pc-elevated' ? 'elevation-required' : 'secure-desktop' },
    ready: async () => ready,
    resume: async step => {
      resumed.push(step);
      return { status: 'done' } as WindowsStepResult;
    },
    abort: step => {
      aborted.push(step);
    },
    upsertCard: value => {
      cards.set(value.id, value);
      writeFileSync(cardsPath, JSON.stringify([...cards.values()], null, 2));
    },
    transition: (step, status) => {
      events.push(`${step.pc}:${status}`);
    },
    now: () => now,
    schedule(callback, ms) {
      const timer = { callback, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });

  const step = (pc = 'pc-elevated'): OfficeStep => ({
    pc,
    step: 'install-driver',
    ref: { run: runId, node: 'windows', graph: 'office' },
  });
  const reply = (pc = 'pc-elevated') => ({ runId, pc, step: 'install-driver', handoffId: [...cards.values()][0]?.targets.find(t => t.pc === pc)?.handoffId ?? '' });
  const readPersistedCards = (): OfficeHumanCard[] => JSON.parse(readFileSync(cardsPath, 'utf8'));

  return {
    runner,
    cards,
    events,
    resumed,
    aborted,
    step,
    reply,
    readPersistedCards,
    setReady: (value: boolean) => {
      ready = value;
    },
    expire: () => {
      now = Math.max(...timers.map(t => t.ms));
      for (const t of timers) if (!t.cancelled) t.callback();
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-HELPDESK-UAC-NEEDS-HUMAN-CARD',
    title: 'UAC/secure-desktop interruption produces one needs-human card and resumes once with same run ID',
    async run(ctx) {
      const t0 = Date.now();
      try {
        type Observation = { paused: string[]; cards: OfficeHumanCard[]; resumed: OfficeStep[]; aborted: OfficeStep[]; events: string[]; runId: string };
        const observe = async (kind: 'elevation' | 'secure' | 'human' | 'timeout' | 'group'): Promise<Observation> => {
          const runId = `table-${kind}-s${ctx.seed}`;
          const f = createFakeDevice(ctx.universeRoot, ctx.seed, runId);
          const pc = kind === 'secure' ? 'pc-secure' : 'pc-elevated';
          await f.runner.run(f.step(pc));
          if (kind === 'group') await f.runner.run(f.step('pc-secure'));
          if (kind === 'human') await f.runner.humanActed(f.reply(pc));
          if (kind === 'timeout') {
            f.expire();
            await f.runner.run(f.step('pc-unblocked'));
          }
          return { paused: f.events.filter(e => e.includes(':paused:')), cards: [...f.cards.values()], resumed: f.resumed, aborted: f.aborted, events: f.events, runId };
        };
        const cases: { part: string; event: 'elevation' | 'secure' | 'human' | 'timeout' | 'group'; expect: (o: Observation) => [unknown, unknown] }[] = [
          { part: 'C1.1 elevation pauses with one card', event: 'elevation', expect: o => [['pc-elevated:paused:elevation-required', 1], [o.paused[0], o.cards.length]] },
          { part: 'C1.2 secure desktop pauses with one card', event: 'secure', expect: o => [['pc-secure:paused:secure-desktop', 1], [o.paused[0], o.cards.length]] },
          ...(['elevation', 'secure'] as const).flatMap(event => [
            { part: 'C1.3 card identifies PC', event, expect: (o: Observation): [unknown, unknown] => [[event === 'secure' ? 'pc-secure' : 'pc-elevated'], o.cards[0]?.targets.map(t => t.pc)] },
            { part: 'C1.4 card gives reason', event, expect: (o: Observation): [unknown, unknown] => [[event === 'secure' ? 'secure-desktop' : 'elevation-required'], o.cards[0]?.targets.map(t => t.reason)] },
            { part: 'C1.5 card gives one action', event, expect: (o: Observation): [unknown, unknown] => ['Review and respond to the Windows prompt on each listed PC.', o.cards[0]?.blocked.humanAction] },
          ]),
          { part: 'C1.6 same run resumes', event: 'human', expect: o => [[o.runId], o.resumed.map(s => s.ref.run)] },
          { part: 'E1.1 step aborted at TTL', event: 'timeout', expect: o => [['pc-elevated'], o.aborted.map(s => s.pc)] },
          { part: 'E1.2 other PCs continue', event: 'timeout', expect: o => [true, o.events.includes('pc-unblocked:done')] },
          { part: 'E2.1 one grouped card', event: 'group', expect: o => [[1, ['pc-elevated', 'pc-secure']], [o.cards.length, o.cards[0]?.targets.map(t => t.pc).sort()]] },
          { part: 'U1.1 synthetic event pauses with one card', event: 'elevation', expect: o => [['pc-elevated:paused:elevation-required', 1], [o.paused[0], o.cards.length]] },
          { part: 'U1.2 synthetic card identifies PC', event: 'elevation', expect: o => [['pc-elevated'], o.cards[0]?.targets.map(t => t.pc)] },
          { part: 'U1.3 synthetic card gives reason', event: 'elevation', expect: o => [['elevation-required'], o.cards[0]?.targets.map(t => t.reason)] },
          { part: 'U1.4 synthetic card gives one action', event: 'elevation', expect: o => ['Review and respond to the Windows prompt on each listed PC.', o.cards[0]?.blocked.humanAction] },
          { part: 'U1.5 synthetic event resumes same run', event: 'human', expect: o => [[o.runId], o.resumed.map(s => s.ref.run)] },
        ];
        const failures: string[] = [];
        for (const row of cases) {
          try {
            const [expected, observed] = row.expect(await observe(row.event));
            if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${row.part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
          } catch (error) {
            failures.push(`${row.part}: expected successful observation, observed ${String(error)}`);
          }
        }
        if (failures.length) throw new Error(failures.join('\u2028'));
        // 1. C1: UAC interruption creates exactly one card; human consent resumes once with original run ID.
        const runId = `run-uac-s${ctx.seed}`;
        const f1 = createFakeDevice(ctx.universeRoot, ctx.seed, runId);
        const s1 = f1.step('pc-elevated');
        await f1.runner.run(s1);
        assert.equal(f1.cards.size, 1);
        const persisted = f1.readPersistedCards();
        assert.equal(persisted.length, 1);
        const card = persisted[0];
        assert.equal(card.runId, runId);
        assert.equal(card.status, 'needs-human');
        assert.deepEqual(card.targets.map(t => [t.pc, t.reason]), [['pc-elevated', 'elevation-required']]);
        assert.equal(card.blocked.humanAction, 'Review and respond to the Windows prompt on each listed PC.');
        assert.ok(card.blocked.what.includes('elevation or the secure desktop'));
        assert.equal(f1.resumed.length, 0);

        f1.setReady(false);
        assert.equal(await f1.runner.humanActed(f1.reply('pc-elevated')), false);
        f1.setReady(true);
        assert.equal(await f1.runner.humanActed({ ...f1.reply('pc-elevated'), runId: 'stale-run' }), false);

        const replies = await Promise.all([
          f1.runner.humanActed(f1.reply('pc-elevated')),
          f1.runner.humanActed(f1.reply('pc-elevated')),
        ]);
        assert.deepEqual(replies, [true, false]);
        await f1.runner.run(s1);
        assert.deepEqual(f1.resumed, [s1]);
        assert.equal(f1.resumed[0].ref.run, runId);
        assert.equal(f1.cards.size, 1);
        assert.equal([...f1.cards.values()][0].status, 'resolved');

        // 2. E1: TTL expiration aborts only the blocked step; other PCs continue.
        const f2 = createFakeDevice(ctx.universeRoot, ctx.seed, `run-ttl-s${ctx.seed}`);
        await f2.runner.run(f2.step('pc-elevated'));
        await assert.rejects(f2.runner.run({ ...f2.step('pc-elevated'), step: 'next-step' }), /awaits human/);
        f2.expire();
        assert.deepEqual(f2.aborted, [f2.step('pc-elevated')]);
        assert.equal(await f2.runner.humanActed(f2.reply('pc-elevated')), false);
        await f2.runner.run(f2.step('pc-unblocked'));
        assert.ok(f2.events.includes('pc-unblocked:done'));
        assert.ok(f2.events.includes('pc-elevated:aborted:human-timeout'));
        assert.equal(f2.resumed.length, 0);

        // 3. E2: Multiple PCs needing UAC/secure-desktop share one grouped card.
        const groupedRunId = `run-grouped-s${ctx.seed}`;
        const f3 = createFakeDevice(ctx.universeRoot, ctx.seed, groupedRunId);
        await Promise.all([f3.runner.run(f3.step('pc-elevated')), f3.runner.run(f3.step('pc-secure'))]);
        assert.equal(f3.cards.size, 1);
        const groupedCard = [...f3.cards.values()][0];
        assert.equal(groupedCard.targets.length, 2);
        assert.deepEqual(groupedCard.targets.map(t => t.reason).sort(), ['elevation-required', 'secure-desktop']);
        assert.equal(await f3.runner.humanActed(f3.reply('pc-elevated')), true);
        assert.equal([...f3.cards.values()][0].targets.length, 1);
        assert.equal(await f3.runner.humanActed(f3.reply('pc-secure')), true);
        assert.equal(f3.resumed.length, 2);
        assert.ok(f3.resumed.every(s => s.ref.run === groupedRunId));
        assert.equal(f3.cards.size, 1);
        assert.equal([...f3.cards.values()][0].status, 'resolved');

        ctx.recorder.event('office.uac.needs-human-card', { runId, groupedRunId, seed: ctx.seed });
        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 3,
          costUsd: 0,
          timeMs: Date.now() - t0,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
