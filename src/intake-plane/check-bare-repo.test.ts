import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveIntakeCheckTarget } from '../cli/intake-cli.js';
import { runGitCommand } from '../git-fs/runner.js';
import { INTAKE_PROMISE_SOURCES, runIntakeCheck } from './check.js';

setDefaultTimeout(60_000);

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'intake-check-bare-')); dirs.push(dir); return dir; };

// 12-03 yt-vault 흡수: 작업 트리 없는 저장소(repo.git)에서 돌리면 catalog/*.yaml ENOENT 로 주장 전부 «못 쟀다» 였다.
const gitOk = (cwd: string, args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=intake-test', '-c', 'user.email=intake@test', ...args], { cwd, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
};

test('bare 저장소에서는 기본 브랜치 스냅샷 위에서 재고 근거 path:line 이 그대로 나온다', () => {
  const work = temp();
  gitOk(work, ['init', '-q']);
  for (const dir of ['catalog', 'src/cli', 'docs']) mkdirSync(join(work, dir), { recursive: true });
  writeFileSync(join(work, 'catalog/resources.yaml'), 'resources: []\n');
  writeFileSync(join(work, 'catalog/external-commands.yaml'), 'commands: []\n');
  writeFileSync(join(work, 'src/index.ts'), "program.command('probe-bare-cmd');\n");
  // git 은 빈 폴더를 싣지 않는다 — src/cli 가 스냅샷에 있도록 파일 하나를 둔다.
  writeFileSync(join(work, 'src/cli/empty-cli.ts'), '');
  for (const source of INTAKE_PROMISE_SOURCES) writeFileSync(join(work, source), '# FAQ\n');
  gitOk(work, ['add', '-A']);
  gitOk(work, ['commit', '-q', '-m', 'fixture']);
  const bare = join(temp(), 'fixture.git');
  gitOk(work, ['clone', '-q', '--bare', work, bare]);

  const target = resolveIntakeCheckTarget(bare);
  try {
    expect(target.snapshot).toBe(true);
    expect(target.note).toBeUndefined();
    expect(target.tree).toBe(`${bare}@HEAD`);
    expect(existsSync(join(target.root, 'catalog/resources.yaml'))).toBe(true);
    const report = runIntakeCheck([
      { text: 'elanous 에 `probe-bare-cmd` 가 있다' },
      { text: 'elanous 에 `probe-bare-absent` 가 있다' },
    ], {
      root: target.root, tree: target.tree, commit: () => target.commit!,
      readFile: (path) => readFileSync(path, 'utf8'), draftDir: join(temp(), 'drafts'), log: () => {},
    });
    expect(report.tree).toBe(`${bare}@HEAD`);
    expect(report.items[0]!.verdict).toBe('있음');
    expect(report.items[0]!.evidence.some((row) => row.axis === 'surface' && row.path === 'src/index.ts' && row.line === 1)).toBe(true);
    expect(report.items[1]!.verdict).toBe('없음');
  } finally {
    target.cleanup();
  }
  expect(existsSync(target.root)).toBe(false);
});

test('작업 트리도 기본 브랜치도 없으면 읽기 실패에 원인(ENOENT · bare)을 적는다', () => {
  const bare = join(temp(), 'empty.git');
  expect(spawnSync('git', ['init', '-q', '--bare', bare]).status).toBe(0);
  const target = resolveIntakeCheckTarget(bare);
  expect(target.snapshot).toBe(false);
  expect(target.root).toBe(bare);
  expect(target.note).toStartWith('작업 트리 없음(bare 저장소): ');
  expect(target.note).toContain('기본 브랜치 ref 없음');
  const item = runIntakeCheck([{ text: 'elanous 에 `probe-bare-cmd` 가 있다' }], {
    root: target.root, ...(target.note ? { treeNote: target.note } : {}), commit: () => 'none',
    readFile: (path) => readFileSync(path, 'utf8'), draftDir: join(temp(), 'drafts'), log: () => {},
  }).items[0]!;
  expect(item.verdict).toBe('못 쟀다');
  const resources = item.evidence.find((row) => row.pattern === 'catalog/resources.yaml');
  expect(resources?.failure).toContain('ENOENT');
  expect(resources?.failure).toContain('작업 트리 없음(bare 저장소)');
  expect(item.current).toContain('작업 트리 없음(bare 저장소)');
});

test('스냅샷 풀기가 실패하면 임시 폴더를 지우고 실패 원인을 note 로 남긴다', () => {
  const work = temp();
  gitOk(work, ['init', '-q']);
  writeFileSync(join(work, 'a.txt'), 'a\n');
  gitOk(work, ['add', '-A']);
  gitOk(work, ['commit', '-q', '-m', 'fixture']);
  const bare = join(temp(), 'broken.git');
  gitOk(work, ['clone', '-q', '--bare', work, bare]);
  let extractedInto = '';
  const target = resolveIntakeCheckTarget(bare, runGitCommand, (_tar, dir) => { extractedInto = dir; return { ok: false, reason: 'tar 고장' }; });
  expect(target.snapshot).toBe(false);
  expect(target.note).toBe(`작업 트리 없음(bare 저장소): ${bare} — HEAD 스냅샷 실패: tar 고장`);
  expect(extractedInto).not.toBe('');
  expect(existsSync(extractedInto)).toBe(false);
});
