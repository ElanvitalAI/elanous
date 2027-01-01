import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { withChecklistProof } from '../../test/helpers/checklist-proof.js';
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { checklistHistory, listChecklist, devVersion, refRoots } from '../release-loop/checklist.js';
import { CliUserError } from './cli-user-error.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { fileLeaseStore, serializeLease } from '../hq/lease.js';
import type { HqDeps } from '../hq/hq.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { registerReleaseCommands } from './release-cli-test-helpers.js';

const originalCwd = process.cwd();
afterEach(() => { if (process.cwd() !== originalCwd) process.chdir(originalCwd); });

function checklistTargetGitFixture(root: string): string {
  const repo = join(root, 'repo');
  const path = join(repo, 'src', 'release-loop');
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'checklist.ts'), 'export const checklistFixture = true;\n');
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  };
  git('init', '-q');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'checklist target');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
}

describe('release checklist CLI', () => {
  test('only OP and OPC may mark a checklist cell green through the CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-green-authority-'));
    const previousTrack = process.env.ELANOUS_TRACK;
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (track: string, ...args: string[]) => {
      process.env.ELANOUS_TRACK = track;
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      const title = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: green 권한 검사\n- 완료 경계 실물: CLI actor 판정\n- 완료 경계 증거 명령: bun test src/cli/release-cli-checklist.test.ts';
      // CELL-GREEN-JUDGE-ONLY (#46525): a contract cell goes green only through the judge door — this test is about the CLI's
      // green authority (OP · OPC), so its fixture cells are ops cells (no contract · the cell door asks none of them)
      await run('OP', 'add', 'GREEN-OP', title, '--owner', 'TC', '--kind', 'ops');
      const beforeTcAttempt = checklistHistory('GREEN-OP');
      await expect(run('TC', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('판정국에 [GREEN-REQ]');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('yellow');
      expect(checklistHistory('GREEN-OP')).toEqual(beforeTcAttempt);
      await expect(run('UX', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('판정국에 [GREEN-REQ]');
      expect(checklistHistory('GREEN-OP')).toEqual(beforeTcAttempt);
      await run('TC', 'set', 'GREEN-OP', '--status', 'red');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('red');
      await run('OP', 'set', 'GREEN-OP', '--status', 'green');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OP')?.status).toBe('green');
      await expect(run('OP/q1', 'set', 'GREEN-OP', '--status', 'green')).rejects.toThrow('judge-only');

      await run('OPC', 'add', 'GREEN-OPC', title, '--kind', 'ops');
      await run('OPC', 'set', 'GREEN-OPC', '--status', 'green');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'GREEN-OPC')?.status).toBe('green');
    } finally {
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
    }
  });

  test('strict add/retitle rejects malformed code cells before ledger writes; skip-note keeps evidence once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-target-paths-cli-'));
    const repo = checklistTargetGitFixture(dir);
    const previousCwd = process.cwd();
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    const good = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: 검사기 변경\n- 완료 경계 실물: CLI 저장\n- 완료 경계 증거 명령: bun test src/release-loop/checklist.test.ts';
    try {
      process.chdir(repo);
      await expect(run('add', 'PATH', '설명만 있음', '--strict')).rejects.toThrow('첫 줄 대상 경로');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      await run('add', 'PATH', good, '--strict');
      await expect(run('retitle', 'PATH', '대상 경로: src/missing.ts', '--strict')).rejects.toThrow('origin/main에 없는 파일');
      await expect(run('retitle', 'PATH', `${good.split('\n')[0]}\n신설: src/new.ts · 신규 모듈\n${good.split('\n').slice(1).join('\n')}`, '--strict')).rejects.toThrow('신설: 경로가 첫 줄 대상에 없다');
      await expect(run('retitle', 'PATH', `${good.split('\n')[0]}\n신설: src/release-loop\n${good.split('\n').slice(1).join('\n')}`, '--strict')).rejects.toThrow('origin/main의 디렉터리');
      await expect(run('retitle', 'PATH', `${good}\n신설: src/new.ts`, '--strict')).rejects.toThrow('신설: 선언은 제목 둘째 줄에만 둔다');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(good);
      await run('set', 'PATH', '--evidence', '사람 근거');
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toMatch(/^사람 근거\n디스패처 건너뜀 \[[a-f0-9]{16}\]: src\/a\.ts \(없음\)$/);
      const marker = listChecklist('9.9.9').items[0]?.evidence?.split('\n')[1];
      await run('set', 'PATH', '--evidence', `${marker}\n사람의 후속 근거`);
      await run('skip-note', 'PATH', 'src/a.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toBe(`${marker}\n사람의 후속 근거`);
      await run('set', 'PATH', '--evidence', `사람의 이전 근거\n${marker}\n사람의 후속 근거`);
      await run('skip-note', 'PATH', 'src/b.ts (없음)', '--expected-title', good, '--by', 'OP');
      expect(listChecklist('9.9.9').items[0]?.evidence).toMatch(/^사람의 이전 근거\n디스패처 건너뜀 \[[a-f0-9]{16}\]: src\/b\.ts \(없음\)\n사람의 후속 근거$/);
    } finally { process.chdir(previousCwd); output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test('checklist add and retitle store the same normalized evidence command as tasks hand', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-evidence-normalize-'));
    const repo = checklistTargetGitFixture(dir);
    const previousCwd = process.cwd();
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const errors: string[] = [];
    const error = spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line); });
    const run = async (...args: string[]) => {
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' });
    };
    const prefix = '대상 경로: src/release-loop/checklist.ts\n- 완료 경계 코드: 검사기 변경\n- 완료 경계 실물: CLI 저장\n- 완료 경계 증거 명령: ';
    try {
      process.chdir(repo);
      await run('add', 'EVIDENCE', `${prefix}\`bun test src/release-loop/checklist.test.ts\` → 0 fail · typecheck PASS`, '--strict');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
      await run('retitle', 'EVIDENCE', `${prefix}bun test src/release-loop/checklist.test.ts · typecheck PASS`, '--strict');
      expect(listChecklist('9.9.9').items[0]?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
      expect(errors.filter((line) => line.includes('증거 명령 정규화'))).toHaveLength(2);
      await run('add', 'UNKNOWN', `${prefix}bun test src/release-loop/checklist.test.ts → arbitrary`, '--kind', 'ops');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'UNKNOWN')?.title).toContain('→ arbitrary');
      expect(errors.some((line) => line.includes('증거 명령 정규화 불가'))).toBe(true);
      await expect(run('retitle', 'EVIDENCE', `${prefix}bun test src/release-loop/checklist.test.ts · typecheck FAIL`, '--strict'))
        .rejects.toThrow('증거 명령 정규화 불가');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'EVIDENCE')?.title).toBe(`${prefix}bun test src/release-loop/checklist.test.ts`);
    } finally { process.chdir(previousCwd); output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
  test('strict retitle validates every affected version before changing any title', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-retitle-all-versions-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const run = async (version: string, ...args: string[]) => {
      const cmd = new Command(); registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', '--version', version, ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      await run('9.9.8', 'add', 'SHARED', '운영 칸', '--kind', 'ops');
      const contractPath = join(dir, 'contract.json');
      writeFileSync(contractPath, JSON.stringify({
        contract: 'goal-contract@1',
        core: [{
          id: 'retitle',
          claim: 'Strict retitle validates the target path in every version.',
          security4: 'none',
          proof: { kind: 'test', ref: 'src/cli/release-cli-checklist.test.ts', status: 'exists' },
        }],
        edges: [{ id: 'E1', case: 'A version without a target path line', expect: 'pinned', proof: { kind: 'test', ref: 'src/cli/release-cli-checklist.test.ts', status: 'exists' } }],
        sim: { device: 'supervisors', status: 'exists' },
        universe: [{ id: 'U1', universe: 'test', event: 'Retitle the shared cell through the CLI', proof: { kind: 'synthetic', ref: 'bun test src/cli/release-cli-checklist.test.ts', status: 'exists' } }],
      }));
      await run('9.9.9', 'add', 'SHARED', '대상 경로: src/release-loop/checklist.ts', '--kind', 'code', '--allow-duplicate-id', '--contract', contractPath);
      await expect(run('9.9.8', 'retitle', 'SHARED', '운영 새 제목', '--strict')).rejects.toThrow('첫 줄 대상 경로');
      expect(listChecklist('9.9.8').items[0]?.title).toBe('운영 칸');
      expect(listChecklist('9.9.9').items[0]?.title).toBe('대상 경로: src/release-loop/checklist.ts');
    } finally { output.mockRestore(); error.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });
  test('strict add rejects a tracked dotted directory and accepts a declared extensionless new file', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'release-target-paths-git-'));
    const previousCwd = process.cwd();
    mkdirSync(join(repo, 'src', 'example.ts'), { recursive: true });
    writeFileSync(join(repo, 'src', 'example.ts', 'keep.ts'), 'export const keep = true;\n');
    mkdirSync(join(repo, 'src', '한글 폴더'), { recursive: true });
    writeFileSync(join(repo, 'src', '한글 폴더', '검사 파일.ts'), 'export const checked = true;\n');
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
    };
    try {
      git('init', '-q');
      git('config', 'user.name', 'Fixture');
      git('config', 'user.email', 'fixture@example.invalid');
      git('add', 'src/example.ts/keep.ts');
      git('add', 'src/한글 폴더/검사 파일.ts');
      git('commit', '-qm', 'fixture');
      const gitlinkSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim();
      git('update-index', '--add', '--cacheinfo', `160000,${gitlinkSha},deps/tool`);
      git('commit', '-qm', 'gitlink fixture');
      setElanousConfigDir(join(repo, 'state'));
      process.chdir(repo);
      const run = async (id: string, title: string) => {
        const cmd = new Command(); registerReleaseCommands(cmd);
        await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(['add', id, title, '--strict'])], { from: 'user' });
      };
      const boundary = '\n- 완료 경계 코드: 파일 생성\n- 완료 경계 실물: 파일 확인\n- 완료 경계 증거 명령: bun test';
      await expect(run('NOREF', `대상 경로: bin/new-tool\n신설: bin/new-tool${boundary}`)).rejects.toThrow('origin/main Git 조회 실패');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      await expect(run('TREE', `대상 경로: src/example.ts\n신설: src/example.ts${boundary}`)).rejects.toThrow('origin/main의 디렉터리');
      await expect(run('GITLINK', `대상 경로: deps/tool\n신설: deps/tool${boundary}`)).rejects.toThrow('origin/main의 gitlink');
      await expect(run('BLOB-CHILD', `대상 경로: src/한글 폴더/검사 파일.ts/child.ts\n신설: src/한글 폴더/검사 파일.ts/child.ts${boundary}`)).rejects.toThrow('상위 파일 아래에는 신설할 수 없다');
      await expect(run('GITLINK-CHILD', `대상 경로: deps/tool/child.ts\n신설: deps/tool/child.ts${boundary}`)).rejects.toThrow('상위 gitlink 아래에는 신설할 수 없다');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      await run('NEW', `대상 경로: bin/new-tool\n신설: bin/new-tool${boundary}`);
      await run('ROOT', `대상 경로: new-tool\n신설: new-tool${boundary}`);
      await run('UNICODE', `대상 경로: src/한글 폴더/검사 파일.ts${boundary}`);
      expect(listChecklist('9.9.9').items.map((item) => item.id)).toEqual(['NEW', 'ROOT', 'UNICODE']);
    } finally {
      process.chdir(previousCwd);
      resetElanousConfigDir();
      rmSync(repo, { recursive: true, force: true });
    }
  }, 30_000);
  test('actual isolated skip-note exits nonzero for a stale title so dispatcher does not mark it sent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-skip-note-cli-'));
    setElanousConfigDir(dir);
    const run = (...args: string[]) => simCli(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], {
      allowPaths: [['release', 'checklist']], stateRoot: dir,
    });
    const actualCli = (...args: string[]) => simCli(['--test', dir, 'release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], {
      allowPaths: [['release', 'checklist']], stateRoot: dir, cwd: join(import.meta.dir, '..', '..'),
    });
    try {
      expect((await run('add', 'SKIP', 'Original')).exitCode).toBe(0);
      const stale = await actualCli('skip-note', 'SKIP', 'missing path', '--expected-title', 'Old title', '--by', 'OP');
      expect(stale.exitCode).toBe(1);
      expect(stale.stderr).toContain('칸 제목이 바뀌어');
      expect(JSON.parse((await run('list', '--json')).stdout).items[0]?.evidence).toBeUndefined();
      expect((await run('skip-note', 'SKIP', 'missing path', '--expected-title', 'Original', '--by', 'OP')).exitCode).toBe(0);
      const afterFirstSuccess = checklistHistory('SKIP').length;
      expect((await run('skip-note', 'SKIP', 'missing path', '--expected-title', 'Original', '--by', 'OP')).exitCode).toBe(0);
      expect(checklistHistory('SKIP')).toHaveLength(afterFirstSuccess);
      expect(JSON.parse((await run('list', '--json')).stdout).items[0]?.evidence).toMatch(/^디스패처 건너뜀 \[[a-f0-9]{16}\]: missing path$/);
    } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 180_000);
  test('refs <doc> lists citing cells across versions as a table or JSON and writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-refs-cli-'));
    const previousTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    setElanousConfigDir(dir);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.8', 'add', 'A', '절 칸', '--ref', 'package.json#§1');
      // CELL-GREEN-JUDGE-ONLY (#46525): the green fixture is an ops cell (a contract cell goes green only through the judge door)
      await run('--version', '9.9.9', 'add', 'B', '파일 칸', '--ref', 'package.json', '--kind', 'ops');
      await run('--version', '9.9.9', 'add', 'D', '남의 문서', '--ref', 'src/release-loop/checklist.ts');
      await run('--version', '9.9.9', 'set', 'B', '--status', 'green');
      const before = [listChecklist('9.9.8').history.length, listChecklist('9.9.9').history.length];
      await run('refs', 'package.json', '--json');
      const parsed = JSON.parse(lines.at(-1)!) as { doc: string; rows: Array<{ version: string; id: string; section: string | null }>; byStatus: Record<string, number> };
      expect(parsed.doc).toBe('package.json');
      expect(parsed.rows.map(({ version, id, section }) => [version, id, section])).toEqual([['9.9.8', 'A', '§1'], ['9.9.9', 'B', null]]);
      expect(parsed.byStatus).toEqual({ green: 1, yellow: 1, red: 0, done: 0 });
      lines.length = 0;
      await run('refs', 'package.json#§1');
      expect(lines[0]).toBe('| 판 | 칸 | 상태 | 절 | 제목 |\n| --- | --- | --- | --- | --- |\n| 9.9.8 | A | yellow | §1 | 절 칸 |');
      expect([listChecklist('9.9.8').history.length, listChecklist('9.9.9').history.length]).toEqual(before);
      await expect(run('refs', '#§1')).rejects.toThrow(CliUserError);
    } finally {
      output.mockRestore();
      jsonOutput.mockRestore();
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
    }
  });

  test('refs --lint reads the git-root document and reports both directions in text/JSON without changing the ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-lint-cli-'));
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'release-refs-lint-repo-')));
    mkdirSync(join(repo, 'docs', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'RFC-x.md'), '# RFC\n## A1. first\n### A2. second\n#### A3. third\n');
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
    setElanousConfigDir(dir);
    const previous = process.cwd();
    const lines: string[] = [];
    const logs: unknown[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { if (category === 'release.checklist' && event === 'refs-lint') logs.push(data); });
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      process.chdir(join(repo, 'docs', 'sub'));
      expect(refRoots()).toContain(repo);
      await run('--version', '9.9.8', 'add', 'A', 'first', '--ref', 'docs/RFC-x.md#A1');
      await run('--version', '9.9.9', 'add', 'Z', 'missing', '--ref', 'docs/RFC-x.md#Z9');
      await run('--version', '9.9.9', 'add', 'W', 'whole', '--ref', 'docs/RFC-x.md');
      const before = [listChecklist('9.9.8'), listChecklist('9.9.9')];
      lines.length = 0;
      await run('refs', 'docs/RFC-x.md', '--lint', '--json');
      expect(JSON.parse(lines.at(-1)!)).toEqual({ doc: 'docs/RFC-x.md', sections: ['A1', 'A2', 'A3'], uncoveredSections: ['A2', 'A3'], danglingRefs: [{ version: '9.9.9', id: 'Z', ref: 'docs/RFC-x.md#Z9' }] });
      expect(logs).toContainEqual({ doc: 'docs/RFC-x.md', sections: 3, uncovered: 2, dangling: 1 });
      lines.length = 0;
      await run('refs', 'docs/RFC-x.md', '--lint');
      expect(lines).toEqual(['칸 없는 절: A2, A3', '없는 절을 가리키는 칸: 9.9.9 Z docs/RFC-x.md#Z9', '절 3 · 칸 없는 절 2 · 없는 절을 가리키는 칸 1']);
      expect([listChecklist('9.9.8'), listChecklist('9.9.9')]).toEqual(before);
      await expect(run('refs', 'docs/no-such-doc.md', '--lint')).rejects.toThrow('없는 문서');
    } finally {
      process.chdir(previous); observation.mockRestore(); output.mockRestore(); jsonOutput.mockRestore(); resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true });
    }
  });

  test('budget --version --json aggregates P0/P1 rubric S, missing S, and empty versions without writing the ledger', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-budget-cli-'));
    setElanousConfigDir(dir);
    const stdout: string[] = [];
    const write = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      stdout.push(String(chunk));
      (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
      return true;
    }) as typeof process.stdout.write);
    const log = spyOn(console, 'log').mockImplementation(() => {});
    const cli = new Command(); registerReleaseCommands(cli);
    const run = (...args: string[]) => cli.parseAsync(['release', ...withChecklistProof(args)], { from: 'user' });
    const rubric = (s: number) => `루브릭: A1 E2 R1 D0 M1 B0 S${s} X0`;
    try {
      const ledger = join(dir, 'release', 'features.sqlite');
      expect(existsSync(ledger)).toBe(false);
      await run('budget', '--version', '9.9.6', '--json');
      expect(JSON.parse(stdout.pop()!)).toMatchObject({ version: '9.9.6', total: 0, missing: 0 });
      expect(existsSync(ledger)).toBe(false);
      await run('checklist', 'add', 'P0-ZERO', rubric(0), '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'add', 'P0-THREE', 'large', '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'set', 'P0-THREE', '--evidence', rubric(3), '--version', '9.9.9');
      await run('checklist', 'add', 'P0-MISSING', 'no rubric', '--priority', 'P0', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-ONE', rubric(1), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-TWO', rubric(2), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-PARTIAL', 'partial', '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-PARTIAL', '--evidence', '루브릭: S2 (previous S3)', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-UPDATED', rubric(3), '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-UPDATED', '--evidence', '루브릭: S2', '--version', '9.9.9');
      await run('checklist', 'add', 'P1-MISSING', 'no S', '--priority', 'P1', '--version', '9.9.9');
      await run('checklist', 'set', 'P1-MISSING', '--evidence', '루브릭: A1 E2 R1 D0 M1 B0 X0', '--version', '9.9.9');
      await run('checklist', 'add', 'P2-IGNORED', rubric(3), '--priority', 'P2', '--version', '9.9.9');
      await run('checklist', 'add', 'UNPRIORITIZED', 'no rubric', '--version', '9.9.9');
      const before = readFileSync(ledger);
      const snapshot = listChecklist('9.9.9');
      await run('budget', '--version', '9.9.9', '--json');
      expect(stdout).toHaveLength(1);
      expect(stdout[0]!.endsWith('\n')).toBe(true);
      expect(JSON.parse(stdout[0]!)).toEqual({ version: '9.9.9', byPriority: {
        P0: { s: { 0: 1, 1: 0, 2: 0, 3: 1 }, total: 3, missing: 1 },
        P1: { s: { 0: 0, 1: 1, 2: 3, 3: 0 }, total: 7, missing: 1 },
      }, total: 10, missing: 2 });
      expect(readFileSync(ledger)).toEqual(before);
      expect(listChecklist('9.9.9')).toEqual(snapshot);
      stdout.length = 0;
      await run('budget', '--version', '9.9.8', '--json');
      expect(stdout).toHaveLength(1);
      expect(JSON.parse(stdout[0]!)).toEqual({ version: '9.9.8', byPriority: {
        P0: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
        P1: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
      }, total: 0, missing: 0 });
      expect(existsSync(join(dir, 'release', '9.9.8'))).toBe(false);
      await run('checklist', 'add', 'P0-SOLO', rubric(3), '--priority', 'P0', '--version', '9.9.7');
      stdout.length = 0;
      await run('budget', '--version', '9.9.7', '--json');
      expect(JSON.parse(stdout[0]!)).toMatchObject({
        byPriority: { P0: { s: { 3: 1 }, total: 3, missing: 0 } },
        total: 3,
      });
    } finally { log.mockRestore(); write.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  test('add → set → status JSON · actor · 사람 상태 · rm, 기존 help 명령 보존', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'T';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'K1', '첫 칸');
      await run('--version', '9.9.9', 'set', 'K1', '--status', 'red', '--evidence', '#1');
      await run('--version', '9.9.9', 'status', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', red: 1, blocked: ['K1'] });
      expect(listChecklist('9.9.9').history.at(-2)).toMatchObject({ by: 'T', id: 'K1', field: 'evidence', to: '#1', dev: devVersion() });
      expect(listChecklist('9.9.9').history.at(-1)).toMatchObject({ by: 'T', id: 'K1', field: 'status', to: 'red', dev: devVersion() });
      await run('status', '--version', '9.9.9');
      expect(lines.slice(-4).join('\n')).toContain('🔴 칸: K1');
      await run('list', '--version', '9.9.9', '--json');
      expect(JSON.parse(lines.at(-1)!).items).toHaveLength(1);
      await run('rm', 'K1', '--version', '9.9.9');
      expect(listChecklist('9.9.9').items).toHaveLength(0);
      const cmd = new Command(); registerReleaseCommands(cmd);
      const release = cmd.commands.find((c) => c.name() === 'release')!;
      // recover-landing is part of this PR's CLI surface; keep the registered command and its help discoverable.
      expect(release.commands.map((c) => c.name())).toEqual(['trace', 'roster-reconcile', 'feed', 'status', 'critpath', 'graph', 'cadence', 'line', 'current', 'revision', 'gate-shards', 'schedule', 'place', 'rebalance', 'rollover-stranded', 'budget', 'pull-forward', 'checklist', 'prepare', 'yank', 'publish', 'tag', 'verify', 'notes', 'cut-branch', 'run', 'traffic-prep', 'preflight', 'light-rc', 'resume', 'recover', 'recover-landing', 'gate-history', 'rehearsal', 'auto-start']);
      expect(release.commands.find((c) => c.name() === 'recover-landing')!.helpInformation()).toContain('착지 알림 수동 재생 입구');
      expect(release.commands.find((c) => c.name() === 'prepare')!.helpInformation()).toContain('네트워크 쓰기 없음');
      expect(release.commands.find((c) => c.name() === 'publish')!.helpInformation()).toContain('--notes-file <file>');
      expect(release.commands.find((c) => c.name() === 'verify')!.helpInformation()).toContain('--public-repo <owner/name>');
      expect(release.commands.find((c) => c.name() === 'run')!.helpInformation()).toContain('--if-ready');
      expect(release.commands.find((c) => c.name() === 'preflight')!.helpInformation()).toContain('--countdown');
      expect(release.commands.find((c) => c.name() === 'resume')!.helpInformation()).toContain('--dry-run');
    } finally {
      jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  });

  test('set replaces the stored proof as a pair and list returns it on the same cell', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-set-proof-'));
    setElanousConfigDir(dir);
    const run = (...args: string[]) => simCli(['release', 'checklist', '--version', '9.9.9', ...args], {
      allowPaths: [['release', 'checklist']], stateRoot: dir,
    });
    try {
      expect((await run('add', 'PROOF', 'Original', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', 'eln sim run ops/OLD')).exitCode).toBe(0);
      expect((await run('set', 'PROOF', '--proof-universe', 'test', '--proof-command', 'bun test src/new.test.ts')).exitCode).toBe(0);
      for (const args of [['--proof-universe', 'sim'], ['--proof-command', 'bun test src/wrong.test.ts']]) {
        expect((await run('set', 'PROOF', ...args)).exitCode).toBe(1);
      }
      const { items } = JSON.parse((await run('list', '--json')).stdout);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: 'PROOF', title: 'Original', doneProof: { universe: 'test', command: 'bun test src/new.test.ts' } });
    } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('add/set --kind postpub persists; bogus remains rejected and help identifies the post-publication gate exception', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-postpub-cli-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'POSTPUB-VERIFY', '발행 뒤 실측', '--kind', 'postpub', '--proof-universe', 'ops-synthetic', '--proof-command', 'eln sim run postpub');
      expect(listChecklist('9.9.9').items[0]?.kind).toBe('postpub');
      await run('add', 'SCREEN', '다섯 화면', '--kind', 'screen');
      await expect(run('set', 'SCREEN', '--proof-universe', 'sim')).rejects.toThrow('Provide both');
      await expect(run('set', 'SCREEN', '--proof-command', 'bun test src/x.test.ts')).rejects.toThrow('Provide both');
      await run('set', 'SCREEN', '--kind', 'postpub', '--proof-universe', 'test', '--proof-command', 'bun test src/x.test.ts');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'SCREEN')?.kind).toBe('postpub');
      await expect(run('add', 'INVALID', 'invalid', '--kind', 'bogus')).rejects.toThrow('잘못된 발사 종류: bogus');
      await expect(run('set', 'SCREEN', '--kind', 'bogus')).rejects.toThrow('잘못된 발사 종류: bogus');
      expect(listChecklist('9.9.9').items).toHaveLength(2);
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'SCREEN')?.kind).toBe('postpub');
      const cmd = new Command(); registerReleaseCommands(cmd);
      const checklist = cmd.commands.find((item) => item.name() === 'release')!.commands.find((item) => item.name() === 'checklist')!;
      for (const name of ['add', 'set']) expect(checklist.commands.find((item) => item.name() === name)!.options.find((option) => option.long === '--kind')?.description).toContain('postpub = 발행 뒤 실측 칸 — 판 관문이 발행 전 판정에서 빼고 따로 센다');
    } finally { output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('DOC-REFS: the real add/set --ref entry stores repo files once, refuses folders and .. segments, and list JSON shows refs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-cli-'));
    setElanousConfigDir(dir);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'R1', 'refs cell', '--ref', 'package.json');
      await run('add', 'R0', 'no refs');
      await run('set', 'R1', '--ref', 'package.json', 'src/release-loop/checklist.ts#normalizeRefs');
      await expect(run('set', 'R1', '--ref', 'src')).rejects.toBeInstanceOf(CliUserError);
      await expect(run('set', 'R1', '--ref', 'src/../package.json')).rejects.toBeInstanceOf(CliUserError);
      await run('list', '--json');
      const items = JSON.parse(lines.at(-1)!).items as Array<{ id: string; refs?: string[] }>;
      expect(items.find((item) => item.id === 'R1')?.refs).toEqual(['package.json', 'src/release-loop/checklist.ts#normalizeRefs']);
      expect(Object.keys(items.find((item) => item.id === 'R0')!)).not.toContain('refs');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'R1')?.refs).toEqual(['package.json', 'src/release-loop/checklist.ts#normalizeRefs']);
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('DOC-REFS: the real set --ref entry, run inside another git repository, accepts that repository\'s document (installed CLI case)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-refs-repo-cli-'));
    // A git repository outside the code tree: its docs/ exists only there, like the user's repository for an installed CLI.
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'release-refs-repo-')));
    mkdirSync(join(repo, 'docs', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'RFC-x.md'), '# x\n');
    expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
    setElanousConfigDir(dir);
    const before = process.cwd();
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await run('add', 'R1', 'refs cell');
      process.chdir(join(repo, 'docs', 'sub'));
      await run('set', 'R1', '--ref', 'docs/RFC-x.md#A5');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'R1')?.refs).toEqual(['docs/RFC-x.md#A5']);
      process.chdir(tmpdir());
      await expect(run('set', 'R1', '--ref', 'docs/RFC-y.md')).rejects.toBeInstanceOf(CliUserError);
    } finally {
      process.chdir(before); output.mockRestore(); resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true }); rmSync(repo, { recursive: true, force: true });
    }
  });

  test('owner 필터는 자리와 하위 자리 경계를 지키고 claim CLI 의 강제 이력이 JSON 에 보인다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-claim-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('add', 'A', 'release', '--owner', 'TC/rel');
      await run('add', 'B', 'parent', '--owner', 'TC');
      await run('add', 'C', 'marketing', '--owner', 'MK');
      for (const invalid of ['tc/Rel', 'TC/', 'T']) {
        await expect(run('add', `bad-${invalid}`, 'bad', '--owner', invalid)).rejects.toBeInstanceOf(CliUserError);
        await expect(run('set', 'A', '--owner', invalid)).rejects.toBeInstanceOf(CliUserError);
      }
      expect(listChecklist('9.9.9').items).toHaveLength(3);
      for (const mode of ['list', 'status']) {
        await run(mode, '--owner', 'TC', '--json');
        expect(JSON.parse(lines.at(-1)!)).toMatchObject({ items: [{ id: 'A' }, { id: 'B' }], byOwner: { 'TC/rel': 1, TC: 1 }, bySeat: { TC: 2 }, yellow: 2 });
        await run(mode, '--owner', 'TC/rel', '--json');
        expect(JSON.parse(lines.at(-1)!)).toMatchObject({ items: [{ id: 'A' }], bySeat: { TC: 1 }, yellow: 1 });
      }
      await run('status', '--json');
      expect(JSON.parse(lines.at(-1)!).bySeat).toEqual({ TC: 2, MK: 1 });
      process.env.ELANOUS_TRACK = 'TC';
      await run('claim', 'B', '--by', 'TC/rel', '--json');
      expect(JSON.parse(lines.at(-1)!).history.at(-1)).toMatchObject({ field: 'claim', from: 'TC', to: 'TC/rel' });
      process.env.ELANOUS_TRACK = 'MK';
      await expect(run('claim', 'A', '--by', 'TC/docs')).rejects.toThrow('칸 주인 또는 OP만 claim 할 수 있다 (caller: MK)');
      process.env.ELANOUS_TRACK = 'OP';
      await run('claim', 'C', '--by', 'TC/docs', '--force', '--reason', 'fixture repair', '--json');
      expect(JSON.parse(lines.at(-1)!).history.at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/docs', force: true, reason: 'fixture repair' });
      await run('history', 'C', '--json');
      expect(JSON.parse(lines.at(-1)!).at(-1)).toMatchObject({ field: 'claim', from: 'MK', to: 'TC/docs', force: true });
      await run('set', 'C', '--evidence', 'proof', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      await run('status', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      await run('evidence', 'add', 'C', '#claim', '--json');
      expect(JSON.parse(lines.at(-1)!).find((entry: { field: string }) => entry.field === 'claim')).toMatchObject({ to: 'TC/docs', force: true });
      await run('export', '--json');
      expect(JSON.parse(lines.at(-1)!).history.find((entry: { field: string; id: string }) => entry.field === 'claim' && entry.id === 'C')).toMatchObject({ to: 'TC/docs', force: true });
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'C')?.owner).toBe('TC/docs');
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack; }
  });

  test('move CLI --reason is persisted across versions in checklistHistory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-move-reason-cli-'));
    setElanousConfigDir(dir);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    const run = async (...args: string[]) => {
      const cmd = new Command();
      registerReleaseCommands(cmd);
      await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' });
    };
    try {
      await run('add', 'K1', 'carry', '--version', '0.2.9');
      await run('add', 'OTHER', 'unrelated', '--version', '0.2.9');
      await expect(run('move', 'K1', '--from', '0.2.9', '--to', '0.2.10')).rejects.toThrow('이동 이유가 필요하다');
      await run('move', 'K1', '--from', '0.2.9', '--to', '0.2.10', '--reason', 'next cut');
      await run('move', 'K1', '--from', '0.2.10', '--to', '0.2.11', '--reason', 'needs more work');
      const entries = checklistHistory('K1');
      expect(entries.map(({ version, field }) => [version, field])).toEqual([
        ['0.2.9', 'add'], ['0.2.10', 'move'], ['0.2.10', 'writer'], ['0.2.11', 'writer'], ['0.2.11', 'move'],
      ]);
      expect(entries.filter(({ field }) => field === 'move').map(({ from, to, at, reason }) => ({ from, to, at, reason }))).toEqual([
        { from: '0.2.9', to: '0.2.10', at: expect.any(String), reason: 'next cut' },
        { from: '0.2.10', to: '0.2.11', at: expect.any(String), reason: 'needs more work' },
      ]);
      expect(entries.every(({ id, at }) => id === 'K1' && !Number.isNaN(Date.parse(at)))).toBe(true);
      expect(entries.every((entry, index) => index === 0 || entry.at >= entries[index - 1]!.at)).toBe(true);
      expect(checklistHistory('OTHER').map(({ field }) => field)).toEqual(['add']);
      expect(listChecklist('0.2.11').history.find((entry) => entry.field === 'move')).toMatchObject({ reason: 'needs more work' });
    } finally {
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  });

  test('move · retitle · evidence add · history · export CLI 가 SQLite 기록과 JSON 스냅샷을 만든다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-features-cli-'));
    setElanousConfigDir(dir);
    const oldTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      // CELL-GREEN-JUDGE-ONLY (#46525): the green fixture is an ops cell (a contract cell goes green only through the judge door)
      await run('add', 'L13e', '옛 제목', '--version', '0.2.9', '--kind', 'ops');
      await run('set', 'L13e', '--version', '0.2.9', '--status', 'green');
      await run('retitle', 'L13e', '새 제목', '--version', '0.2.9');
      await run('evidence', 'add', 'L13e', '#123', '--version', '0.2.9');
      await run('move', 'L13e', '--from', '0.2.9', '--to', '0.2.10', '--reason', 'next release');
      await run('history', 'L13e', '--json');
      const rows = JSON.parse(lines.at(-1)!);
      expect(rows.map((row: { field: string }) => row.field)).toEqual(['add', 'status', 'title', 'evidence.add', 'move', 'writer']);
      expect(rows.find((row: { field: string }) => row.field === 'move')).toMatchObject({ version: '0.2.10', from: '0.2.9', to: '0.2.10' });
      await run('claim', 'L13e', '--version', '0.2.10', '--by', 'TC');
      lines.length = 0;
      await run('history', 'L13e');
      expect(lines[0]).toMatch(/^L13e · 새 제목 · 담당 TC · 종류 - · 처음 \S+$/);
      expect(lines[1]).toMatch(/^  근거 0\.2\.10 #123 \(\S+ \S+\)$/);
      expect(listChecklist('0.2.9').items).toEqual([]);
      expect(listChecklist('0.2.10').items[0]).toMatchObject({ title: '새 제목', status: 'green', evidence: '#123' });
      await run('export', '--version', '0.2.10');
      // The list view derives claim fields from history. The SQLite export stores the claim event itself.
      const snapshot = listChecklist('0.2.10');
      const [{ claimedBy, claimedAt, ...stored }] = snapshot.items;
      expect(claimedBy).toBe('TC');
      expect(claimedAt).toBe(snapshot.history.find(row => row.field === 'claim')!.at);
      expect(JSON.parse(readFileSync(join(dir, 'release/0.2.10/checklist.json'), 'utf8'))).toEqual({ ...snapshot, items: [stored] });
    } finally {
      output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true });
      if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack;
    }
  }, 15_000);

  test('판 번호가 다른 판의 별칭과 충돌해도 실제 판 번호를 우선한다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-collision-'));
    setElanousConfigDir(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ release: { codenames: { '0.2.5': '9.9.9', '9.9.9': 'graph' } } }));
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'K1', 'real version');
      await run('status', '--version', '9.9.9', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', codename: 'graph', yellow: 1 });
      expect(listChecklist('0.2.5').items).toHaveLength(0);
      await run('status', '--version', 'graph', '--json');
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ version: '9.9.9', yellow: 1 });
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('기본 개발판·별칭 조회·씨앗 CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-alias-'));
    setElanousConfigDir(dir);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ release: { codenames: { '0.2.5': 'graph' } } }));
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const jsonOutput = spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => { lines.push(String(chunk).trim()); (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.(); return true; }) as typeof process.stdout.write);
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      const roadmap = join(dir, 'roadmap.md');
      writeFileSync(roadmap, '| K1 | 완료 증명 없는 옛 씨앗 | 🟡 |\n');
      await expect(run('seed', '--version', '0.2.5', '--from', roadmap)).rejects.toThrow('완료 증명(doneProof');
      expect(listChecklist('0.2.5')).toMatchObject({ items: [], history: [] });
      await run('add', 'K1', '별칭 조회 픽스처', '--version', '0.2.5');
      await run('status', '--version', 'graph', '--json');
      const result = JSON.parse(lines.at(-1)!);
      expect(result).toMatchObject({ version: '0.2.5', codename: 'graph', dev: devVersion(), items: [{ id: 'K1' }] });
      expect(result.history[0].dev).toBe(devVersion());
      await run('status', '--version', 'graph');
      expect(lines.at(-4)).toContain('0.2.5 (graph)');
    } finally { jsonOutput.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  });
});

