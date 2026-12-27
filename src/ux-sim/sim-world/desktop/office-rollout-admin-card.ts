import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatChatCard } from '../../../domains/chat-card';
import { createOfficeRolloutEntry, rolloutLines, type OfficeRolloutPlan } from '../../../domains/office-rollout-card';
import { readScopedRolloutPlan } from '../../../domains/office-rollout-file';
import { attachTelegramOfficeRollout } from '../../../telegram-office-rollout';
import type { TelegramBot } from '../../../telegram';
import type { SimWorldScenario } from '../types';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement: h } = requirePwa('react');
const { create, act } = requirePwa('react-test-renderer');
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const actionsModule = '../../../../apps/pwa/src/components/chat/OfficeRolloutCard.tsx';
const { ChatMessageView } = await import(viewModule);
const { OfficeRolloutActions } = await import(actionsModule);

type Mode = 'happy' | 'empty' | 'unreachable' | 'double' | 'abort';
export async function runRolloutScene(mode: Mode) {
  const root = await mkdtemp(join(tmpdir(), 'rollout-scene-'));
  let renderer: ReturnType<typeof create>;
  const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    const plan: OfficeRolloutPlan = {
      id: '00000000-0000-4000-8000-000000000001',
      targets: mode === 'empty' ? [] : [
        { handle: 'fixture-target-a', reachable: true },
        { handle: 'fixture-target-b', reachable: mode !== 'unreachable' },
      ], expectedMinutes: 12, humanSteps: ['login', 'code', 'secure-desktop'],
    };
    await writeFile(join(root, 'rollout.json'), JSON.stringify(plan));
    // A second principal has a deliberately different plan. The resolver binds
    // the entry to the authenticated scope, never to the other principal's file.
    const otherScope = join(root, 'other-scope');
    await mkdir(otherScope);
    const otherPlan: OfficeRolloutPlan = {
      id: '00000000-0000-4000-8000-000000000002',
      targets: [{ handle: 'fixture-other-scope', reachable: false }],
      expectedMinutes: 34, humanSteps: [],
    };
    await writeFile(join(otherScope, 'rollout.json'), JSON.stringify(otherPlan));
    const starts: string[] = [];
    const entry = createOfficeRolloutEntry({ readPlan: () => readScopedRolloutPlan(root),
      startOnce: async (p, key) => { assert.equal(p.id, key); starts.push(key); return { runId: 'fixture-run' }; } });
    const card = await entry.preview();
    assert.equal(card.data.targetCount, plan.targets.length, 'authenticated scope target count');
    assert.equal(card.data.unreachable, plan.targets.filter(t => !t.reachable).length, 'authenticated scope unreachable count');
    assert.equal(card.data.plan, plan.id, 'authenticated scope plan id');
    assert.equal(card.data.expectedMinutes, plan.expectedMinutes, 'authenticated scope expected minutes');
    const lines = rolloutLines(card.data).join('\n');
    for (const target of [...plan.targets, ...otherPlan.targets]) {
      assert.equal(lines.includes(target.handle), false, 'rolloutLines must not render scope target handles');
    }
    assert.equal(starts.length, 0);
    assert.equal(JSON.stringify(card).includes('fixture-target'), false);
    let callback: Parameters<TelegramBot['onCallbackQuery']>[0] = async () => {};
    let telegramText = ''; let buttons: Array<Array<{ text: string; data: string }>> = [];
    const answers: string[] = [];
    const telegram = attachTelegramOfficeRollout({
      isOwnerAllowed: id => id === 1,
      onCallbackQuery: handler => { callback = handler; return () => {}; },
      sendInlineKeyboard: async (_chat, text, rows) => { telegramText = text; buttons = rows; return { messageId: 3 }; },
      answerCallbackQuery: async (_id, options) => { answers.push(options?.text ?? ''); },
    } as Parameters<typeof attachTelegramOfficeRollout>[0], { chatId: 2, userId: 1 }, entry);
    await telegram.present(card);
    await act(async () => { renderer = create(h(OfficeRolloutActions.Provider, { value: entry },
      h(ChatMessageView, { message: { id: 'fixture-message', role: 'assistant', text: formatChatCard(card), timestamp: 0 } }))); });
    const cards = renderer.root.findAllByProps({ 'data-elanous-chat-card': 'office-rollout' });
    assert.equal(cards.length, 1);
    const desktopText = JSON.stringify(renderer.toJSON());
    for (const text of ['Targets', 'Expected minutes', '12', 'Human steps', 'Install', 'Doctor', 'Sign in', 'Apply benefit code', 'First screen', 'Receipt', 'needs human']) {
      assert.ok(desktopText.includes(text), text); assert.ok(telegramText.includes(text), text);
    }
    const actions = cards[0].findAllByType('button');
    if (mode === 'empty') {
      assert.ok(desktopText.includes('Nothing to do')); assert.ok(telegramText.includes('Nothing to do'));
      assert.equal(actions.length, 0); assert.equal(buttons[0]!.length, 0);
      assert.equal((await entry.decide(plan.id, 'start')).state, 'empty');
    } else {
      const index = mode === 'abort' ? 1 : 0;
      const q = { id: 'fixture-callback', data: buttons[0]![index]!.data, userId: 1, chatId: 2, messageId: 3 };
      // Both a wrong principal and a forwarded card must fail closed.
      await callback({ ...q, userId: 4 }); await callback({ ...q, messageId: 4 });
      assert.equal(starts.length, 0);
      if (mode === 'unreachable') {
        assert.equal(card.data.unreachable, 1);
        assert.ok(desktopText.includes('Continue with unreachable targets')); assert.ok(desktopText.includes('Abort'));
        await assert.rejects(entry.decide(plan.id, 'start'));
      }
      await act(async () => {
        actions[index].props.onClick();
        if (mode === 'double') actions[index].props.onClick();
        await callback(q);
      });
      if (mode === 'abort') {
        assert.equal((await entry.decide(plan.id, 'start')).state, 'aborted');
      } else {
        assert.ok(JSON.stringify(renderer.toJSON()).includes('fixture-run'));
        assert.ok(answers.some(a => a.includes('fixture-run')));
      }
    }
    assert.equal(starts.length, mode === 'empty' || mode === 'abort' ? 0 : 1);
    telegram.detach();
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
    await rm(root, { recursive: true, force: true });
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = ([
  ['GOAL-OFFICE-ROLLOUT-ADMIN-CARD-PROOF', 'happy'],
  ['OFFICE-ROLLOUT-EMPTY', 'empty'],
  ['OFFICE-ROLLOUT-UNREACHABLE', 'unreachable'],
  ['OFFICE-ROLLOUT-DOUBLE-TAP', 'double'],
  ['OFFICE-ROLLOUT-ABORT', 'abort'],
] as const).map(([id, mode]) => ({ id, title: `Office rollout: ${mode}`, async run(ctx) {
  try { await runRolloutScene(mode); ctx.recorder.event('office.rollout.card', { mode, ok: true }); return { ok: true }; }
  catch (e) { return { ok: false, reason: 'rollout card mismatch', diff: String(e) }; }
} }));
