// DESIGN-ORGAN-BOUNDARY: the real design organ YAML through runGraph's organ-unit
// interpreter and organTick; only the brain/door and publication transport are simulated.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { organBoundaryExit, organBoundaryOf } from '../../../kit/elan-organ/boundary.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOneLineToLink } from './design-one-line-to-link.js';

setDefaultTimeout(60_000);
const root = mkdtempSync(join(tmpdir(), 'design-boundary-proof-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('documents actual first-match exit for zero done and zero left', () => {
  const yaml = readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/_organs/elanous-design/organ.yaml'), 'utf8');
  const parsed = organBoundaryOf(yaml);
  expect(parsed.errors).toEqual([]);
  const note = { unitsDone: [], unitsLeft: [] };
  // Both done and failed predicates match; declared order currently picks done.
  expect(organBoundaryExit(parsed.boundary!, note)).toBe('done');
  expect(organBoundaryExit(parsed.boundary!, null)).toBe('failed');
});

for (const seed of [1, 2, 3, 4, 5]) {
  test(`real design organ boundary, seed ${seed}`, async () => {
    const pick = seed % 2 ? 'A' : 'B';
    const happy = await runOneLineToLink({ root: join(root, `${seed}-happy`), seed, pick });
    expect(happy.weave.status).toBe('done');
    expect(happy.weave.path).toEqual(['drafts', 'compare', 'show-cards', 'pick', `apply-${pick.toLowerCase()}`, 'done']);
    expect(happy.weave.unitCalls).toHaveLength(1);
    expect(happy.weave.unitCalls![0]!.exit).toBe('done');
    expect([...happy.drafts.keys()].sort()).toEqual(['A', 'B']);
    expect([...happy.drafts.values()].map(d => d.unit).sort()).toEqual(['draft-a', 'draft-b']);
    expect(happy.costRows).toBe(2);
    expect(happy.shown).toHaveLength(1);
    expect(happy.applyCalls).toBe(1);
    expect(happy.cssAfter).toContain(`--accent: ${happy.drafts.get(pick)!.accent}`);
    expect(happy.deployedCss).toBe(happy.cssAfter);
    expect(happy.links).toHaveLength(1);

    const failed = await runOneLineToLink({ root: join(root, `${seed}-failure`), seed, providerFails: true });
    expect(failed.weave.status).toBe('awaiting-approval');
    expect(failed.weave.path.at(-1)).toBe('needs-human');
    expect(failed.weave.unitCalls![0]!.exit).toBe('needs-human');
    expect(failed.applyCalls).toBe(0);
    expect(failed.shown).toHaveLength(0);
    expect(failed.links).toHaveLength(0);

    const empty = await runOneLineToLink({ root: join(root, `${seed}-empty`), seed, emptyPackage: true });
    expect(empty.drafts.size).toBe(0);
    expect(empty.applyCalls).toBe(0);
    expect(empty.links).toHaveLength(0);
  });
}
