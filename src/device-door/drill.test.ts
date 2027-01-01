import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeDrill, readDrills, startDrill } from './drill.js';
import { bounded } from '../cli/guests-drill-cli.js';

test('bounded probes preserve answers and treat failures and timeouts as unknown', async () => {
  expect(await bounded(Promise.resolve('ready'))).toBe('ready');
  expect(await bounded(Promise.reject(new Error('unavailable')))).toBeUndefined();
  expect(await bounded(new Promise<string>(() => {}))).toBeUndefined();
});

test('concurrent starts preserve both durable drill records after an interrupted temp write', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-drill-lock-'));
  try {
    const moduleUrl = new URL('./drill.ts', import.meta.url).href;
    const script = `import { startDrill } from ${JSON.stringify(moduleUrl)};
startDrill(process.env.DRILL_ROOT!, [{ id: process.env.DRILL_ID!, name: process.env.DRILL_ID! }], Number(process.env.DRILL_NOW));`;
    const children = ['a', 'b'].map((id, index) => Bun.spawn([process.execPath, '-e', script], {
      env: { ...process.env, DRILL_ROOT: root, DRILL_ID: id, DRILL_NOW: String(1_000 + index) },
      stdout: 'pipe',
      stderr: 'pipe',
    }));
    const exitCodes = await Promise.all(children.map((child) => child.exited));
    expect(exitCodes).toEqual([0, 0]);

    writeFileSync(join(root, 'device-door', `guest-drills.json.${process.pid}.tmp`), '{ interrupted');
    const runs = readDrills(root);
    expect(runs).toHaveLength(2);
    expect(runs.map((run) => run.steps.find((step) => step.id.startsWith('screen:'))?.id).sort()).toEqual(['screen:a', 'screen:b']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('observeDrill returns no record instead of creating one', () => {
  const root = mkdtempSync(join(tmpdir(), 'elanous-drill-empty-'));
  try {
    expect(observeDrill(root, ['elanous'], 0)).toBeNull();
    expect(readDrills(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
