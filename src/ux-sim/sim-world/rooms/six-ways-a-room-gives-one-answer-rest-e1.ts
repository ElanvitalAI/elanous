// SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER-REST-E1 — When the last step fails or the person stops, the answers of the bots stand as before.
import assert from 'node:assert/strict';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { onTheRoomsPage } from './support/room-page.js';
import { startRoomBrain, type BrainAsk } from './support/room-brain.js';

const SEA = 'You are Sea. You write calm words.';
const HILL = 'You are Hill. You count and list.';
const LAKE = 'You are Lake. You check the end.';

async function play(root: string): Promise<Record<string, unknown>> {
  const isSea = (ask: BrainAsk): boolean => ask.system.includes(SEA);
  const isHill = (ask: BrainAsk): boolean => ask.system.includes(HILL);
  const brain = startRoomBrain((ask) => {
    if (!ask.tools.length) return { say: '[]' };
    if (ask.line.includes('Check the spring plan')) {
      if (isSea(ask)) return { say: 'Sea checked the budget.' };
      if (isHill(ask)) return { say: 'Hill listed seven booths.' };
      return { refuse: true };
    }
    if (ask.line.includes('Stop at the end')) {
      if (isSea(ask)) return { say: 'Sea saved the morning notes.' };
      if (isHill(ask)) return { say: 'Hill counted twelve chairs.' };
      return { say: 'Lake is starting', then: 'hang' };
    }
    if (ask.line.includes('All good')) {
      if (isSea(ask)) return { say: 'Sea is ready.' };
      if (isHill(ask)) return { say: 'Hill is ready.' };
      return { say: 'Lake summed it up.' };
    }
    return { say: 'Ready.' };
  });

  try {
    return await onTheRoomsPage(
      root,
      brain.baseUrl,
      [
        ['sea', 'Sea', SEA],
        ['hill', 'Hill', HILL],
        ['lake', 'Lake', LAKE],
      ],
      async ({ document, all, text, until, press, button, write, say, onAnotherDevice }) => {
        // Create room and invite all three bots.
        await press(await until(() => button('Create a room'), 'an empty Rooms page offers the first room'));
        await write(await until(() => document.querySelector<HTMLInputElement>('[aria-label="Room name"]'), 'the name of the room'), 'Spring plan');
        await press(button('Create room')!);
        for (const name of ['Sea', 'Hill', 'Lake']) {
          const row = await until(
            () => all('[data-el=room-invite-row]').find((r) => r.textContent!.includes(name)),
            `${name} in invite list`,
          );
          await press(button('Invite', row)!);
          await until(() => row.textContent!.includes('In this room'), `${name} invited`);
        }
        await press(button('Close')!);

        // C1 (fail): Sea and Hill answer; Lake (last step) fails. Sea and Hill's answers stand as before.
        await say('@Sea @Hill @Lake Check the spring plan');
        const failCard = await until(
          () => all('[data-el=room-work]').find((c) => !c.dataset.active),
          'first multi-bot work settles after last step fails',
        );
        assert.equal(failCard.querySelectorAll('[data-el=room-work-part][data-state=done]').length, 2, 'Sea and Hill stay done when Lake fails');
        assert.equal(failCard.querySelectorAll('[data-el=room-work-part][data-state=failed]').length, 1, 'Lake is shown as failed');
        assert.ok(
          all('[data-testid=room-message][data-from="bot:hill"]').some((m) => m.textContent!.includes('Hill listed seven booths.')),
          'Hill answer stands open in the talk when Lake fails',
        );
        await press(failCard.querySelector<HTMLElement>('[data-el=room-work-fold]')!);
        assert.ok(failCard.textContent!.includes('Sea checked the budget.'), 'Sea answer stays folded and intact in the card');

        // C1 (stop): Sea and Hill answer; Lake (last step) hangs and the person stops. Sea and Hill's answers stand as before.
        await say('@Sea @Hill @Lake Stop at the end');
        await until(
          () => document.querySelector('[data-el=room-live]')?.textContent?.includes('Lake is starting'),
          'Lake starts after Sea and Hill answered',
        );
        await press(document.querySelector<HTMLElement>('[data-active] [data-el=room-stop]')!);
        await until(
          () => all('[data-el=room-work]').length === 2 && !document.querySelector('[data-active], [data-el=room-live]'),
          'Stop settles the second multi-bot work',
        );
        const stopCard = all('[data-el=room-work]').at(-1)!;
        assert.equal(stopCard.querySelectorAll('[data-el=room-work-part][data-state=done]').length, 2, 'Sea and Hill stay done when person stops');
        assert.equal(stopCard.querySelectorAll('[data-el=room-work-part][data-state=stopped]').length, 1, 'Lake is shown as stopped');
        await press(stopCard.querySelector<HTMLElement>('[data-el=room-work-fold]')!);
        assert.ok(stopCard.textContent!.includes('Sea saved the morning notes.'), 'Sea answer stays intact after stop');
        assert.ok(text().includes('Hill counted twelve chairs.'), 'Hill answer stays intact after stop');

        // Reopen on another device: all previously produced bot answers remain persisted and unchanged.
        await onAnotherDevice();
        await until(() => all('[data-el=room-work]').length === 2, 'both cards load after reopen');
        const reloaded = all('[data-el=room-work]');
        assert.equal(reloaded[0]!.querySelectorAll('[data-el=room-work-part][data-state=done]').length, 2, 'fail card keeps done parts after reopen');
        assert.equal(reloaded[1]!.querySelectorAll('[data-el=room-work-part][data-state=done]').length, 2, 'stop card keeps done parts after reopen');
        await press(reloaded[0]!.querySelector<HTMLElement>('[data-el=room-work-fold]')!);
        await press(reloaded[1]!.querySelector<HTMLElement>('[data-el=room-work-fold]')!);
        assert.ok(text().includes('Sea checked the budget.') && text().includes('Hill listed seven booths.'), 'all fail-case bot answers persist');
        assert.ok(text().includes('Sea saved the morning notes.') && text().includes('Hill counted twelve chairs.'), 'all stop-case bot answers persist');

        // E1 (pinned): normal full run still gives one open answer at the end.
        await say('@Sea @Hill @Lake All good');
        await until(() => all('[data-el=room-work]').length === 3 && !document.querySelector('[data-active]'), 'normal run settles');
        assert.ok(
          all('[data-testid=room-message][data-from="bot:lake"]').some((m) => m.textContent!.includes('Lake summed it up.')),
          'final bot answer stands open when all succeed',
        );

        return { asks: brain.asks.length };
      },
    );
  } finally {
    brain.stop();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIX-WAYS-A-ROOM-GIVES-ONE-ANSWER-REST-E1',
    title: 'When the last step fails or the person stops, the answers of the bots stand as before',
    async run(ctx) {
      try {
        ctx.recorder.event('rooms.one-answer-rest-e1', await play(ctx.universeRoot));
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error).replace(/\s+/gu, ' ').slice(0, 1_500), String(error));
      }
    },
  },
];
