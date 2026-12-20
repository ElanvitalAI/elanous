import { test, expect } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsule, runChain, sceneCases, type SceneCase } from './capsule-e2e-chain.js';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';

const MUTATIONS: Record<string, [SceneCase, string]> = {
  A: ['shell','host/unreachable'], B: ['implement','brain/fake-pinned'], C: ['unknown','observed S10 ok'],
  D: ['freeze','freeze violated'], E: ['implement','host/fetch-lock'], F: ['repo','host/unreachable'],
  'relay-off': ['repair','brain/fake-pinned'], G: ['implement','verify/tsc-crash'],
  J: ['implement','S8 ship/push-refused'], H: ['killed','harvest/lease-expired'], I: ['repair','implement/elaboration-park'],
};
for (const name of sceneCases(false)) test(name + ' capsule through placement and harvest', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'chain-'));
  try { await runChain(root, console.info, name); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
for (const [id,[name,why]] of Object.entries(MUTATIONS)) test(id + ' must break the chain', async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'mutations-'));
  try {
    await expect(capsule(root,name,'bash',id)).rejects.toThrow(why);
    console.info(id, '→ RED', why);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
test('unknown evidence stays visible', () => {
  expect(classifyCapsuleStage('novel failure').reason).toBe('unclassified');
});
