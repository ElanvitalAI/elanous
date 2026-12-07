import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseConvene } from '../../ux-sim/sim-world/elan/chat-convene.js';
import { toolSurface } from './index.js';

test('the shared daemon chat and webterm catalogs offer one convene_organ', () => {
  for (const kind of ['chat', 'webterm'] as const) {
    expect(toolSurface(kind).specs.filter(spec => spec.name === 'convene_organ')).toHaveLength(1);
  }
});

test('a test config records live organ events and delivers the checked package to chat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-convene-'));
  try {
    expect(await exerciseConvene(root, false)).toMatchObject({ starts: 1, checks: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a test config supersedes a dead CLI generation through chat convene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-convene-dead-'));
  try {
    expect(await exerciseConvene(root, false, undefined, 'dead')).toMatchObject({ starts: 1, checks: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
