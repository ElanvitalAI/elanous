import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exitCodeOf, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

const file = join(import.meta.dir, 'scenes/train-manager/TRAIN-MANAGER-LANDING.yaml');
const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
if (!parsed.scene) throw new Error(parsed.errors.join('\n'));
const scene = parsed.scene;

describe('TRAIN-MANAGER expectation boundaries', () => {
  test('an unknown behavior row is unresolved and fails', async () => {
    const receipt = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'behavior', row: 'missing-row' }] });
    expect(receipt.verdict).toBe('fail');
    expect(receipt.expect[0]?.pass).toBe(false);
    expect(receipt.expect[0]?.why).toContain('미정');
    expect(exitCodeOf([{ file, receipt, errors: [] }])).toBe(1);
  });

  test('an incorrect expectation returns exit code 1', async () => {
    const receipt = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'acted', count: 0 }] });
    expect(receipt.verdict).toBe('fail');
    expect(receipt.expect[0]?.pass).toBe(false);
    expect(exitCodeOf([{ file, receipt, errors: [] }])).toBe(1);
  });
});
