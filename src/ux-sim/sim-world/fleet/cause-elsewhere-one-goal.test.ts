import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { causeElsewhere, causeId, guardedFile } from '../../../kit/fleet-conductor/cause-elsewhere.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cause-elsewhere-one-goal.js';

test('repairs that name a file outside their pull requests share one goal and wait for it', async () => {
  const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'cause-elsewhere-')));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, random: Math.random, recorder: { event: (_: string, data: unknown) => events.push(data), step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('only a file of the repository with a reason is a cause', () => {
  expect(causeElsewhere('CHILD_RESULT LAND-REPAIR-1 pr=1 head=abc tests=1/0 cause elsewhere: src/a/b.ts, the mock leaks into the next file')).toEqual({ file: 'src/a/b.ts', why: 'the mock leaks into the next file' });
  expect(causeElsewhere('done\\ncause elsewhere: `src/a/[id]/b.tsx`, wrong order\\nCHILD_RESULT X pr=1')).toEqual({ file: 'src/a/[id]/b.tsx', why: 'wrong order' });
  for (const text of ['cause elsewhere: <file>, <why>', 'cause elsewhere: ../../etc/passwd, x', 'cause elsewhere: src/a.ts', 'the cause is elsewhere', 'cause elsewhere: /etc/passwd, x']) expect(causeElsewhere(text), text).toBeNull();
  expect(causeId('src/a.ts')).not.toBe(causeId('src/b.ts'));
  expect(causeId('src/a.ts', 2)).toBe(`${causeId('src/a.ts')}-2`);
});

test('secrets, permissions, money, deletion and customers\' data are for a hand', () => {
  for (const file of ['src/secret/store.ts', 'src/org/permissions/table.ts', 'src/kit/spend/ledger.ts', 'src/billing/plan.ts', 'src/retention/run.ts', 'src/disk-steward/clean.ts', 'src/crm/customers/list.ts']) expect(guardedFile(file), file).toBeString();
  for (const file of ['src/browser-world/labels.ts', 'src/skills/overflow.test.ts', 'src/billing/plan.test.ts']) expect(guardedFile(file), file).toBeNull();
});
