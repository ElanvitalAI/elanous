// SIM-WORLD supervisors · FAMILY-SPLIT-DROP (0.4.7 P1) — seeds 1–5 × legacy+graph replay equality.
import { GLM_OPENROUTER_MODEL } from '../../../kit/resource-facts/glm-model.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldScenarios } from './family-split-drop.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const WORLD = join(PACK_ROOT, 'packs/supervisors/family-split-drop.yaml');
const EXPECT = join(PACK_ROOT, 'expect/supervisors/family-split-drop.json');
const SIM_EXPECT = join(PACK_ROOT, 'sim-world-expect.json');
const IDS = ['SUP-FAMILY-SPLIT-DROP'] as const;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sim-family-split-')); dirs.push(d); return d; };

describe('FAMILY-SPLIT-DROP sim-world verification', () => {
  test('scenario list is literal', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual([...IDS]);
  });

  test('SUP-FAMILY-SPLIT-DROP · seeds 1–5 × legacy/graph green with replay equality', async () => {
    const runRoot = tmp();
    for (const id of IDS) {
      for (const seed of [1, 2, 3, 4, 5]) { // Source: #41304 standard 5-seed supervisor sim-world verification.
        const out = await runSimWorldPackInProcess({
          world: 'supervisors',
          only: id,
          seed,
          engine: 'both',
          packRoot: PACK_ROOT,
          expectFile: SIM_EXPECT,
          expectBaseFile: null,
          runDir: join(runRoot, `${id}-s${seed}`),
        });
        expect(out.rows).toHaveLength(2); // Source: #41304 legacy + graph engine parity requirement.
        const byEngine = new Map(out.rows.map((r) => [r.engine, `${r.actual}:${r.verdict}`]));
        expect(byEngine.get('legacy')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe('pass:pass');
        expect(byEngine.get('graph')).toBe(byEngine.get('legacy'));
        for (const row of out.rows) {
          const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
          const evidence = events.find((event) => event.kind === 'family-split-drop')?.data;
          expect(evidence.seatExplorationForcedSynthesis).toBe(false);
          expect(evidence.cap12Rejected).toBe(true);
          expect(evidence.models).toHaveLength(2);
          for (const [index, [model, family]] of [['gpt-6.1-terra', 'gpt'], [GLM_OPENROUTER_MODEL, 'open-weight']].entries()) {
            const record = evidence.models[index];
            expect(record.model).toBe(model);
            expect(record.family).toBe(family);
            expect(record.seat).toMatchObject({ maxTurns: 400, repeatStopThreshold: 12, finalSynthesisStartTurn: null, explorationExempt: true, inspectBudgetExempt: true, injectFamilyDiscipline: false });
            expect(record.member).toMatchObject({ maxTurns: 24, finalSynthesisStartTurn: 22, explorationExempt: true, inspectBudgetExempt: true });
            expect(record.memberRequestedCap12).toMatchObject({ maxTurns: 24, finalSynthesisStartTurn: 22 });
          }
        }
      }
    }
  }, 30_000); // Source: #41304 allowance for 10 in-process sim-world runs on loaded gate hosts.

  test('SUP-FAMILY-SPLIT-DROP is registered green in the real world baseline', () => {
    const yaml = readFileSync(WORLD, 'utf8');
    const exp = JSON.parse(readFileSync(EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    for (const id of IDS) {
      expect(yaml).toContain(`id: ${id}`);
      expect(exp.entries[`supervisors/${id}`]?.expect).toBe('green');
    }
  });
});
