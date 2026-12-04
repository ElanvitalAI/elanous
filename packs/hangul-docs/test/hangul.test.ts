// hangul-docs pack — end-to-end checks of scripts/hangul.mjs through its JSON command line.
// The offline block always runs. The end-to-end block installs the pinned kordoc (+ @rhwp/core) from npm into
// HANGUL_DOCS_DEPS_DIR or ~/.cache/elanous/hangul-docs, so it runs only with HANGUL_DOCS_LIVE=1 (network + npm).
// Optional: HANGUL_DOCS_SAMPLES_DIR=<folder of public .hwp/.hwpx files> also reads and converts real documents
// (see test/SAMPLES.md for the public government files used when this pack was built).
import { describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve(import.meta.dir, '../scripts/hangul.mjs');
const work = mkdtempSync(join(tmpdir(), 'hangul-docs-'));
const SLOW = 180_000;

type Json = Record<string, any>;
function run(...args: string[]): { status: number | null; body: Json } {
  return runWith({}, ...args);
}
function runWith(env: Record<string, string>, ...args: string[]): { status: number | null; body: Json } {
  const result = spawnSync('node', [script, ...args], { encoding: 'utf8', cwd: work, timeout: SLOW, env: { ...process.env, ...env } });
  const line = result.stdout.trim().split('\n').pop() ?? '';
  let body: Json;
  try { body = JSON.parse(line); } catch { throw new Error(`not JSON (status ${result.status}): ${result.stdout}\n${result.stderr}`); }
  return { status: result.status, body };
}
const at = (name: string) => join(work, name);
// The 공문 generator keeps dates together with no-break spaces; HWP 5 stores them as U+00A0.
const plain = (cells: string[][]) => cells.map((row) => row.map((cell) => cell.replace(/\u00a0/g, ' ')));

const REPORT = `# 2027년 AI 실무 교육 운영 계획

## 추진 배경

- 생성형 AI 도구 활용 수요 증가
- 부서별 문서 작성 시간 단축 필요

## 교육 일정

| 구분 | 일자 | 대상 | 인원 |
| --- | --- | --- | --- |
| 기초 | 2027. 1. 4. | 전 직원 | 40 |
| 심화 | 2027. 1. 11. | 기획·디자인 | 15 |

## 기대 효과

보고서 초안 작성 시간을 **30%** 줄인다.
`;
const SCHEDULE = [['구분', '일자', '대상', '인원'], ['기초', '2027. 1. 4.', '전 직원', '40'], ['심화', '2027. 1. 11.', '기획·디자인', '15']];

const FORM = `# 교육 참가 신청서

| 성명 |  | 소속 |  |
| --- | --- | --- | --- |
| 연락처 |  | 신청일 |  |

신청자: {{신청자}}
`;

describe('hangul-docs — offline', () => {
  test('usage errors are JSON', () => {
    expect(run('frob').body).toMatchObject({ ok: false });
    expect(run('read', at('missing.hwp')).body.error).toContain('not found');
  });

  test('a missing dependency with HANGUL_DOCS_NO_INSTALL=1 is a JSON error with exit code 2 and installs nothing', () => {
    const empty = mkdtempSync(join(tmpdir(), 'hangul-docs-deps-'));
    writeFileSync(at('offline.md'), '# 제목\n\n본문\n');
    const result = runWith({ HANGUL_DOCS_DEPS_DIR: empty, HANGUL_DOCS_NO_INSTALL: '1' }, 'create', at('offline.md'), '-o', at('offline.hwpx'));
    expect(result.status).toBe(2);
    expect(result.body.ok).toBe(false);
    expect(result.body.error).toContain('kordoc@4.25.41');
    expect(readdirSync(empty)).toEqual([]);
    expect(existsSync(at('offline.hwpx'))).toBe(false);
  });
});

describe.skipIf(process.env.HANGUL_DOCS_LIVE !== '1')('hangul-docs — end to end (HANGUL_DOCS_LIVE=1)', () => {
  test('dependencies install at the pinned versions', () => {
    const deps = run('deps', '--hwp');
    expect(deps.body).toMatchObject({ ok: true, kordoc: '4.25.41', rhwp: '0.9.1' });
  }, SLOW);

  test('Markdown → HWPX (report preset) → read back: headings and the table survive', () => {
    writeFileSync(at('report.md'), REPORT);
    const created = run('create', at('report.md'), '-o', at('report.hwpx'), '--preset', 'report');
    expect(created.status).toBe(0);
    expect(created.body).toMatchObject({ ok: true, format: 'hwpx', preset: 'report', check: { readable: true, tables: 1 } });
    expect(readFileSync(at('report.hwpx')).subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
    const read = run('read', at('report.hwpx'));
    expect(read.body.ok).toBe(true);
    expect(read.body.format).toBe('hwpx');
    expect(read.body.markdown).toContain('2027년 AI 실무 교육 운영 계획');
    expect(read.body.markdown).toContain('보고서 초안 작성 시간을');
    expect(read.body.tables).toHaveLength(1);
    expect(read.body.tables[0].cells).toEqual(SCHEDULE);
    expect(read.body.tables[0].csv.split('\n')[1]).toBe('기초,2027. 1. 4.,전 직원,40');
  }, SLOW);

  test('every preset produces a readable document; Korean preset names are accepted', () => {
    for (const preset of ['official', 'plan', 'notice', 'minutes', 'gaejosik', 'press', '보고서']) {
      const out = at(`preset-${preset}.hwpx`);
      const created = run('create', at('report.md'), '-o', out, '--preset', preset, '--org', '예시기획', '--date', '2026. 12. 4.');
      expect(created.body.ok).toBe(true);
      expect(created.body.check.tables).toBeGreaterThanOrEqual(1);
    }
    expect(run('create', at('report.md'), '-o', at('bad.hwpx'), '--preset', 'nope').body.error).toContain('unknown preset');
  }, SLOW);

  test('Markdown → binary HWP 5 (rhwp) reads back with the same table', () => {
    const created = run('create', at('report.md'), '-o', at('report.hwp'), '--preset', 'report');
    expect(created.body).toMatchObject({ ok: true, format: 'hwp' });
    expect(readFileSync(at('report.hwp')).subarray(0, 4).toString('hex')).toBe('d0cf11e0');
    const read = run('read', at('report.hwp'));
    expect(read.body.format).toBe('hwp');
    expect(plain(read.body.tables[0].cells)).toEqual(SCHEDULE);
  }, SLOW);

  test('JSON blocks → HWPX, including an escaped pipe in a cell', () => {
    writeFileSync(at('doc.json'), JSON.stringify({ title: 'JSON 보고', preset: 'report', blocks: [
      { heading: '개요', level: 2 }, { paragraph: '본문입니다.' }, { list: ['가', '나'] },
      { table: { header: ['항목', '값'], rows: [['a|b', '1']] } },
    ] }));
    expect(run('create', at('doc.json'), '-o', at('doc.hwpx')).body.ok).toBe(true);
    expect(run('read', at('doc.hwpx')).body.tables[0].cells).toEqual([['항목', '값'], ['a|b', '1']]);
  }, SLOW);

  test('outputs never overwrite: an existing file and the input itself are refused', () => {
    expect(run('create', at('report.md'), '-o', at('report.hwpx')).body.error).toContain('already exists');
    expect(run('convert', at('report.hwp'), '-o', at('report.hwp')).body.ok).toBe(false);
  }, SLOW);

  test('fields → fill keeps the form and fills label cells and {{placeholders}}; HWP output too', () => {
    writeFileSync(at('form.md'), FORM);
    expect(run('create', at('form.md'), '-o', at('form.hwpx'), '--preset', 'official').body.ok).toBe(true);
    const fields = run('fields', at('form.hwpx'));
    expect(fields.body.ok).toBe(true);
    expect(fields.body.fields.map((f: Json) => f.label)).toEqual(expect.arrayContaining(['성명', '연락처']));
    expect(fields.body.placeholders).toEqual(['신청자']);
    const values = { 성명: '홍길동', 소속: '예시기획 기획팀', 연락처: 'hong@example.com', 신청일: { value: '20261204', format: 'yyyy. mm. dd.' }, 신청자: '홍길동' };
    writeFileSync(at('values.json'), JSON.stringify(values));
    const before = readFileSync(at('form.hwpx'));
    const filled = run('fill', at('form.hwpx'), '--fields', at('values.json'), '-o', at('form-filled.hwpx'));
    expect(filled.body).toMatchObject({ ok: true, unmatched: [] });
    expect(filled.body.filled).toHaveLength(5);
    expect(readFileSync(at('form.hwpx')).equals(before)).toBe(true);
    const read = run('read', at('form-filled.hwpx'));
    expect(read.body.tables[0].cells).toEqual([['성명', '홍길동', '소속', '예시기획 기획팀'], ['연락처', 'hong@example.com', '신청일', '2026. 12. 04.']]);
    expect(read.body.markdown).toContain('신청자: 홍길동');
    const hwp = run('fill', at('form.hwpx'), '--fields', at('values.json'), '-o', at('form-filled.hwp'));
    expect(hwp.body.ok).toBe(true);
    expect(run('read', at('form-filled.hwp')).body.tables[0].cells[0]).toEqual(['성명', '홍길동', '소속', '예시기획 기획팀']);
  }, SLOW);

  test('fill on a binary HWP form converts through HWPX; no match fails without writing', () => {
    expect(run('create', at('form.md'), '-o', at('form-blank.hwp'), '--preset', 'official').body.ok).toBe(true);
    const filled = run('fill', at('form-blank.hwp'), '--fields', at('values.json'), '-o', at('from-hwp.hwpx'));
    expect(filled.body).toMatchObject({ ok: true, convertedFrom: 'hwp', unmatched: [] });
    writeFileSync(at('bad.json'), JSON.stringify({ 없는칸: 'x' }));
    const none = run('fill', at('form.hwpx'), '--fields', at('bad.json'), '-o', at('none.hwpx'));
    expect(none.body.ok).toBe(false);
    expect(existsSync(at('none.hwpx'))).toBe(false);
  }, SLOW);

  test('--require-unique refuses a label that appears twice', () => {
    writeFileSync(at('dup.md'), '# 명단\n\n| 성명 |  |\n| --- | --- |\n| 성명 |  |\n');
    expect(run('create', at('dup.md'), '-o', at('dup.hwpx'), '--preset', 'official').body.ok).toBe(true);
    writeFileSync(at('dup.json'), JSON.stringify({ 성명: '홍길동' }));
    const guarded = run('fill', at('dup.hwpx'), '--fields', at('dup.json'), '-o', at('dup-out.hwpx'), '--require-unique');
    expect(guarded.body.ok).toBe(false);
    expect(guarded.body.error).toContain('성명');
  }, SLOW);

  test('convert HWP → HWPX → HWP keeps the table; a mislabelled extension is detected from the bytes', () => {
    const toHwpx = run('convert', at('report.hwp'), '-o', at('report-conv.hwpx'));
    expect(toHwpx.body).toMatchObject({ ok: true, from: 'hwp', to: 'hwpx', check: { tables: 1 } });
    expect(plain(run('read', at('report-conv.hwpx')).body.tables[0].cells)).toEqual(SCHEDULE);
    const back = run('convert', at('report-conv.hwpx'), '-o', at('report-back.hwp'));
    expect(back.body).toMatchObject({ ok: true, from: 'hwpx', to: 'hwp' });
    copyFileSync(at('report.hwp'), at('really-hwp.hwpx'));
    const misnamed = run('read', at('really-hwp.hwpx'));
    expect(misnamed.body.format).toBe('hwp');
    expect(misnamed.body.warnings.join(' ')).toContain('binary HWP');
  }, SLOW);

  const samples = process.env.HANGUL_DOCS_SAMPLES_DIR;
  test.skipIf(!samples)('public sample documents read, and HWP → HWPX conversion keeps every table', () => {
    const files = readdirSync(samples!).filter((f) => ['.hwp', '.hwpx'].includes(extname(f).toLowerCase()));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const read = run('read', join(samples!, file));
      expect(read.body.ok).toBe(true);
      expect(read.body.markdown.length).toBeGreaterThan(200);
      if (read.body.format !== 'hwp') continue;
      const out = at(`${file}.converted.hwpx`);
      expect(run('convert', join(samples!, file), '-o', out).body.ok).toBe(true);
      const again = run('read', out);
      expect(again.body.tables.map((t: Json) => t.cells)).toEqual(read.body.tables.map((t: Json) => t.cells));
    }
  }, SLOW * 3);
});
