// HOST-SCHEDULE-RUN-RECIPE (DR-1213 · #45956 follow-up): every `cmd:<name>` recipe a product trigger graph names must be declared in the
// recipes.yaml beside it — a missing one fails each run «unknown command recipe» (12-13 16:00 KST: all four hq-backup-chain-* triggers).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../graph-runner/runner.js';

const DIR = join(import.meta.dir, '..', '..', 'graphs', 'triggers');

/** Every `recipe: cmd:<name>` value anywhere in a parsed YAML document (quoted keys and flow maps included). */
function cmdRecipes(doc: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'recipe' && typeof x === 'string' && x.startsWith('cmd:')) out.push(x.slice('cmd:'.length));
      else walk(x);
    }
  };
  walk(doc);
  return out;
}

describe('product trigger recipes are complete', () => {
  test('each cmd:<recipe> used under graphs/triggers is declared in graphs/triggers/recipes.yaml', () => {
    const recipes = parse(readFileSync(join(DIR, 'recipes.yaml'), 'utf8')) as Record<string, unknown>;
    const missing: string[] = [];
    for (const f of readdirSync(DIR).filter(n => n.endsWith('.yaml') && n !== 'recipes.yaml')) {
      for (const name of cmdRecipes(parse(readFileSync(join(DIR, f), 'utf8')))) {
        if (!Object.hasOwn(recipes, name)) missing.push(`${f}: cmd:${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
  test('the guard reads parsed YAML — a quoted key or flow map still names its cmd: recipe', () => {
    expect(cmdRecipes(parse('"recipe": cmd:missing'))).toEqual(['missing']);
    expect(cmdRecipes(parse("nodes: [{ id: a, 'recipe': 'cmd:other' }]"))).toEqual(['other']);
  });
  test.each([
    ['full', 'full', 5400],
    ['incr', 'incr', 2700],
    ['status', 'status --alert', 840],
    ['tail', 'tail', 840],
  ] as const)('the backup chain %s trigger runs its command recipe in dry run', async (trigger, args, timeoutSec) => {
    const root = mkdtempSync(join(tmpdir(), 'backup-trigger-'));
    try {
      const run = await runGraph(join(DIR, `hq-backup-chain-${trigger}.yaml`), {
        dryRun: true,
        input: { vars: { stateRoot: root, seatState: root }, window: 'test' },
        deps: { root },
      });
      expect(run.status).toBe('done');
      const node = run.nodes.find(node => node.nodeId === 'run');
      expect(node?.executed).toBe(true);
      expect(JSON.parse(String(node?.output ?? 'null'))).toMatchObject({
        outcome: 'ok',
        dryRun: true,
        timeoutSec,
        wouldRun: expect.stringContaining(`/scripts/hq-backup-chain.ts ${args}`),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
