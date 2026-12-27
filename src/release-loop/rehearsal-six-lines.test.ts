// DESKTOP-SIX-LINES-REAL-APP unit ratchet: the rehearsal table has six measured lines per
// system; a missing line blocks ready; a machine-less system renders «못 잼 (no-machine)»
// instead of collapsing to zero.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GRAPH_SIX_LINE_STEPS, SIX_LINES, SIX_LINE_SYSTEMS, SIX_LINES_FIRST_VERSION,
  graphSixLineReceipts, readSixLinesTable, renderSixLinesTable, sixLineReceiptPath,
  sixLinesDirFor, sixLinesReadiness, versionAtLeast, writeSixLineReceipt,
  type SixLineReceiptInput,
} from './rehearsal-six-lines.js';

function table(): { dir: string; write: (receipt: SixLineReceiptInput) => string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'six-lines-'));
  const dir = sixLinesDirFor(join(root, 'release', '0.4.26'));
  return { dir, write: receipt => writeSixLineReceipt(dir, receipt), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const receipt = (system: 'mac' | 'windows', line: string, evidence = `real-app:${system}/${line}`): SixLineReceiptInput => ({
  version: '0.4.26', system, line: line as SixLineReceiptInput['line'], at: '2026-12-24T09:00:00Z', evidence,
});

describe('the rehearsal table', () => {
  test('an absent directory is the honest empty table: every line «못 잼 (no-machine)», ready blocked', () => {
    const { dir, cleanup } = table();
    try {
      const t = readSixLinesTable(dir, '0.4.26');
      expect(t.rows).toHaveLength(2);
      for (const row of t.rows) {
        expect(row.machine).toBe(false);
        expect(row.lines.map(cell => cell.measured ? 'measured' : cell.cause)).toEqual(['no-machine', 'no-machine', 'no-machine', 'no-machine', 'no-machine', 'no-machine']);
      }
      expect(t.missing).toHaveLength(12);
      expect(t.missing).toContain('windows/uninstall');
      const rendered = renderSixLinesTable(t).join('\n');
      expect(rendered).toContain('mac | 못 잼 (no-machine)');
      expect(rendered).toContain('windows | 못 잼 (no-machine)');
      expect(rendered).toContain('system | build | sign | install | launch | update | uninstall');
      const readiness = sixLinesReadiness(dir, '0.4.26');
      expect(readiness.ready).toBe(false);
      if (readiness.ready) throw new Error('expected blocked readiness');
      expect(readiness.missing).toHaveLength(12);
    } finally { cleanup(); }
  });

  test('a system with one measured receipt is a machine system; its unmeasured lines are «못 잼 (unmeasured)», the other system stays no-machine', () => {
    const { dir, write, cleanup } = table();
    try {
      write(receipt('mac', 'build'));
      const t = readSixLinesTable(dir, '0.4.26');
      const mac = t.rows.find(row => row.system === 'mac')!;
      const windows = t.rows.find(row => row.system === 'windows')!;
      expect(mac.machine).toBe(true);
      expect(mac.lines[0].measured).toBe(true);
      expect(mac.lines[1].measured ? 'measured' : mac.lines[1].cause).toBe('unmeasured');
      expect(windows.machine).toBe(false);
      expect(windows.lines[0].measured ? 'measured' : windows.lines[0].cause).toBe('no-machine');
      expect(t.missing).toHaveLength(11);
      const rendered = renderSixLinesTable(t).join('\n');
      expect(rendered).toContain('mac | measured | 못 잼 (unmeasured)');
    } finally { cleanup(); }
  });

  test('an invalid receipt is invalid, not silently no-machine, and does not count as a machine', () => {
    const { dir, write, cleanup } = table();
    try {
      write(receipt('mac', 'build'));
      writeFileSync(sixLineReceiptPath(dir, 'mac', 'sign'), 'not json at all\n');
      const t = readSixLinesTable(dir, '0.4.26');
      const mac = t.rows.find(row => row.system === 'mac')!;
      expect(mac.machine).toBe(true); // the build receipt still makes it a machine system
      const sign = mac.lines.find(cell => cell.line === 'sign')!;
      expect(sign.measured ? 'measured' : sign.cause).toBe('invalid-receipt');
      expect(sign.measured).toBe(false);
      const readiness = sixLinesReadiness(dir, '0.4.26');
      expect(readiness.ready).toBe(false);
      if (readiness.ready) throw new Error('expected blocked readiness');
      expect(readiness.missing).toContain('mac/sign');
    } finally { cleanup(); }
  });

  test('all twelve measured lines make the table ready', () => {
    const { dir, write, cleanup } = table();
    try {
      for (const system of SIX_LINE_SYSTEMS) for (const line of SIX_LINES) write(receipt(system, line));
      const readiness = sixLinesReadiness(dir, '0.4.26');
      expect(readiness.ready).toBe(true);
      expect(readiness.table.missing).toEqual([]);
      expect(renderSixLinesTable(readiness.table).join('\n')).toContain('mac | measured | measured | measured | measured | measured | measured');
      expect(readiness.table.rows.every(row => row.machine)).toBe(true);
    } finally { cleanup(); }
  });

  test('a receipt for another version is not this table\'s measurement', () => {
    const { dir, write, cleanup } = table();
    try {
      write({ ...receipt('mac', 'build'), version: '0.4.25' });
      const t = readSixLinesTable(dir, '0.4.26');
      const mac = t.rows.find(row => row.system === 'mac')!;
      // The receipt exists but does not validate against this table — invalid, never silently no-machine,
      // and never a measurement this release can claim readiness from.
      expect(mac.machine).toBe(false);
      expect(mac.lines[0].measured).toBe(false);
      expect(mac.lines[0].measured ? 'measured' : mac.lines[0].cause).toBe('invalid-receipt');
      expect(t.missing).toContain('mac/build');
      expect(sixLinesReadiness(dir, '0.4.26').ready).toBe(false);
    } finally { cleanup(); }
  });
});

describe('writeSixLineReceipt strictness', () => {
  test('rejects malformed receipts before writing anything', () => {
    const { dir, cleanup } = table();
    try {
      expect(() => writeSixLineReceipt(dir, { ...receipt('mac', 'build'), version: '0.4' })).toThrow();
      expect(() => writeSixLineReceipt(dir, { ...receipt('mac', 'build'), system: 'linux' as 'mac' })).toThrow();
      expect(() => writeSixLineReceipt(dir, { ...receipt('mac', 'build'), line: 'deploy' as 'build' })).toThrow();
      expect(() => writeSixLineReceipt(dir, { ...receipt('mac', 'build'), at: 'yesterday' })).toThrow();
      expect(() => writeSixLineReceipt(dir, { ...receipt('mac', 'build'), evidence: '   ' })).toThrow();
      expect(existsSync(sixLineReceiptPath(dir, 'mac', 'build'))).toBe(false);
    } finally { cleanup(); }
  });

  test('writes atomically with schemaVersion 1 and no temp residue', () => {
    const { dir, write, cleanup } = table();
    try {
      const path = write(receipt('mac', 'sign'));
      expect(existsSync(path)).toBe(true);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ schemaVersion: 1, version: '0.4.26', system: 'mac', line: 'sign' });
      expect(readdirTempCount(dir)).toBe(0);
    } finally { cleanup(); }
  });
});

