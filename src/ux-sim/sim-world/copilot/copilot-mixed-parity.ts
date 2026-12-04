// Done-when: The same goal set (G1 data report · G2 static page · G3 script ⊕ README with a handoff) runs (a) all-Elanous and
//   (b) mixed codex / claude / agy; both reach done-when on every goal with receipts. Measured: pass rate · turns · person asks.
//   The scene FAILS when mixed is materially worse (graphs/policies/copilot-goal.yaml parity: pass-rate drop · turns ratio · asks).
// Done-when: Mixed really is mixed — parts land on codex, claude AND agy by supply × fit; every external part runs over its
//   structured adapter (via structured) and its wire lines (claude stream-json · codex --json · agy ACP) reach the view as the same
//   pane-message kinds the Elanous body produces.
// Done-when: External-only (대표 12-04 10:54 «Elanous 터미널 없이도») — the default mode (auto, no flag) with a pane set of codex ·
//   claude · agy and no Elanous pane never assigns Elanous and still reaches done-when on every goal with receipts; it is the third
//   arm of the parity measure against all-Elanous.
// Done-when: One receipt shape — every receipt, Elanous or external, has the same fields; artifacts come from the folder diff.
// Done-when: A body that fails a part tries_per_body times is replaced (retry → reassign); a body under the supply floor is never
//   offered; a body without its structured adapter runs over PTY and the receipt says so.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { CopilotBodyId, CopilotEvent, CopilotReceipt } from '../../../copilot/events.js';
import { loadCopilotPolicy, parityVerdict, type ModeScore } from '../../../copilot/goal.js';
import { runCopilotGoal } from '../../../copilot/graph.js';
import type { SimWorldScenario } from '../types.js';
import { SIM_GOALS, createSimWorld, type FlawTable } from './copilot-world.js';

