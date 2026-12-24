import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { simWorldScenarios as hqChecks } from '../fleet/GRID-GREEN-HQ-CHECKS.js';
import { chunkOf } from '../fleet/grid-borrows.js';
import { carryOnce } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1C5FB06244C3-PROOF',
  title: 'Recovery type repairs preserve real grid checks',
  async run(ctx) {
    try {
      const typecheck = spawnSync('node', ['--max-old-space-size=4096', 'src/ux-sim/sim-world/supervisors/main-types-1c5fb06244c3-check.cjs'], { encoding: 'utf8', timeout: 180_000 });
      assert.equal(typecheck.status, 0, `Focused TypeScript diagnostics failed: ${typecheck.error ?? typecheck.stderr}`);
      assert.equal(typecheck.stdout.trim(), 'Focused recovery diagnostics: 0');
      const c = await chunkOf(ctx.universeRoot, 'unread-recovery', { pieces: 1, hosts: 1, want: 0 });
      const envelope = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } };
      const id = envelopeId(envelope), head = 'a'.repeat(40);
      Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [envelope] } });
      const answers: unknown[] = [];
      let proposalsSaved = 0;
      Object.assign(c.carry, {
        look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }),
        keep: () => ({ ok: true }),
        measured: () => null,
        lendCheck: async () => [], startCheck: () => false, readCheck: () => null,
        saveProposals: () => { proposalsSaved++; return true; },
        put: (_host: string, _dir: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
      });
      const first = await carryOnce(c.book, c.carry);
      const second = await carryOnce(c.book, c.carry);
      assert.equal(first.note, 'measurement could not be read');
      assert.equal(second.note, 'measurement could not be read');
      assert.deepEqual(answers, [], 'unread measurement must not produce a passed answer');
      assert.deepEqual(c.book.done, [], 'unread measurement must not be recorded done');
      assert.equal(proposalsSaved, 0, 'unread measurement must not save passing proposals');
      const scenario = hqChecks[0];
      assert.ok(scenario, 'HQ check scene exists');
      const result = await scenario.run(ctx);
      assert.equal(result.ok, true, result.ok ? '' : `HQ check: ${result.reason} ${result.diff}`);
      ctx.recorder.event('recovery.type-repair', { lookup: 'ES2022', absent: 'explicit', recovery: 'checked' });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure('recovery type repair failed', String(error));
    }
  },
}];
