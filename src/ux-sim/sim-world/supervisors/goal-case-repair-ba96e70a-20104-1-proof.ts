// All-skipped repaired test stays open as unmeasured with its early skip reason preserved.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRows, rowContinuation } from '../../../worker/open-rows.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-BA96E70A-20104-1-PROOF',
    title: 'All-skipped test stays open as unmeasured with skip reason',
    async run(ctx) {
      const root = ctx.universeRoot;
      mkdirSync(join(root, 'proprietary/members/pg'), { recursive: true });
      writeFileSync(join(root, 'proprietary/members/pg/keys-devices.test.ts'), '');
      const goal = '\nThe worker runs this test on main before you start: proprietary/members/pg/keys-devices.test.ts · CASE-REPAIR-BA96E70A-20104-1\n';
      const skippedOut = [
        'proprietary/members/pg/keys-devices.test.ts:',
        'not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)',
        '(skip) not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL) — registers a key',
        '(skip) lists keys',
        '(skip) revokes a key',
        '(skip) binds a device',
        '(skip) lists devices',
        '(skip) removes a device',
        '(skip) rejects expired key',
        '',
        ' 0 pass',
        ' 7 skip',
        ' 0 fail',
        'Ran 7 tests across 1 file. [529.00ms]',
      ].join('\n');
      const skippedRows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal, run: async () => ({ code: 0, out: skippedOut }) });
      const decide = rowContinuation('CASE-REPAIR-BA96E70A-20104-1', async () => { throw new Error('must not ask doctor for unmeasured row'); }, 2);
      const decision = await decide(skippedRows);
      const passRows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal, run: async () => ({ code: 0, out: ' 7 pass\n 0 fail\nRan 7 tests across 1 file. [120.00ms]' }) });
      const failRows = await openRows({ goal, checkout: root, reply: '', signal: new AbortController().signal, run: async () => ({ code: 1, out: '(fail) registers a key [12.00ms]\n 6 pass\n 1 fail\nRan 7 tests across 1 file. [150.00ms]' }) });

      const row = skippedRows[0];
      const checks = {
        c1_open_unmeasured: skippedRows.length === 1 && row?.unmeasured === true && row.reason.startsWith('unmeasured proprietary/members/pg/keys-devices.test.ts:'),
        w1_reason_preserved: !!row?.reason.includes('not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)') && !row.reason.startsWith('red ') && !row.reason.includes('(fail)'),
        w1_continuation_unmeasured: decision.kind === 'done' && !!decision.unmeasured?.includes('not measured here: MEMBER_DB_TEST_URL is empty (PostgreSQL)'),
        w2_pass_accepted: passRows.length === 0,
        w3_fail_red: failRows.length === 1 && !failRows[0]?.unmeasured && !!failRows[0]?.reason.startsWith('red proprietary/members/pg/keys-devices.test.ts:'),
      };
      ctx.recorder.event('open-rows-all-skipped', { checks, reason: row?.reason, decision });
      return Object.values(checks).every(Boolean)
        ? { ok: true }
        : { ok: false, reason: 'All-skipped test handling mismatch', diff: JSON.stringify({ checks, reason: row?.reason, decision }) };
    },
  },
];