test('isolated checklist ledger skips HQ adjudication and records the bypass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-hq-cli-'));
  setElanousConfigDir(dir);
  const events: Array<{ category: string; event: string; data: unknown }> = [];
  const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { events.push({ category, event, data }); });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const previous = process.exitCode;
  const hq: HqDeps = { store: { read: () => { throw new Error('HQ adjudicator contacted'); }, cas: () => { throw new Error('HQ adjudicator contacted'); } } };
  const run = async (...args: string[]) => { const cli = new Command(); registerReleaseCommands(cli, {}, {}, hq); await cli.parseAsync(['release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], { from: 'user' }); };
  try {
    process.exitCode = 0;
    await run('add', 'K1', 'Isolated');
    await run('set', 'K1', '--status', 'red', '--hq-override');
    await run('evidence', 'add', 'K1', '#proof');
    expect(listChecklist('9.9.9').items[0]).toMatchObject({ status: 'red', evidence: '#proof' });
    expect(process.exitCode).toBe(0);
    expect(events).toContainEqual({ category: 'hq.fence', event: 'skipped-isolated', data: { root: dir, command: 'release checklist set' } });
    expect(events.filter(({ category, event }) => category === 'hq.fence' && event !== 'skipped-isolated')).toEqual([]);
  } finally { process.exitCode = previous ?? 0; observation.mockRestore(); error.mockRestore(); output.mockRestore(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('actual isolated checklist CLI ignores a foreign HQ lease without an override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-hq-child-'));
  const store = fileLeaseStore(join(dir, 'hq', 'lease.json'), () => 100);
  const run = async (...args: string[]) => simCli(['--test', dir, 'release', 'checklist', '--version', '9.9.9', ...withChecklistProof(args)], {
    allowPaths: [['release', 'checklist']], stateRoot: dir, cwd: join(import.meta.dir, '..', '..'),
  });
  try {
    expect(store.cas(null, serializeLease({ holder: 'other-host', generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }))).toBe(true);
    const added = await run('add', 'K1', 'Fixture');
    expect(added.exitCode, added.stderr).toBe(0);
    expect(added.stderr).not.toContain('hq override:');
    const updated = await run('set', 'K1', '--status', 'red');
    expect(updated.exitCode, updated.stderr).toBe(0);
    expect(JSON.parse((await run('list', '--json')).stdout).items).toMatchObject([{ id: 'K1', status: 'red' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 180_000);

describe('CHECKLIST-PRED-CLEAR — set --no-predecessor', () => {
  test('clears the predecessor list, records history, and still rejects empty ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-checklist-pred-clear-'));
    setElanousConfigDir(dir);
    const quiet = spyOn(console, 'log').mockImplementation(() => {});
    const run = async (...args: string[]) => { const cmd = new Command(); registerReleaseCommands(cmd); await cmd.parseAsync(['release', 'checklist', ...withChecklistProof(args)], { from: 'user' }); };
    try {
      await run('--version', '9.9.9', 'add', 'A', '앞 칸');
      await run('--version', '9.9.9', 'add', 'B', '뒤 칸', '--predecessor', 'A');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors).toEqual(['A']);
      await run('--version', '9.9.9', 'set', 'B', '--no-predecessor');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors ?? []).toEqual([]);
      expect(JSON.stringify(checklistHistory('B'))).toContain('predecessors');
      // --predecessor 로 목록을 바꾸는 동작은 그대로 · 빈 id 는 여전히 거부
      await run('--version', '9.9.9', 'set', 'B', '--predecessor', 'A');
      expect(listChecklist('9.9.9').items.find((item) => item.id === 'B')?.predecessors).toEqual(['A']);
      await expect(run('--version', '9.9.9', 'set', 'B', '--predecessor', '')).rejects.toBeInstanceOf(CliUserError);
    } finally {
      quiet.mockRestore();
      resetElanousConfigDir();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
