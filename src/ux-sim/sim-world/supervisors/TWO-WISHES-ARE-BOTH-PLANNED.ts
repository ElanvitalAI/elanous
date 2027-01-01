import assert from 'node:assert/strict';
import { installedGraphs, planExecRequest } from '../../../exec-requests/planner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** [two wishes in one sentence, the plain one alone, the file of the graph that does the plain one]. */
const said: readonly (readonly [string, string, string])[] = [
  ['보고서 작성하고 고래 그려 줘', '고래 그려 줘', 'guest-drawing'],
  ['보고서 작성, 고래 그려 줘', '모자 쓰고 춤추는 고래 그려 줘', 'guest-drawing'],
  ['메일 쓰고 건배사 하나 해 줘', '건배사 하나 해 줘', 'guest-toast'],
  ['보고서 작성하고 방명록에 축하해요 라고 남겨 줘', '방명록에 축하해요 라고 남겨 줘', 'guest-book'],
  ['메일 쓰고 만나서 반가워요 를 영어로 옮겨 줘', '만나서 반가워요 를 영어로 옮겨 줘', 'guest-translation'],
  ['Write the report and draw a whale', 'Please draw a whale', 'guest-drawing'],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-WISHES-ARE-BOTH-PLANNED',
  title: 'A guest asks for two things in one sentence: both are planned; one plain wish alone needs no planning',
  async run() {
    try {
      const all = await installedGraphs(), graphs = async () => all, idOf = (file: string): string => { const found = all.find((g) => g.path.endsWith(`/${file}.yaml`)); assert.ok(found, `the graph ${file} is installed`); return found.id; };
      const other = idOf('short-text');
      for (const [both, alone, file] of said) {
        const own = idOf(file); let asked = 0;
        const judge = async () => { asked += 1; return [{ seat: 'CMO', title: '먼저 할 일', graphId: other, inputs: { ask: both } }, { seat: 'CMO', title: '함께 부탁한 일', graphId: own, inputs: {} }]; };
        const two = await planExecRequest(both, { graphs, judge, seats: () => ['CMO', 'CXO'] });
        assert.deepEqual([both, asked, two.map((row) => row.graphId)], [both, 1, [other, own]]);
        assert.equal(two[1]!.inputs.ask, both, 'the guest\'s own words go along');
        const one = await planExecRequest(alone, { graphs, judge, seats: () => ['CMO', 'CXO'] });
        assert.deepEqual([alone, asked, one.map((row) => row.graphId)], [alone, 1, [own]]);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
