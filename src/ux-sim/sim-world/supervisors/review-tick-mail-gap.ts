import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli } from '../../../loop-agent/tick-cli.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-22 14:18 KST — the review tick finished its settles at 14:14 and then held the tick lock for a mail turn (agy, 4+ min).
 *  Ticks with a mail turn took 16 min, ticks without one 8 min. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-TICK-MAIL-GAP-PROOF', title: 'The review loop answers mail at most once per gap and still acts on every tick',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'mail-gap'); mkdirSync(stateRoot, { recursive: true });
    const t0 = Date.parse('2026-12-22T05:00:00.000Z');
    const seen: string[] = [];
    let observed = 0;
    const tick = async (id: string, min: number) => {
      const before = observed, mails = seen.length;
      const r = await runCoordinatorTickCli({ id }, {
        stateRoot, now: new Date(t0 + min * 60_000),
        agentPorts: async card => ({ memory: fileAgentMemory(stateRoot, card.id, card.supervisor), llm: null, post: () => 1, beat: () => {}, close: () => {} }) as never,
        loadBody: async () => ({ observe: async () => { observed++; return { kpi: 0, subjects: [], facts: [] }; }, plan: () => [], actions: {} }) as never,
        nodeRunners: () => ({}), replacedTab: () => null, talkStore: () => null, staleSec: () => undefined, flushSpeakers: async () => {},
        inboxPass: async agent => { if (!seen.length) await Bun.sleep(1_100); seen.push(`${agent}@${min}`); return null; }, mail: () => {}, print: () => {}, setExitCode: () => {},
      }) as { inbox?: { skipped?: string }; wallSec?: { mail: number } } | undefined;
      return { min, acted: observed > before, mailed: seen.length > mails, skipped: r?.inbox?.skipped, mailSec: r?.wallSec?.mail };
    };
    const review = [await tick('review-loop', 0), await tick('review-loop', 8), await tick('review-loop', 14), await tick('review-loop', 15), await tick('review-loop', 23)];
    // An agent that declares no gap keeps answering on every tick.
    const other = [await tick('train-manager', 0), await tick('train-manager', 1)];
    ctx.recorder.event('review.mail-gap', { review, other });
    const ok = [...review, ...other].every(x => x.acted) && review.map(x => x.mailed).join() === 'true,false,false,true,false'
      // the record says where the tick went: this turn took a second, the next tick had none
      && review[0]!.mailSec! >= 1 && review[1]!.mailSec === 0
      && review[1]!.skipped === 'mail-rests' && other.every(x => x.mailed);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ review, other }) };
  },
}];
