import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import {
  evaluateHeteroScenariosMatrix,
  REQUIRED_HETERO_SCENARIO_ROWS,
} from './hetero-scenarios-sa-sk.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

function loadRepoInputs() {
  const packYamlText = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/union/worker-hetero.yaml'), 'utf8');
  const expectTable = readSimWorldExpectTable(join(REPO_ROOT, 'src/ux-sim/worlds/sim-world-expect.json'));
  const workerUnifyMarkdown = readFileSync(join(REPO_ROOT, 'docs/conductor/WORKER-UNIFY-SCENARIOS.md'), 'utf8');
  return { packYamlText, expectTable, workerUnifyMarkdown };
}

describe('HETERO-SCENARIOS-SA-SK', () => {
  test('all 17 rows S-A..S-K and H-1..H-6 pass union sim expectation and have measured test-universe cells', () => {
    expect(REQUIRED_HETERO_SCENARIO_ROWS.length).toBe(17);
    const result = evaluateHeteroScenariosMatrix(loadRepoInputs());
    expect(result.ok).toBe(true);
    expect(result.totalRequiredRows).toBe(17);
    expect(result.coveredSimRows).toBe(17);
    expect(result.measuredTestUniverseRows).toBe(17);
    expect(result.missingRows).toEqual([]);
    expect(result.unmeasuredTestRows).toEqual([]);
    expect(result.missingOrRedScenes).toEqual([]);
  });

  test('fails loudly when any of the 17 test-universe cells is unmeasured (⚪ or —)', () => {
    const inputs = loadRepoInputs();
    const brokenMd = inputs.workerUnifyMarkdown.replace(
      /(\|\s*S-K\s*\|[^|\n]*\|[^|\n]*\|[^|\n]*\|)\s*[^|\n]+\|/u,
      '$1 ⚪ |',
    );
    const result = evaluateHeteroScenariosMatrix({ ...inputs, workerUnifyMarkdown: brokenMd });
    expect(result.ok).toBe(false);
    expect(result.unmeasuredTestRows).toContain('S-K');
    expect(result.measuredTestUniverseRows).toBe(16);
  });

  test('fails loudly when a required scenario row is not green in union expect table', () => {
    const inputs = loadRepoInputs();
    const brokenEntries = {
      ...inputs.expectTable.entries,
      'union/SHELL-ISOLATION-SK': {
        expect: 'red' as const,
        reason: 'simulated failure',
        redReason: 'broken-sk',
      },
    };
    const result = evaluateHeteroScenariosMatrix({
      ...inputs,
      expectTable: { ...inputs.expectTable, entries: brokenEntries },
    });
    expect(result.ok).toBe(false);
    expect(result.coveredSimRows).toBe(16);
    expect(result.missingOrRedScenes).toContain('S-K->union/SHELL-ISOLATION-SK(expect=red)');
  });
});