function readdirTempCount(dir: string): number {
  return readdirSync(dir).filter(name => name.endsWith('.tmp')).length;
}

describe('versionAtLeast gates the six-lines table at ' + SIX_LINES_FIRST_VERSION, () => {
  test('0.4.25 and earlier releases are not gated', () => {
    expect(versionAtLeast('0.4.25', SIX_LINES_FIRST_VERSION)).toBe(false);
    expect(versionAtLeast('0.3.29', SIX_LINES_FIRST_VERSION)).toBe(false);
    expect(versionAtLeast('0.2.6', SIX_LINES_FIRST_VERSION)).toBe(false);
  });
  test('0.4.26 and later releases are gated', () => {
    expect(versionAtLeast('0.4.26', SIX_LINES_FIRST_VERSION)).toBe(true);
    expect(versionAtLeast('0.4.27', SIX_LINES_FIRST_VERSION)).toBe(true);
    expect(versionAtLeast('0.5.0', SIX_LINES_FIRST_VERSION)).toBe(true);
    expect(versionAtLeast('1.0.0', SIX_LINES_FIRST_VERSION)).toBe(true);
  });
});

describe('graphSixLineReceipts', () => {
  test('only steps that ran to done with exit 0 count as measured lines', () => {
    const receipts = graphSixLineReceipts({
      'desktop-build': { status: 'done', exit: 0 },
      'mac-sign-check': { status: 'done', exit: 0 },
      'desktop-win-sign': { status: 'done', exit: 1 },
    }, '0.4.26', '2026-12-24T09:00:00Z');
    const keys = receipts.map(record => `${record.system}/${record.line}`);
    expect(keys).toEqual(['mac/build', 'mac/sign', 'windows/build']);
    expect(receipts.every(record => record.evidence.startsWith('rehearsal-graph:'))).toBe(true);
  });

  test('absent or not-done steps produce no receipts, and the mapping covers mac and windows build and sign', () => {
    expect(graphSixLineReceipts({}, '0.4.26', 'now')).toEqual([]);
    expect(graphSixLineReceipts({ 'desktop-build': { status: 'running' } }, '0.4.26', 'now')).toEqual([]);
    expect(GRAPH_SIX_LINE_STEPS.map(step => `${step.system}/${step.line}`).sort()).toEqual(['mac/build', 'mac/sign', 'windows/build', 'windows/sign']);
  });
});
