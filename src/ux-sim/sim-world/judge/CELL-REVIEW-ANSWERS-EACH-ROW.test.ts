import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './CELL-REVIEW-ANSWERS-EACH-ROW.js';
import type { SimWorldScenarioContext } from '../types.js';
const savedEnv = { ...process.env };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive:true,force:true}); for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]; Object.assign(process.env, savedEnv); });
test('shipped review and judge answer each completion row', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'row-scene-')); roots.push(universeRoot);
  const result = await simWorldScenarios[0]!.run({world:'judge',scenarioId:'CELL-REVIEW-ANSWERS-EACH-ROW',seed:1,engine:'graph',universeRoot,recorder:{event() {}}} as unknown as SimWorldScenarioContext);
  expect(result).toEqual({ok:true});
}, 300_000); // source: #55110
