import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { unit } from '../ux-sim/sim-world/fleet/weave-unit-shape.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { shapeGraphUnit } from './unit-shape.js';
import { recordBrowserRecipeFriction } from '../browser-shared/browser-recipe-friction.js';
import policy from '../../graphs/policies/browser-friction.yaml';

test('weave replacement and skip address id', () => {
  const parsed = parseGraphTemplateYaml(unit, 'worker');
  expect(parsed.errors).toEqual([]);
  const shaped = shapeGraphUnit(unit, parsed.template!, { skip: ['review'], recipe: { draft: 'handler:shaped' } }, 'worker');
  const nodes = parse(shaped.source).nodes as { node_id: string; recipe: string }[];
  expect(nodes.find(node => node.node_id === 'draft')?.recipe).toBe('handler:shaped');
  expect(nodes.map(node => node.node_id)).toEqual(['draft', 'done', 'failed']);
});

test('each missing observation and final failure retain a row', () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-friction-'));
  try {
    recordBrowserRecipeFriction(root, 'run', 'recipe', 'failed', { events: [{ type: 'dom-missing' }, { type: 'dom-missing' }] });
    const rows = readFileSync(join(root, policy.recipe_ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.reason)).toEqual(['dom-missing', 'dom-missing', 'recipe-failed']);
    expect(rows.every(row => !!row.candidate?.id)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('concurrent processes retain every observation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-friction-concurrent-'));
  try {
    const moduleUrl = new URL('../browser-shared/browser-recipe-friction.ts', import.meta.url).href;
    const code = `import { recordBrowserRecipeFriction } from ${JSON.stringify(moduleUrl)}; recordBrowserRecipeFriction(process.argv[1], process.argv[2], 'fixture', 'failed', { events: [{ type: 'dom-missing' }, { type: 'dom-missing' }] });`;
    const children = ['first', 'second'].map(id => Bun.spawn([process.execPath, '-e', code, root, id], { stdout: 'ignore', stderr: 'pipe' }));
    expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0]);
    const rows = readFileSync(join(root, policy.recipe_ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.length).toBe(6);
    for (const id of ['first', 'second']) expect(rows.filter(row => row.runId === id).map(row => row.reason))
      .toEqual(['dom-missing', 'dom-missing', 'recipe-failed']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ledger write failure reports an error rather than recorded rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'recipe-friction-unavailable-'));
  try {
    expect(recordBrowserRecipeFriction(join(root, 'absent'), 'run', 'recipe', 'failed'))
      .toEqual({ error: 'Could not save recipe friction. Restore ledger access before retrying; browser actions were not repeated.' });
    expect(recordBrowserRecipeFriction(root, 'run', 'recipe', 'done', { events: [] })).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
