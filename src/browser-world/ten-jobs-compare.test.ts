import { expect, test } from 'bun:test';
import { compareTenJobsBesideAside } from './ten-jobs-compare.js';

test('shows Elanous and Aside side by side with data for both bodies', () => {
  const report = compareTenJobsBesideAside({
    rows: [
      { job: 'job1', title: '1. Signed-in summary', elanous: { ok: true, ms: 42 }, aside: { ok: true, ms: 38 } },
      { job: 'job2', title: '2. Download table', elanous: { ok: false, ms: 120, detail: 'timeout' }, aside: { ok: true, ms: 55 } },
    ],
  });

  expect(report.bodies).toEqual(['Elanous', 'Aside']);
  expect(report.table).toContain('| Job | Elanous | Aside |');
  expect(report.table).toContain('| 1. Signed-in summary | pass (42 ms) | pass (38 ms) |');
  expect(report.table).toContain('| 2. Download table | fail (120 ms) · timeout | pass (55 ms) |');
  expect(report.summary.elanous.text).toBe('Elanous: 1/2 passed');
  expect(report.summary.aside.text).toBe('Aside: 2/2 passed');
});

test('says not measured for a missing body while keeping the available body visible', () => {
  const onlyElanous = compareTenJobsBesideAside({
    rows: [
      { job: 'job1', title: '1. Signed-in summary', elanous: { ok: true, ms: 42 }, aside: null },
      { job: 'job2', title: '2. Download table', elanous: { ok: true, ms: 88 } },
    ],
  });
  expect(onlyElanous.table).toContain('| 1. Signed-in summary | pass (42 ms) | not measured |');
  expect(onlyElanous.table).toContain('| 2. Download table | pass (88 ms) | not measured |');
  expect(onlyElanous.summary.elanous.text).toBe('Elanous: 2/2 passed');
  expect(onlyElanous.summary.aside.text).toBe('Aside: not measured (0/2)');

  const onlyAside = compareTenJobsBesideAside({
    rows: [
      { job: 'job1', title: '1. Signed-in summary', aside: { ok: true, ms: 38 } },
      { job: 'job2', title: '2. Download table', elanous: null, aside: { ok: false, detail: 'blocked' } },
    ],
  });
  expect(onlyAside.table).toContain('| 1. Signed-in summary | not measured | pass (38 ms) |');
  expect(onlyAside.table).toContain('| 2. Download table | not measured | fail · blocked |');
  expect(onlyAside.summary.elanous.text).toBe('Elanous: not measured (0/2)');
  expect(onlyAside.summary.aside.text).toBe('Aside: 1/2 passed');
});

test('handles mixed missing cells, zero ms, empty rows, and rejects malformed input', () => {
  const mixed = compareTenJobsBesideAside({
    rows: [
      { job: 'j1|a', elanous: { ok: true, ms: 0 }, aside: null },
      { job: 'j2', elanous: null, aside: null },
    ],
  });
  expect(mixed.table).toContain('| j1\\|a | pass (0 ms) | not measured |');
  expect(mixed.table).toContain('| j2 | not measured | not measured |');
  expect(mixed.summary.elanous.text).toBe('Elanous: 1/1 passed (1 not measured)');
  expect(mixed.summary.aside.text).toBe('Aside: not measured (0/2)');

  const empty = compareTenJobsBesideAside({ rows: [] });
  expect(empty.summary.totalJobs).toBe(0);
  expect(empty.summary.elanous.text).toBe('Elanous: not measured (0/0)');
  expect(empty.summary.aside.text).toBe('Aside: not measured (0/0)');

  expect(() => compareTenJobsBesideAside(null)).toThrow();
  expect(() => compareTenJobsBesideAside({ rows: [{ job: '' }] })).toThrow();
  expect(() => compareTenJobsBesideAside({ rows: [{ job: 'a' }, { job: 'a' }] })).toThrow();
  expect(() => compareTenJobsBesideAside({ rows: [{ job: 'a', elanous: { ok: 'yes' } }] })).toThrow();
  expect(() => compareTenJobsBesideAside({ rows: [{ job: 'a', aside: { ok: true, ms: -1 } }] })).toThrow();
});
