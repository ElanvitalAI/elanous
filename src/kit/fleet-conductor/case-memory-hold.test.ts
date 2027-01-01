import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { placeCaseFixture } from '../../ux-sim/sim-world/fleet/case-holds-its-kind-keeps-work-rest-open.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('a memory stop of an earlier run does not free a goal from its open case', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-memory-hold-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    const sent = placeCaseFixture(ctx);
    expect(sent).not.toContain('HELD-1');
    expect(sent).not.toContain('HELD-2');
    expect(sent.filter(id => id.startsWith('FREE')).sort()).toEqual(['FREE-1', 'FREE-2', 'FREE-3', 'FREE-4']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a proved case lets a goal with a kept commit go too', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-proof-kept-place-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    const sent = placeCaseFixture(ctx, { status: 'closed', proof: 'PR merged #42' }, true);
    expect(sent).toContain('HELD-1');
    expect(sent).toContain('HELD-2');
    expect(sent.filter(id => id.startsWith('FREE')).sort()).toEqual(['FREE-1', 'FREE-2', 'FREE-3', 'FREE-4']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a closed case with recorded proof releases its failed goals', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-proved-close-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    const sent = placeCaseFixture(ctx, { status: 'closed', proof: 'PR merged #42' });
    expect(sent).toContain('HELD-1');
    expect(sent).toContain('HELD-2');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unknown closure proof does not release its failed goals', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-unknown-proof-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    const sent = placeCaseFixture(ctx, { status: 'closed', proof: 'unknown' });
    expect(sent).not.toContain('HELD-1');
    expect(sent).not.toContain('HELD-2');
    expect(sent).toContain('FREE-1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a closed case without proof does not release its failed goals', () => {
  const root = mkdtempSync(join(tmpdir(), 'case-unproved-close-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
    const sent = placeCaseFixture(ctx, { status: 'closed' });
    expect(sent).not.toContain('HELD-1');
    expect(sent).not.toContain('HELD-2');
    expect(sent).toContain('FREE-1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