const SUPPLY = { codex: 90, claude: 80, agy: 85 } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COPILOT-MIXED-PARITY',
  title: 'Same goals, all-Elanous vs mixed codex/claude/agy — both reach done-when with receipts; mixed is not worse',
  async run(ctx) {
    const equal = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('copilot.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    try {
      const policy = loadCopilotPolicy();
      const runSet = async (mode: 'elanous' | 'mixed' | 'auto', flaws: FlawTable, panes?: readonly CopilotBodyId[]) => {
        const score = { goals: 0, passed: 0, turns: 0, humanAsks: 0 };
        const receipts: CopilotReceipt[] = [];
        const messages: string[] = [];
        for (const goal of SIM_GOALS) {
          const root = mkdtempSync(join(ctx.universeRoot, `parity-${mode}-`));
          const world = createSimWorld(root, goal, policy, { flaws, supply: SUPPLY });
          const events: CopilotEvent[] = [];
          const out = await runCopilotGoal({ goal: goal.goal, workdir: world.dir, mode, ...(panes ? { panes } : {}) }, world.ports, { stateRoot: join(root, 'state'), runId: `${mode}-${goal.id}`, onEvent: (e) => events.push(e) });
          score.goals += 1;
          if (out.terminal === 'done') score.passed += 1;
          score.turns += out.turns;
          score.humanAsks += out.humanAsks;
          receipts.push(...events.flatMap((e) => (e.type === 'receipt' ? [e.receipt] : [])));
          messages.push(...events.flatMap((e) => (e.type === 'pane-message' && e.direction === 'from' ? [`${e.body}:${e.kind}`] : [])));
          ctx.recorder.event('copilot.parity.goal', { mode, goal: goal.id, terminal: out.terminal, rounds: out.rounds, turns: out.turns, asks: out.humanAsks });
        }
        return { score: score as ModeScore, receipts, messages };
      };
      // each mode stumbles once (a flawed first try that still claims «done»)
      const elanous = await runSet('elanous', { 'G3:p1:elanous': [1] });
      const mixed = await runSet('mixed', { 'G1:p1:codex': [1] });
      // third arm: the default mode with the panes a user without Elanous has open
      const external = await runSet('auto', { 'G1:p1:codex': [1] }, ['codex', 'claude', 'agy']);
      const verdict = parityVerdict(elanous.score, mixed.score, policy);
      const extVerdict = parityVerdict(elanous.score, external.score, policy);
      ctx.recorder.event('copilot.parity', { elanous: elanous.score, mixed: mixed.score, external: external.score, verdict, extVerdict });
      equal('external-only never assigns Elanous', external.receipts.some((r) => r.body === 'elanous'), false);
      equal('external-only reaches done with receipts', [external.score.passed, external.score.goals, external.receipts.length > 0], [3, 3, true]);
      equal('external-only parity', [extVerdict.ok, extVerdict.reasons], [true, []]);
      equal('elanous score', elanous.score, { goals: 3, passed: 3, turns: 10, humanAsks: 0 });
      equal('mixed score', mixed.score, { goals: 3, passed: 3, turns: 10, humanAsks: 0 });
      equal('parity verdict', [verdict.ok, verdict.reasons, verdict.turnsRatio], [true, [], 1]);
      equal('mixed bodies by supply × fit', mixed.receipts.map((r) => `${r.part}:${r.body}:${r.via}:${r.attempt}`),
        ['p1:codex:structured:1', 'p1:codex:structured:2', 'p1:agy:structured:1', 'p1:codex:structured:1', 'p2:claude:structured:1']);
      equal('elanous bodies', elanous.receipts.map((r) => `${r.part}:${r.body}:${r.via}:${r.attempt}`),
        ['p1:elanous:native:1', 'p1:elanous:native:1', 'p1:elanous:native:1', 'p2:elanous:native:1', 'p1:elanous:native:2']);
      const shape = (r: CopilotReceipt): string => Object.keys(r).sort().join(',');
      equal('one receipt shape', [...new Set([...elanous.receipts, ...mixed.receipts].map(shape))].length, 1);
      equal('every receipt carries folder artifacts', [...elanous.receipts, ...mixed.receipts].every((r) => r.artifacts.length > 0 && r.artifacts.every((a) => a.sha256.length === 64)), true);
      equal('external wire formats → the same pane-message kinds', [...new Set(mixed.messages)].sort(),
        ['agy:progress', 'agy:reply', 'agy:tool', 'claude:progress', 'claude:reply', 'claude:tool', 'codex:progress', 'codex:reply', 'codex:tool']);
      equal('elanous pane-message kinds', [...new Set(elanous.messages)].sort(), ['elanous:reply', 'elanous:tool']);

      // retry → reassign: agy fails G2 twice (tries_per_body 2) → the next body by fit × supply takes it
      const g2 = SIM_GOALS[1]!;
      const rRoot = mkdtempSync(join(ctx.universeRoot, 'reassign-'));
      const rw = createSimWorld(rRoot, g2, policy, { flaws: { 'G2:p1:agy': [1, 2] }, supply: SUPPLY });
      const rEvents: CopilotEvent[] = [];
      const r = await runCopilotGoal({ goal: g2.goal, workdir: rw.dir, mode: 'mixed' }, rw.ports, { stateRoot: join(rRoot, 'state'), runId: 'reassign', onEvent: (e) => rEvents.push(e) });
      equal('reassign', [r.terminal, rw.runParts.map((x) => `${x.body}#${x.attempt}`), rEvents.flatMap((e) => (e.type === 'autopsy' ? [`${e.route}:${e.next}`] : []))],
        ['done', ['agy#1', 'agy#2', 'claude#1'], ['recover:retry', 'recover:reassign']]);

      // supply floor: agy with 5% left is not offered
      const fRoot = mkdtempSync(join(ctx.universeRoot, 'floor-'));
      const fw = createSimWorld(fRoot, g2, policy, { supply: { ...SUPPLY, agy: 5 } });
      const f = await runCopilotGoal({ goal: g2.goal, workdir: fw.dir, mode: 'mixed' }, fw.ports, { stateRoot: join(fRoot, 'state'), runId: 'floor' });
      equal('supply floor', [f.terminal, fw.runParts.map((x) => x.body)], ['done', ['claude']]);

      // PTY fallback is reported, never hidden
      const g1 = SIM_GOALS[0]!;
      const pRoot = mkdtempSync(join(ctx.universeRoot, 'pty-'));
      const pw = createSimWorld(pRoot, g1, policy, { supply: SUPPLY, ptyOnly: ['codex'] });
      const p = await runCopilotGoal({ goal: g1.goal, workdir: pw.dir, mode: 'mixed' }, pw.ports, { stateRoot: join(pRoot, 'state'), runId: 'pty' });
      equal('pty fallback', [p.terminal, p.receipts.map((x) => `${x.body}:${x.via}`)], ['done', ['codex:pty']]);

      // the measure bites: a mixed set with one more failure than elanous is materially worse
      const worse = parityVerdict(elanous.score, { ...mixed.score, passed: 2 }, policy);
      equal('worse mixed fails parity', worse.ok, false);
      return { ok: true };
    } catch (error) {
      const reason = (error as Error).message;
      return { ok: false, reason, diff: reason };
    }
  },
}];
