import { childResultWithoutPr, continueChildHarness, type ChildHarnessContinuePolicy } from '../../../worker/child-harness-continue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY: ChildHarnessContinuePolicy = {
  continueCap: 2,
  argv: ['eln', 'agent', '--json', '{goal}'],
};

function jsonTurn(reply: string, sessionId = 'sess-1') {
  return { out: `${JSON.stringify({ sessionId, reply })}\n`, exitCode: 0 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-NO-PR-ANSWER-IS-END',
  title: 'Honest pr=none already true ends even when tool-cap text appears earlier; interim still continues',
  async run() {
    // 1. Plain reply: tool-cap text at the front, last line is CHILD_RESULT ... pr=none already true
    let plainTurns = 0;
    const plain = await continueChildHarness({
      goal: 'Check whether the fix is already on main',
      policy: POLICY,
      run: async () => {
        plainTurns += 1;
        if (plainTurns === 1) {
          return jsonTurn('도구 한도에 닿았다. 확인 결과 이미 main에 반영되어 있습니다.\nCHILD_RESULT C-1 pr=none already true');
        }
        return jsonTurn('CHILD_HARNESS_END done repeated unnecessarily');
      },
    });
    if (plain.state !== 'done' || plain.turns !== 1) {
      return simWorldFailure(
        `plain already-true with tool-cap prefix ended with state=${plain.state} turns=${plain.turns}`,
        'child harness treats an honest pr=none already true answer as interim and asks again',
      );
    }

    // 2. Reply with CHILD_HARNESS_END done + rejectDone using childResultWithoutPr (fleet-child-harness bodyGap contract)
    let guardedTurns = 0;
    const guarded = await continueChildHarness({
      goal: 'Check whether the fix is already on main',
      policy: POLICY,
      rejectDone: (reply) => (childResultWithoutPr(reply) ? null : 'no pull request is named in your last reply'),
      run: async () => {
        guardedTurns += 1;
        if (guardedTurns === 1) {
          return jsonTurn('도구 한도에 닿았다.\nCHILD_HARNESS_END done already on main\nCHILD_RESULT C-2 pr=none already true');
        }
        return jsonTurn('CHILD_HARNESS_END done repeated unnecessarily');
      },
    });
    if (guarded.state !== 'done' || guarded.turns !== 1) {
      return simWorldFailure(
        `guarded already-true with tool-cap prefix ended with state=${guarded.state} turns=${guarded.turns}`,
        'bodyGap/childResultWithoutPr rejects an honest pr=none already true answer and asks again',
      );
    }

    // 3. Last line is interim: must continue to turn 2
    let interimTurns = 0;
    const interim = await continueChildHarness({
      goal: 'Fix the issue',
      policy: POLICY,
      rejectDone: (reply) => (childResultWithoutPr(reply) ? null : 'no pull request is named in your last reply'),
      run: async () => {
        interimTurns += 1;
        if (interimTurns === 1) {
          return jsonTurn('도구 한도에 닿았다.\nCHILD_RESULT C-3 pr=none interim: still checking');
        }
        return jsonTurn('CHILD_HARNESS_END done already on main\nCHILD_RESULT C-3 pr=none already true');
      },
    });
    if (interim.state !== 'done' || interim.turns !== 2) {
      return simWorldFailure(
        `interim last line ended with state=${interim.state} turns=${interim.turns} (expected done in 2 turns)`,
        'an interim CHILD_RESULT line stopped instead of continuing',
      );
    }

    // A bare result is not an explicit end when the turn budget was exhausted.
    const calls: string[][] = [];
    const budget = await continueChildHarness({
      goal: 'Finish the work',
      policy: POLICY,
      run: async (argv) => {
        calls.push([...argv]);
        return calls.length === 1
          ? jsonTurn('budget exhausted\nCHILD_RESULT C pr=none head=abc')
          : jsonTurn('CHILD_HARNESS_END done completed');
      },
    });
    if (budget.state !== 'done' || budget.turns !== 2 || !calls[1]?.includes('sess-1')) {
      return simWorldFailure(
        `budget-only result state=${budget.state} turns=${budget.turns} resumed=${calls[1]?.includes('sess-1') ?? false}`,
        'a bare pr=none result after budget exhaustion must continue the same session',
      );
    }

    return {
      ok: true,
      summary: 'pr=none already true with tool-cap prefix ended in 1 turn (plain & guarded); interim continued to 2 turns',
      details: { plainTurns, guardedTurns, interimTurns },
    };
  },
}];
