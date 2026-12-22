import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RELEASE-GRAPH-ARG-SELF-HEAL-2-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-heal-2-'));
  try { expect(await scene.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
