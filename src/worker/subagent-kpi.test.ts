// SUBAGENT-SCALE-OUT KPI ledger fold — concurrent per session · peak · outputs/hour · a stale start not counted. Literals (규칙 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSubagentKpi, foldSubagentKpi, formatSessionKpiLine, readSubagentKpi, subagentKpiPath, type SubagentKpiRow } from './subagent-kpi.js';
import * as overflow from './subagent-overflow.js';
import * as kpi from './subagent-overflow-kpi.js';

test('overflow re-exports the same KPI recorder and remote host map', () => {
  expect(overflow.remoteTaskHosts).toBe(kpi.remoteTaskHosts);
  expect(overflow.watchSubagentKpi).toBe(kpi.watchSubagentKpi);
});

const NOW = Date.UTC(2026, 11, 3, 16, 30, 0);
const ago = (min: number): number => NOW - min * 60_000;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('fold: two sessions · running now split local/remote · peak · outputs in the 60-min window · stale start dropped', () => {
  const rows: SubagentKpiRow[] = [
    ...Array.from({ length: 14 }, (_, i): SubagentKpiRow => ({ at: ago(20), ev: 'start', session: 's1', taskId: `a${i}`, where: i < 11 ? 'local' : 'gcp4' })),
    ...Array.from({ length: 10 }, (_, i): SubagentKpiRow => ({ at: ago(5), ev: 'end', session: 's1', taskId: `a${i}`, where: 'local', ok: i !== 3 })),
    { at: ago(300), ev: 'start', session: 's1', taskId: 'dead', where: 'local' },
    { at: ago(90), ev: 'end', session: 's2', taskId: 'old', where: 'local', ok: true },
    { at: ago(2), ev: 'start', session: 's2', taskId: 'b1', where: 'gcp3' },
  ];
  const k = foldSubagentKpi(rows, NOW, 60, 120);
  expect(k).toEqual([
    { session: 's1', concurrent: 4, local: 1, remote: 3, peakConcurrent: 15, outputsInWindow: 9, outputsPerHour: 9, failedInWindow: 1 },
    { session: 's2', concurrent: 1, local: 0, remote: 1, peakConcurrent: 1, outputsInWindow: 0, outputsPerHour: 0, failedInWindow: 0 },
  ]);
  expect(formatSessionKpiLine(k[0]!)).toBe('subagents s1: 4 running (local 1 · remote 3) · peak 15 · outputs/h 9 · failed 1');
});

test('ledger: append/read round trip and bounded to the newest rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'sso-kpi-'));
  roots.push(root);
  const path = subagentKpiPath(root);
  expect(path).toBe(join(root, 'subagents', 'kpi.jsonl'));
  for (let i = 0; i < 30; i++) appendSubagentKpi(path, { at: i, ev: 'start', session: 's', taskId: `t${i}`, where: 'local' }, 5);
  const rows = readSubagentKpi(path);
  expect(rows.length).toBeLessThanOrEqual(10);
  expect(rows.at(-1)).toEqual({ at: 29, ev: 'start', session: 's', taskId: 't29', where: 'local' });
});
