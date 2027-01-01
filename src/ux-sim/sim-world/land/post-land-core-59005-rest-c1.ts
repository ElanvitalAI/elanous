import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { refuseStepBeforeStart } from '../../../kit/grid/ops-step.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-59005-REST-C1',
  title: 'The real captain entrance rehearses an operating step before live admission',
  async run(ctx) {
    try {
      const repo = join(ctx.universeRoot, 'repo');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q');
      writeFileSync(join(repo, 'base'), 'base');
      git('add', 'base');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      const step = plainWork({
        kind: 'config',
        do: 'Change switch',
        ask: 'Change switch',
        verb: 'execute',
        gives: 'ops-action',
        done: [{ id: 'C1', text: 'switch changed' }],
        inputs: [],
        write: [],
        result: 'step',
        never: ['Never omit undo'],
        step: { door: 'verb-execute', action: 'config.set', params: { key: 'k' }, undo: { action: 'config.restore', params: { key: 'k' } }, undoTried: true },
      });
      const dir = join(ctx.universeRoot, 'real-entry');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'real-entry', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
      writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'real-entry', captain: 'c', until: 1900000000000 }));

      const end = await captainHere(dir, repo);
      const ledger = join(dir, 'undo-records', 'records.jsonl');
      const record = JSON.parse(readFileSync(ledger, 'utf8')) as { action: string; undo: { action: string }; restored: boolean; seal: string };
      assert.equal(record.undo.action, 'config.restore', `C1: the real captain entry seals the undo action: ${JSON.stringify(record)}`);
      assert.equal(record.restored, true, 'U1: the synthetic input reaches rehearsal at the real entry');
      assert.ok(record.seal.length > 0, 'U1: the record belongs to the submitted synthetic step');
      assert.equal(end.done, 0, 'E1: the delivered safe admission behavior remains unchanged for an unsupported live action');
      assert.match(end.left[0]?.why ?? '', /no registered operational executor|step did not finish/, 'E1: live admission still reports its existing refusal');
      assert.equal(refuseStepBeforeStart(step, undefined, dir, true), null, 'C1: a sealed record permits the post-land guard');
      ctx.recorder.event('captain.rehearsal.real-entry', { action: record.action, undo: record.undo.action, restored: record.restored, done: end.done });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`real captain rehearsal entry failed: ${String(error)}`);
    }
  },
}];
