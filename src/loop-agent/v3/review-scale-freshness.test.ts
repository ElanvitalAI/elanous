import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentDir } from './agent-yaml.js';
import { listedRow } from './listed.js';

test('stale review scale KPI is unknown with age, not a violation', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-scale-'));
  try {
    const home = join(root, 'loop-agents/review-loop'); mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at: '2026-12-06T18:36:00Z', successRatio: 0 }));
    const c = lintAgentDir('graphs/loop-agents/review-loop', { triggersDir: 'graphs/triggers' }).compiled!;
    const row = listedRow(c, root, 'OP', Date.parse('2026-12-14T18:36:00Z'));
    const k = row.kpis.find(k => k.name === 'review_capsule_success_ratio')!;
    expect(k.value).toBeNull(); expect(k.ok).toBeNull(); expect(k.line).toContain('11520m');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
