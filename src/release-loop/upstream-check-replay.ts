import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { evidenceRunEnv } from './checklist-evidence-run.js';

/** Evidence request: an exact historical commit and the new, focused Bun test. */
export function replayUpstreamCheck(evidence: string, root = resolve(import.meta.dir, '../..')): string {
  const requests = [...evidence.matchAll(/^upstream-replay:\s*([0-9a-f]{40})\s+([A-Za-z0-9_./-]+\.test\.[cm]?[jt]sx?)\s*$/gmu)];
  if (requests.length !== 1) throw new Error('재생 영수 필요: upstream-replay: <실패 커밋 40자 SHA> <검사 파일>');
  const [, commit, test] = requests[0]!;
  if (!commit || !test || test.split('/').some(p => p === '..' || p === '.' || p === 'node_modules')) throw new Error('재생 영수: 잘못된 검사 경로');
  const top = resolve(root);
  const testPath = resolve(top, test);
  if (!testPath.startsWith(`${top}${sep}`) || !existsSync(testPath) || !lstatSync(testPath).isFile() || !realpathSync(testPath).startsWith(`${realpathSync(top)}${sep}`)) throw new Error('재생 영수: 검사 파일을 읽을 수 없다');
  const bytes = readFileSync(testPath);
  const git = (args: string[]) => spawnSync('git', args, { cwd: top, encoding: 'utf8', timeout: 30_000 });
  const head = git(['rev-parse', 'HEAD']);
  if (head.status !== 0 || !/^[0-9a-f]{40}$/u.test(head.stdout.trim())) throw new Error('재생 영수: 현재 커밋을 읽을 수 없다');
  const headSha = head.stdout.trim();
  const status = git(['status', '--porcelain']);
  if (status.status !== 0) throw new Error('재생 영수: 현재 작업 트리 상태를 읽을 수 없다');
  const treeState = status.stdout ? 'dirty' : 'clean';
  const old = git(['show', `${commit}:${test}`]);
  if (old.status === 0 && old.stdout === bytes.toString('utf8')) throw new Error('재생 영수: 과거 커밋 이후 새로 만들거나 변경한 검사가 아니다');
  const dir = mkdtempSync(join(tmpdir(), 'elanous-upstream-replay-'));
  try {
    const archive = join(dir, 'base.tar');
    const base = join(dir, 'base');
    mkdirSync(base);
    if (git(['archive', '--format=tar', `--output=${archive}`, commit]).status !== 0) throw new Error('재생 영수: 과거 커밋을 읽을 수 없다');
    if (spawnSync('tar', ['-xf', archive, '-C', base], { timeout: 120_000 }).status !== 0) throw new Error('재생 영수: 과거 커밋을 펼칠 수 없다');
    for (const name of ['package.json', 'bun.lock']) {
      if (!existsSync(join(base, name)) || !existsSync(join(top, name)) || !readFileSync(join(base, name)).equals(readFileSync(join(top, name))))
        throw new Error(`재생 영수: 의존성 입력이 달라 비교할 수 없다: ${name}`);
    }
    const target = join(base, test);
    let part = base;
    for (const segment of test.split('/')) {
      part = join(part, segment);
      if (lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('재생 영수: 과거 검사 경로에 심볼릭 링크가 있다');
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(testPath, target);
    if (!existsSync(join(top, 'node_modules'))) throw new Error('재생 영수: 시험 의존성이 없다');
    symlinkSync(join(top, 'node_modules'), join(base, 'node_modules'), 'dir');
    mkdirSync(join(dir, 'home')); mkdirSync(join(dir, 'tmp'));
    const env = evidenceRunEnv(process.env, dir);
    const run = (cwd: string) => spawnSync('bun', ['test', `./${test}`], { cwd, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    const current = run(top);
    const headOutput = `${current.stdout ?? ''}\n${current.stderr ?? ''}`;
    if (current.status !== 0 || !/\b[1-9]\d* pass\b/u.test(headOutput) || !/\b0 fail\b/u.test(headOutput)) throw new Error('재생 영수: 현재 검사가 통과하지 않았다');
    const historical = run(base);
    const baseOutput = `${historical.stdout ?? ''}\n${historical.stderr ?? ''}`;
    const failure = baseOutput.split(/\r?\n/u).find(line => line.startsWith('(fail) '));
    if (historical.status === null || historical.status === 0 || !/\b[1-9]\d* fail\b/u.test(baseOutput) || !failure || !/error: expect\(|AssertionError/u.test(baseOutput)) throw new Error('재생 영수: 과거 실패를 잡지 못했다');
    if (!readFileSync(testPath).equals(bytes) || git(['rev-parse', 'HEAD']).stdout.trim() !== headSha) throw new Error('재생 영수: 검사 파일 또는 현재 커밋이 재생 중 변경됐다');
    const hash = createHash('sha256').update(bytes).digest('hex');
    return `upstream-replay-receipt: commit=${commit} test=${test} sha256=${hash} head=${headSha} tree=${treeState} base=fail head=pass\nupstream-replay-failure: ${failure}`;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
