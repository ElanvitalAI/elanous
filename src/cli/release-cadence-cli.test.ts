// release cadence ops-rules CLI — YAML-RELEASE-CADENCE-DEF ② (dry-run lists · --apply rewrites a temp copy atomically with a backup).
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerReleaseCadenceCommands, runOpsRulesCadence } from './release-cadence-cli.js';

const fixture = [
  '# OPS-RULES (fixture excerpt)',
  '- 12 (\u{1F451} 11-18 07:4x): 발행 4시간 전 «하드 예행» — 실제 release run 경로 · 드라이런으로 갈음 금지.',
  '- **일일 판 기본 시각**(판마다 scheduled.tsv 에 줄로): 01:00 트래픽 컨트롤 + VM 켜기 · 02:00 하드 예행 · 04:30 트래픽 컨트롤 · 05:15 착지 마감 · 05:30 컷·실 런 · 07:00 발행.',
  '- 11-12 07:58 \u{1F451}: 0.3.11 = 01:00 트래픽 컨트롤 · 02:00 하드 예행 · 05:30 컷 · 09:00 상한보다 해결 우선',
  '**발행 밤** 01:00 T-1h 트래픽 컨트롤 · 02:00 하드 예행 · 04:30 트래픽 컨트롤 · 05:15 착지 마감 · 05:30 컷 · 07:00 발행.',
  '- 일반 규칙은 유지한다.',
  '',
].join('\n');

const dirs: string[] = [];
function tempCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-ops-rules-'));
  dirs.push(dir);
  const file = join(dir, 'OPS-RULES.md');
  writeFileSync(file, fixture);
  return file;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  process.exitCode = 0;
});

async function runCli(args: string[]): Promise<{ out: string[]; exitCode: number }> {
  const out: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  const origLog = console.log;
  process.stdout.write = ((chunk: string) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
  console.log = (...a: unknown[]) => { out.push(a.map(String).join(' ')); };
  try {
    process.exitCode = 0;
    const program = new Command().exitOverride();
    registerReleaseCadenceCommands(program.command('release'));
    await program.parseAsync(['node', 'elanous', 'release', 'cadence', 'ops-rules', ...args]);
    return { out, exitCode: Number(process.exitCode ?? 0) };
  } finally {
    process.stdout.write = origWrite;
    console.log = origLog;
  }
}

describe('eln release cadence ops-rules', () => {
  test('dry-run lists each match (line · rule · excerpt) and never writes', async () => {
    const file = tempCopy();
    const { out, exitCode } = await runCli(['--file', file]);
    expect(exitCode).toBe(0);
    expect(out.filter(l => /^L\d+ · /.test(l)).map(l => l.split(' · ').slice(0, 2).join(' · '))).toEqual([
      'L2 · hard-rehearsal-t-minus-4h',
      'L3 · daily-default-clock-list',
      'L5 · publish-night-clock-list',
    ]);
    expect(out.at(-1)).toBe(`3 cadence prose line(s) in ${file} (dry-run · --apply to replace)`);
    expect(readFileSync(file, 'utf8')).toBe(fixture);
    expect(readdirSync(join(file, '..'))).toEqual(['OPS-RULES.md']);
  });

  test('--apply --json rewrites the temp copy atomically, keeps a backup and leaves non-cadence lines byte-identical', async () => {
    const file = tempCopy();
    const { out, exitCode } = await runCli(['--file', file, '--apply', '--json']);
    expect(exitCode).toBe(0);
    const r = JSON.parse(out.at(-1)!) as { ok: boolean; applied: boolean; replacedLines: number[]; backup: string; remaining: unknown[] };
    expect(r.ok).toBe(true);
    expect(r.applied).toBe(true);
    expect(r.replacedLines).toEqual([2, 3, 5]);
    expect(r.remaining).toEqual([]);
    expect(r.backup.startsWith(`${file}.bak-cadence-`)).toBe(true);
    expect(readFileSync(r.backup, 'utf8')).toBe(fixture);
    const files = readdirSync(join(file, '..')).sort();
    expect(files.length).toBe(2); // the file + its backup · no leftover tmp
    const before = fixture.split('\n');
    const after = readFileSync(file, 'utf8').split('\n');
    expect(after.length).toBe(before.length);
    for (const i of [0, 3, 5, 6]) expect(after[i]).toBe(before[i]!);
    expect(after[2]).toBe('- 로직(daily-default-clock-list): `graphs/policies/release-cadence.yaml` (발행 주기 정본 · 산문 시각 삭제)');

    const again = await runCli(['--file', file]);
    expect(again.out.at(-1)).toBe(`0 cadence prose line(s) in ${file} (dry-run · --apply to replace)`);
  });

  test('--apply in the test universe is refused outside the temp dir · a missing file exits 1', async () => {
    const outside = join(import.meta.dir, 'release-cadence-cli.ts');
    const before = readFileSync(outside, 'utf8');
    expect(() => runOpsRulesCadence({ file: outside, apply: true })).toThrow('refusing --apply in the test universe outside the temp dir');
    expect(readFileSync(outside, 'utf8')).toBe(before);

    const missing = await runCli(['--file', join(tmpdir(), 'cadence-ops-rules-missing', 'OPS-RULES.md'), '--json']);
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.out.at(-1)!)).toMatchObject({ ok: false });
  });
});
