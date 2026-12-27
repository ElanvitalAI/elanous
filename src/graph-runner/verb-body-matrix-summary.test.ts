import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGraphCommands } from './graph-cli.js';
import { readPublishedVerbMatrixSummary, readVerbMatrixSummary, refreshVerbMatrixSummary } from './verb-body-matrix-summary.js';

test('missing summary starts a real refresh and subsequent reads retain it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-summary-child-'));
  try {
    expect(readVerbMatrixSummary(root)).toBeUndefined();
    let result = readPublishedVerbMatrixSummary(root);
    const deadline = Date.now() + 15_000;
    while (!result && Date.now() < deadline) {
      await Bun.sleep(100);
      result = readPublishedVerbMatrixSummary(root);
    }
    expect(result?.standard.cells.length).toBe(42);
    expect(readVerbMatrixSummary(root)).toEqual(result);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);

test('CLI reports pending then serves the real background refresh as JSON', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-summary-cli-'));
  const previousExitCode = process.exitCode;
  try {
    let output = '';
    const program = new Command();
    program.configureOutput({ writeOut: text => { output += text; } });
    registerGraphCommands(program, { root });
    await program.parseAsync(['graph', 'verb-matrix', '--json'], { from: 'user' });
    expect(JSON.parse(output)).toEqual({ status: 'pending', generatedAt: null });
    expect(process.exitCode).toBe(1);
    const deadline = Date.now() + 15_000;
    while (!readPublishedVerbMatrixSummary(root) && Date.now() < deadline) await Bun.sleep(100);
    expect(readPublishedVerbMatrixSummary(root)).toBeDefined();
    output = '';
    process.exitCode = 0;
    await program.parseAsync(['graph', 'verb-matrix', '--json'], { from: 'user' });
    const result = JSON.parse(output);
    expect(result.cells.length).toBe(42);
    expect(result.unreadable).toBe(0);
    expect(process.exitCode).toBe(0);
  } finally {
    process.exitCode = previousExitCode ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('summary is retained, dated, atomic, isolated per root, and rejects damaged snapshots', () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-summary-'));
  const other = mkdtempSync(join(tmpdir(), 'verb-summary-other-'));
  try {
    expect(readPublishedVerbMatrixSummary(root)).toBeUndefined();
    refreshVerbMatrixSummary(root);
    const first = readPublishedVerbMatrixSummary(root)!;
    expect(Number.isFinite(Date.parse(first.generatedAt))).toBe(true);
    expect(first.standard.cells.length).toBe(42);
    expect(first.byBody.cells.length).toBe(35);
    expect(first.standard.unreadable).toBe(0);
    expect(readPublishedVerbMatrixSummary(other)).toBeUndefined();
    const file = join(root, '.verb-matrix-summary.json');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file + '.interrupted.tmp', '{');
    expect(readPublishedVerbMatrixSummary(root)).toEqual(first);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(original), digest: '0'.repeat(64) }));
    expect(readPublishedVerbMatrixSummary(root)).toBeUndefined();
    writeFileSync(file, original.slice(0, -5));
    expect(readPublishedVerbMatrixSummary(root)).toBeUndefined();
    refreshVerbMatrixSummary(root);
    expect(readPublishedVerbMatrixSummary(root)?.standard.unreadable).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});

test('legacy runs route answers on its first call with an existing ledger and no summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-summary-upgrade-'));
  const previousExitCode = process.exitCode;
  try {
    mkdirSync(join(root, 'graph-runs', 'verb-watch'), { recursive: true });
    writeFileSync(join(root, 'graph-runs', 'verb-watch', 'broken.json'), '{');
    let output = '';
    const program = new Command();
    program.configureOutput({ writeOut: text => { output += text; } });
    registerGraphCommands(program, { root });
    process.exitCode = 0;
    await program.parseAsync(['graph', 'runs', 'verb-matrix', '--json'], { from: 'user' });
    const result = JSON.parse(output);
    expect(result.cells.length).toBe(42);
    expect(result.unreadable).toBe(1);
    expect(process.exitCode).toBe(0);
  } finally {
    process.exitCode = previousExitCode ?? 0;
    rmSync(root, { recursive: true, force: true });
  }
});

test('refresh retains matrix generation time while advancing its freshness check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'verb-summary-refresh-age-'));
  try {
    refreshVerbMatrixSummary(root);
    const first = readPublishedVerbMatrixSummary(root)!;
    await Bun.sleep(30);
    refreshVerbMatrixSummary(root);
    const second = readPublishedVerbMatrixSummary(root)!;
    expect(second.generatedAt).toBe(first.generatedAt);
    expect(Date.parse(second.refreshedAt!)).toBeGreaterThan(Date.parse(first.refreshedAt!));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
