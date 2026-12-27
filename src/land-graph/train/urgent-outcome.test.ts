import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { urgentOutcomePass } from './urgent-outcome.js';
import { Command } from 'commander';
import { registerLandTrainCommand } from '../../cli/land-train-cli.js';
import { readMustLandList } from './must-land.js';

test('must set without why preserves the legacy default and saves the ordered list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'must-legacy-'));
  const ledger = join(root, 'train.jsonl');
  const output: string[] = [];
  const before = process.exitCode;
  try {
    process.exitCode = 0;
    const land = new Command('land');
    registerLandTrainCommand(land, { paths: () => ({ stateRoot: root, ledgerFile: ledger }) as never, env: { NODE_ENV: 'test' }, print: line => output.push(line) });
    await land.parseAsync(['train', 'must', 'set', '42', '43', '--release', '0.4.27', '--by', 'OP', '--json'], { from: 'user' });
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(output[0])).toMatchObject({ ok: true, release: '0.4.27', prs: [42, 43] });
    expect(readMustLandList(root, '0.4.27')?.prs).toEqual([42, 43]);
    expect(rows(ledger)[0]).toMatchObject({ event: 'train.must-land-set', by: 'OP', why: 'release must-land order', prs: [42, 43] });
  } finally { process.exitCode = before ?? 0; rmSync(root, { recursive: true, force: true }); }
});

const at = Date.parse('2026-12-24T08:00:00Z');
const result = (body: string, ok = true) => async () => ({ ok, stdout: Buffer.from(body) });
const rows = (file: string) => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
const setup = () => { const root = mkdtempSync(join(tmpdir(), 'urgent-outcome-')); const file = join(root, 'train.jsonl');
  writeFileSync(file, JSON.stringify({ event: 'train.must-land-set', at: '2026-12-24T08:00:00Z', rev: 7, prs: [42], by: 'OP', why: 'outage', release: '0.4.27' }) + '\n'); return { root, file }; };

test('one-hour boundary, duplicate calls and concurrent workers record one outcome', async () => {
  const { root, file } = setup();
  try {
    let calls = 0;
    const view = async () => { calls++; await Bun.sleep(20); return { ok: true, stdout: Buffer.from('{"state":"closed","merged_at":"2026-12-24T09:00:00Z"}') }; };
    await urgentOutcomePass(file, at + 3599999, view);
    expect(calls).toBe(0);
    await Promise.all([urgentOutcomePass(file, at + 3600000, view), urgentOutcomePass(file, at + 3600000, view)]);
    await urgentOutcomePass(file, at + 3600001, view);
    expect(calls).toBe(1);
    expect(rows(file)[1]).toMatchObject({ pr: 42, rev: 7, by: 'OP', why: 'outage', outcome: 'landed', mergedAt: '2026-12-24T09:00:00Z' });
    expect(rows(file)).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed reads remain unknown and retry can establish a late landing', async () => {
  const { root, file } = setup();
  try {
    for (const view of [result('', false), result(''), result('{'), result('{"state":"unknown","merged_at":null}'), async () => { throw new Error('timeout'); }])
      await urgentOutcomePass(file, at + 3600000, view);
    expect(rows(file)).toHaveLength(2);
    expect(rows(file)[1]).toMatchObject({ outcome: 'unknown', by: 'OP', why: 'outage' });
    await urgentOutcomePass(file, at + 7200000, result('{"state":"closed","merged_at":"2026-12-24T09:00:01Z"}'));
    expect(rows(file)[2]).toMatchObject({ outcome: 'not-landed', mergedAt: '2026-12-24T09:00:01Z' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('torn ledger fails closed and open PR is observed not landed', async () => {
  const { root, file } = setup();
  try {
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before + '{');
    await expect(urgentOutcomePass(file, at + 3600000, result('{"state":"open","merged_at":null}'))).rejects.toThrow('Incomplete train ledger');
    writeFileSync(file, before);
    await urgentOutcomePass(file, at + 3600000, result('{"state":"open","merged_at":null}'));
    expect(rows(file)[1].outcome).toBe('not-landed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
