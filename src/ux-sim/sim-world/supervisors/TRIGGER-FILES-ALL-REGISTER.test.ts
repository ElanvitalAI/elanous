import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { discoverShardPackScenarios } from '../shard-registry.js';
import { simWorldScenarios } from './TRIGGER-FILES-ALL-REGISTER.js';

test('the shipped-trigger registration world scene executes successfully', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const found = discoverShardPackScenarios('supervisors', packRoot);
  expect(found.some(candidate => candidate.id === 'TRIGGER-FILES-ALL-REGISTER')).toBe(true);
  const scene = simWorldScenarios.find(candidate => candidate.id === 'TRIGGER-FILES-ALL-REGISTER');
  expect(scene).toBeDefined();
  expect(await scene!.run({} as never)).toEqual({ ok: true });
}, 120_000);
