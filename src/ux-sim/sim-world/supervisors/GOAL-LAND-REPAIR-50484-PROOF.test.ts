import { test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scene } from './GOAL-LAND-REPAIR-50484-PROOF.js';

test('failed spend refresh refuses provisioning and reports why', async () => {
  await scene(mkdtempSync(join(tmpdir(), 'scale-refresh-')));
}, 30000);
