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
  const reply = (pc = 'pc-elevated') => ({ runId, pc, step: 'install-driver' });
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
        return simWorldFailure('Office Windows needs-human card failed', String(error));
      }
    },
  },
];
