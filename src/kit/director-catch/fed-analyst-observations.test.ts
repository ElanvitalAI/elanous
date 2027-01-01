import { expect, test } from 'bun:test';
import { repairCell } from './surgery.js';

test('fed-analyst repair retains the three recorded observations without inventing actions or KPI values', () => {
  const observations = [
    { at: '2026-12-29T22:38:09.067Z', actions: [], before: null, after: null, change: null },
    { at: '2026-12-29T22:52:26.506Z', actions: [], before: null, after: null, change: null },
    { at: '2026-12-29T23:17:24.237Z', actions: [], before: null, after: null, change: null },
  ];
  const cell = repairCell('auditor organ fed-analyst ineffective KPI', 'AUD', JSON.stringify(observations), [], Date.parse('2026-12-29T23:17:24.237Z'), 4, false);
  expect(cell.body).toContain('Seen: [{"at":"2026-12-29T22:38:09.067Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T22:52:26.506Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T23:17:24.237Z","actions":[],"before":null,"after":null,"change":null}]');
  expect(cell.id).toBe('HEAL-FIX-AUDITOR-ORGAN-FED-ANALYST-INEFFECTIVE-KPI-2612292317');
});
