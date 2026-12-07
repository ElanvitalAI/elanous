import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFrictionScene } from '../../ux-sim/sim-world/browser-world/friction-absorb.js';
import { absorbBrowserFriction } from './friction-absorb.js';

test('both ledgers produce grouped partner evidence and only recurring feature gaps become checklist drafts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-friction-test-'));
  try {
    const result = await runFrictionScene(root);
    expect(result.groups).toEqual([
      { provider: 'aside', kind: 'missing-feature', count: 3 },
      { provider: 'cloud', kind: 'overflow', count: 1 },
      { provider: 'desktop', kind: 'failure', count: 1 },
      { provider: 'desktop', kind: 'missing-feature', count: 3 },
      { provider: 'desktop', kind: 'slowness', count: 1 },
      { provider: 'ego-lite', kind: 'failure', count: 1 },
      { provider: 'ego-lite', kind: 'missing-feature', count: 3 },
      { provider: 'ego-lite', kind: 'slowness', count: 1 },
    ]);
    expect(result.prompt).toContain('ego-lite | slowness | 1');
    expect(result.prompt).toContain('cloud | overflow | 1');
    expect(result.prompt).toContain('desktop | slowness | 1');
    expect(result.prompt).not.toContain('private diagnostic');
    expect(result.report).toContain('Please review profile selection');
    expect(result.report).toContain('desktop | failure | 1');
    expect(result.report).toContain('cloud | overflow | 1');
    expect(result.report).toContain('desktop | slowness | 1');
    expect(result.drafts.map(row => row.title)).toEqual([
      'Draft: Support CLI profile selection in aside',
      'Draft: Support extension compatibility in desktop',
    ]);
    expect(result.drafts[0]?.doneCriterion).toContain('CLI profile selection on aside');
    expect(result.drafts[1]?.doneCriterion).toContain('extension compatibility on desktop');
    expect(result.rosterWritten).toBe(false);

    const again = await absorbBrowserFriction(root, async () => 'A second report.');
    expect(again.drafts.map(row => row.id)).toEqual(result.drafts.map(row => row.id));
    const checklist = readFileSync(again.draftsPath, 'utf8');
    expect(checklist.trim().split('\n')).toHaveLength(2);

    await expect(absorbBrowserFriction(root, async () => '   ')).rejects.toThrow('empty partner report');
    expect(readFileSync(again.reportPath, 'utf8')).toContain('A second report.');
    expect(readFileSync(again.draftsPath, 'utf8')).toBe(checklist);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
