import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { simWorldScenarios as union } from '../elan-organ/union-live.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const MANUAL = 'docs/conductor/M5-UNION-MANUAL.md';
const SECTIONS = ['## Run it', '## Read the result', '## Recover', '## Prove it'];

/** Lints the operator manual against its sources of truth; returns problems (empty = ok). */
export function lintUnionManual(text: string, source: string, umbrella: string): string[] {
  const issues: string[] = [];
  for (const heading of SECTIONS) if (!text.includes(`\n${heading}\n`)) issues.push(`missing section ${heading}`);
  for (const link of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
    if (!existsSync(resolve(root, dirname(MANUAL), link[1]!))) issues.push(`dead link ${link[1]}`);
  }
  for (const flag of text.matchAll(/(?:^|[\s`\[])(--[a-z][a-z-]*)(?=[\s`\]]|$)/gm)) {
    if (!['--card', '--json'].includes(flag[1]!) && !source.includes(`'${flag[1]!.slice(2)}'`) && !source.includes(`${flag[1]!.slice(2)}:`)) issues.push(`unknown flag ${flag[1]}`);
  }
  if (!text.includes('union-receipts.jsonl') || !text.includes('graphs/policies/union-live.yaml')) issues.push('receipt or policy pointer missing');
  if (!umbrella.includes('M5-UNION-MANUAL.md')) issues.push('umbrella does not route to manual');
  return issues;
}

const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const inputs = () => ({ text: read(MANUAL), source: read('src/kit/elan-organ/union-live.ts'), umbrella: read('docs/conductor/M5-UNION-UMBRELLA.md') });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-DOCS-MANUAL-PROOF',
  title: 'Union manual matches its source and the union entry point still enforces the policy',
  async run(ctx) {
    const { text, source, umbrella } = inputs();
    assert.deepEqual(lintUnionManual(text, source, umbrella), []);
    ctx.recorder.event('m5.union-manual-linted', { path: MANUAL });
    return union[0]!.run(ctx);
  },
}, {
  id: 'GOAL-M5-UNION-DOCS-MANUAL-PROOF-EDGE-STALE-FLAG',
  title: 'Edge: a manual naming a flag the CLI no longer parses is rejected',
  async run(ctx) {
    const { text, source, umbrella } = inputs();
    const stale = text.replace('`--dry-run`', '`--rehearse`');
    const issues = lintUnionManual(stale, source, umbrella);
    assert.ok(issues.includes('unknown flag --rehearse'), JSON.stringify(issues));
    const staleMid = text.replace('union-live.ts --verification-profile', 'union-live.ts --verify-profile');
    const midIssues = lintUnionManual(staleMid, source, umbrella);
    assert.ok(midIssues.includes('unknown flag --verify-profile'), JSON.stringify(midIssues));
    ctx.recorder.event('m5.union-manual-rejected', { reason: 'stale-flag' });
    return { ok: true };
  },
}, {
  id: 'GOAL-M5-UNION-DOCS-MANUAL-PROOF-EDGE-DROPPED-ROUTE',
  title: 'Edge: a dropped section, dead link or umbrella route is rejected',
  async run(ctx) {
    const { text, source, umbrella } = inputs();
    const noRecover = lintUnionManual(text.replace('\n## Recover\n', '\n## Fix\n'), source, umbrella);
    assert.ok(noRecover.includes('missing section ## Recover'), JSON.stringify(noRecover));
    const dead = lintUnionManual(text.replace('union-live.yaml)', 'gone.yaml)'), source, umbrella);
    assert.ok(dead.some(issue => issue.startsWith('dead link')), JSON.stringify(dead));
    const unrouted = lintUnionManual(text, source, umbrella.replace('M5-UNION-MANUAL.md', ''));
    assert.ok(unrouted.includes('umbrella does not route to manual'), JSON.stringify(unrouted));
    ctx.recorder.event('m5.union-manual-rejected', { reason: 'dropped-route' });
    return { ok: true };
  },
}];
