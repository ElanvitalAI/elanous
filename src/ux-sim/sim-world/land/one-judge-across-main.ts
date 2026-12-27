// ONE-JUDGE-ACROSS-MAIN — every holder of a proof asks one door whether it still stands after main moved. The repository is synthetic; the door,
// its policy file and land-overlap's measurement are real.
import assert from 'node:assert/strict';
import { gitAt } from '../../../git-fs/smart-run.js';
import { standsAcrossMain, type Holder } from '../../../kit/receipt-carry/across-main.js';
import { carryAcrossMain } from '../../../kit/receipt-carry/index.js';
import { world } from './receipt-carry-reads.js';
import type { SimWorldScenario } from '../types.js';

const HOLDERS: readonly Holder[] = ['review-clear', 'pregate-green', 'merged-parent', 'repair-proof', 'freshness', 'train-green'];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-JUDGE-ACROSS-MAIN', title: 'One door answers every holder of a proof after main moved', async run(ctx) {
    const w = world(ctx.universeRoot), git = gitAt(w.repo);
    const apart = w.commit({ 'src/other.ts': 'export const other = 2;' }, w.base);
    const shared = w.commit({ 'src/part.ts': "export const part = 'main moved';\n" }, w.base);
    const never = () => { throw Error('the desk is not asked while the proof stands'); };
    for (const holder of HOLDERS) {
      const far = standsAcrossMain(git, holder, w.head, apart);
      assert.deepEqual([far.answer, far.stands, far.head, far.main], ['stands', true, w.head, apart], `${holder}: main changed another file`);
      const hit = standsAcrossMain(git, holder, w.head, shared);
      assert.deepEqual([hit.answer, hit.stands, hit.shared], ['all-again', false, ['src/part.ts']], `${holder}: main changed a file of the head`);
      assert.match(hit.why, /src\/part\.ts/);
      // refusal: a main nobody can read is never «stands» for a holder that is not measured again before it lands
      const unread = standsAcrossMain(git, holder, w.head, '0'.repeat(40));
      assert.equal(unread.answer, 'unread');
      assert.equal(unread.stands, holder === 'train-green', `${holder}: unread main`);
    }
    // the train follows the same answer: no second reading of the overlap
    assert.equal(carryAcrossMain(standsAcrossMain(git, 'train-green', w.head, apart), never).verdict, 'carry');
    assert.equal(carryAcrossMain(standsAcrossMain(git, 'train-green', w.head, shared), () => 'none').verdict, 'rerun');
    assert.equal(carryAcrossMain(standsAcrossMain(git, 'train-green', w.head, shared), () => 'failed').verdict, 'aside');
    // refusal: a holder without a line in the policy gets no answer at all
    assert.throws(() => standsAcrossMain(git, 'nobody' as Holder, w.head, apart), /no rule for nobody/);
    ctx.recorder?.event('land.one-judge', { holders: HOLDERS.length });
    return { ok: true };
  },
}];
