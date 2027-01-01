import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-post-land-core-61902-proof.js';
import { simWorldScenarios as repairScenarios } from '../supervisors/GOAL-LAND-REPAIR-61994-PROOF.js';

test('strict GitRun proof runs the existing land scene and rejects the synthetic excess property', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gitrun-proof-'));
  const events: Array<{ name: string; data: any }> = [];
  const ctx = { universeRoot, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const strict = events.find(event => event.name === 'strict-gitrun')!.data;
    expect(strict.actual).toEqual([]);
    expect(strict.unsupported).toBe(false);
    expect(strict.synthetic.some((diagnostic: { code: number; message: string }) => diagnostic.code === 2353 && diagnostic.message.includes('stderr'))).toBe(true);
    expect(events.find(event => event.name === 'git-run-return-shape')!.data.properties).toEqual(['status', 'stdout']);
    expect(events.some(event => event.name === 'ordinary-main-land')).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);

test('independent processes can run the proof in the same universe without leftover scratch files', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gitrun-concurrent-'));
  const script = `import { simWorldScenarios } from ${JSON.stringify(new URL('./goal-post-land-core-61902-proof.ts', import.meta.url).href)}; const result = await simWorldScenarios[0].run({ universeRoot: process.env.PROOF_ROOT, recorder: { event() {} } }); if (!result.ok) { console.error(JSON.stringify(result)); process.exit(1); }`;
  try {
    const run = () => Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, PROOF_ROOT: universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const a = run();
    const b = run();
    const results = await Promise.all([a.exited, b.exited]);
    const errors = await Promise.all([new Response(a.stderr).text(), new Response(b.stderr).text()]);
    expect({ results, errors }).toEqual({ results: [0, 0], errors: ['', ''] });
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('repair proof executes the strict and existing post-land paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-proof-'));
  const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  try {
    expect(await repairScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30000);
