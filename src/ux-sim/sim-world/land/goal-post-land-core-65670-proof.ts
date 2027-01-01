// POST-LAND-CORE-65670 — exercise the ordinary chat turn with a synthetic model.
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { resolveTurnRoutePin } from '../../../plugins/core/turn-route-pin.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-65670-PROOF',
  title: 'Inventory counting remains work in a scheduled chat turn',
  async run(ctx) {
    const line = '매일 9시에 재고를 세고 주문하라고 알려 줘';
    const tools = toolSurface('chat').specs;
    let choice: unknown;
    let modelInput = '';
    await runCoreTurn({
      sessionId: ctx.scenarioId, messages: [{ role: 'user', content: line }], userText: line,
      tools, signal: new AbortController().signal,
      dispatchTool: async () => { throw new Error('the synthetic model must not dispatch'); },
    }, {
      stallSeat: null, registeredCellIds: () => new Set(), earlyAnswer: false,
      runResearch: async () => { throw new Error('scheduled work must not go to research'); },
      stream: async (messages, _handlers, opts) => {
        choice = opts?.toolChoice;
        modelInput = JSON.stringify([messages, opts]);
        return 'synthetic model stopped before generating tool arguments';
      },
    });
    const pin = resolveTurnRoutePin(line, tools);
    const reminder = resolveTurnRoutePin('매일 9시에 재고를 세라고 알려 줘', tools);
    const ordinary = resolveTurnRoutePin('오늘 날씨 알려 줘', tools);
    ctx.recorder.event('chat-turn', { choice, pin: pin?.reason, reminder: reminder?.tool.name, ordinary: ordinary?.tool.name ?? null });
    if (JSON.stringify(choice) !== JSON.stringify({ name: 'propose_schedule' })) return { ok: false, diff: `C1 expected forced propose_schedule, got ${JSON.stringify(choice)}` };
    if (!modelInput.includes(line)) return { ok: false, diff: 'C1 original inventory-counting request did not reach the model' };
    if (!modelInput.includes('Keep all requested work in the automation')) return { ok: false, diff: 'C1 work-preservation instruction did not reach the model' };
    if (reminder?.tool.name !== 'remind_me' || ordinary) return { ok: false, diff: `E1 unrelated routes changed: ${reminder?.tool.name}, ${ordinary?.tool.name}` };
    return { ok: true };
  },
}];
