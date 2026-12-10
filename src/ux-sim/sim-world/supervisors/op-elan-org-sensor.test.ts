import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeOrgSensorBaseline, simWorldScenarios } from './op-elan-org-sensor.js';

test('OP-ELAN-ORG-SENSOR-1 records origin/main real-path baseline RED for the completion event and GREEN for an out-of-condition input', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'op-org-sensor-baseline-'));
  try {
    expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['OP-ELAN-ORG-SENSOR']);
    const verdicts = [];
    for (const seed of [1, 2, 3]) verdicts.push(await probeOrgSensorBaseline(join(configDir, `s${seed}`), seed));
    console.log(JSON.stringify({ baselineVerdict: verdicts[0] }));
    for (const verdict of verdicts) {
      expect(verdict.cell).toBe('OP-ELAN-ORG-SENSOR-1');
      expect(verdict.canonLandsPerHour).toBe(50);
      expect(verdict.copyLandsPerHour).toBe(20);
      expect(verdict.patternCount).toBe(0);
      expect(verdict.unobserved.some((line) => line.includes('patterns (not-landed: org sensor OP-ELAN-ORG-SENSOR)'))).toBe(true);
      expect(verdict.c1Verdict).toBe('red');
      expect(verdict.e1OutOfConditionUnchanged).toBe(true);
      expect(verdict.e1Verdict).toBe('green');
      expect(verdict.baseline).toBe('RED');
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
}, 60_000);
