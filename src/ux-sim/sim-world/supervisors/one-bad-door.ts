import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readActDoors } from '../../../kit/elan-organ/act-doors.js';
import type { SimWorldScenario } from '../types.js';

const SHIPPED = join(import.meta.dir, '../../../../graphs/policies/coordinator-authority.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-BAD-DOOR-STOPS-ONLY-ITSELF',
  title: 'An act door that cannot be read is left out and named; every other door of the organ still runs',
  async run({ universeRoot, recorder }) {
    try {
      const text = readFileSync(SHIPPED, 'utf8'), whole = readActDoors('tc').doors.map(d => d.id);
      assert.ok(whole.includes('mail-drain') && whole.includes('close') && whole.includes('rail-now'));
      // The row that stopped every TC door on 12-23: another organ's door whose check no machine can read.
      const file = join(universeRoot, 'authority.yaml');
      mkdirSync(universeRoot, { recursive: true });
      writeFileSync(file, text.replace(/(      brd-roster-pull: \{.*verify: )'[^']*'/u, "$1'ready_to_claim_per_hour'"));
      assert.notEqual(readFileSync(file, 'utf8'), text);
      const read = readActDoors('tc', file);
      assert.deepEqual(read.doors.map(d => d.id), whole);
      assert.deepEqual(read.leftOut.map(x => x.id), ['brd-roster-pull']);
      assert.match(read.leftOut[0]!.why, /a machine verify/);
      // A file that cannot be read at all is not «no doors».
      writeFileSync(file, 'organs: [');
      assert.throws(() => readActDoors('tc', file));
      // Leaving a door out is for the running organ. In a check of the shipped file it is red.
      // An organ with no door of this kind keeps its rows for another reader (fleet-lead).
      const organs = Object.keys((await import('yaml')).parse(text).organs as Record<string, unknown>).map(o => readActDoors(o)).filter(r => r.doors.length);
      assert.deepEqual(organs.flatMap(r => r.leftOut), []);
      recorder.event('act-doors.left-out', { doors: whole, leftOut: read.leftOut });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'one unreadable act door reaches the others', diff: String(e).replace(/\s+/g, ' ') }; }
  },
}];
