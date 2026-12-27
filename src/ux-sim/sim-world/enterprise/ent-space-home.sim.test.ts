import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldRecorder, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ent-space-home.js';

const PNG_MAGIC_HEX = '89504e470d0a1a0a';
const REPO_ROOT = join(import.meta.dir, '../../../..');

test('ENT-SPACE-HOME renders /space inside the desktop shell and PWA on the same route with PNG capture', async () => {
  const packYaml = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/enterprise/ent-space-home.yaml'), 'utf8');
  const expectJson = JSON.parse(
    readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/enterprise/ent-space-home.json'), 'utf8'),
  ) as { entries?: Record<string, { expect?: string }> };
  expect(packYaml).toContain('id: ENT-SPACE-HOME');
  expect(expectJson.entries?.['enterprise/ENT-SPACE-HOME']?.expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'ent-space-home-test-'));
  const events: Array<{ event: string; payload: unknown }> = [];
  const steps: Array<{ label: string; round: number | null | undefined }> = [];
  const recorder: SimWorldRecorder = {
    event(kind, data) { events.push({ event: kind, payload: data }); },
    step(node, round) { steps.push({ label: node, round }); },
    seam() {},
    onNodeEntry() {},
    onProgress() {},
    nodeLifecycle() {},
    wrapSeams<T extends object>(seams: T): T { return seams; },
    wrapClaimStore(store) { return store; },
    finalize() { return { ok: true, dir: universeRoot }; },
  };
  const ctx: SimWorldScenarioContext = {
    world: 'enterprise',
    scenarioId: 'ENT-SPACE-HOME',
    seed: 1,
    engine: 'graph',
    universeRoot,
    recorder,
    random: () => 0.5,
    device<T>(): T { throw new Error('no devices registered'); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
  try {
    const scenario = simWorldScenarios[0]!;
    const result = await scenario.run(ctx);

    expect(result).toEqual({ ok: true });
    const pngPath = join(universeRoot, 'space-desktop-shell.png');
    expect(existsSync(pngPath)).toBe(true);
    const buf = readFileSync(pngPath);
    expect(buf.subarray(0, 8).toString('hex')).toBe(PNG_MAGIC_HEX);
    const pngHeaderBytes = Buffer.from(PNG_MAGIC_HEX, 'hex').length;
    expect(buf.length > pngHeaderBytes).toBe(true);
    expect(steps.some((s) => s.label === 'desktop-shell-screenshot')).toBe(true);
    expect(events.filter((e) => e.event === 'enterprise.space_home.check').length).toBe(6);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
