// Run the same homeostasis pack as the weekly drill, inside the SimKit universe.
import assert from 'node:assert/strict';
import { runSimRegressionPack } from '../daily-regression/pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOMEOSTASIS-PACK-GR1-E7-RED-ON-MAIN',
  title: 'The homeostasis pack recovers and reports correctly',
  async run(ctx) {
    const previous = process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY;
    process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = '1';
    try {
      const receipt = await runSimRegressionPack({ pack: 'homeostasis', stateRoot: ctx.universeRoot, runId: 'pack' });
      ctx.recorder.event('homeostasis.pack', { counts: receipt.counts, failures: receipt.rows.filter(row => row.verdict !== 'PASS').map(row => ({ id: row.id, detail: row.detail })) });
      assert.deepEqual(receipt.counts, { pass: 32, fail: 0, skip: 0 });
      const gr1 = receipt.rows.find(row => row.id === 'GR1');
      const e7 = receipt.rows.find(row => row.id === 'E7');
      assert.equal(gr1?.verdict, 'PASS');
      assert.equal(e7?.verdict, 'PASS');
      const check = (row: typeof gr1, label: string) => row?.notes.find(note => note.kind === 'check' && note.data.label === label)?.data;
      assert.deepEqual(check(gr1, 'the card: what was tried · the result · the one decision · no command hints')?.got, '[true,true,true,true]');
      assert.deepEqual(check(e7, 'run 2: host-b re-admitted · host-c (not ours) stays out')?.got, '{"host-a":"healthy","host-b":"healthy","host-c":"unhealthy"}');
      assert.equal(check(e7, 'kit state')?.got, '[]');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY;
      else process.env.ELANOUS_HOMEOSTASIS_NO_NOTIFY = previous;
    }
  },
}];
