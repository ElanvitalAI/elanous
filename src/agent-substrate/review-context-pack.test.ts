import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REVIEW_CONTEXT_PACK_CAP_BYTES,
  buildReviewContextPack,
  deadExportWarningLines,
  renderReviewContextPack,
  sharedPrFacts,
  spawnReviewContextPackGh,
} from './review-context-pack';
import { ghGovernorPolicyPath, liveGhGovernorPolicy } from '../kit/gh-governor/index';
import { localGitLatestPath, snapshotPath } from '../kit/gh-governor/open-pr-snapshot';

/**
 * 무대: fake-bin fake gh — PATH 위의 `gh` 를 가짜 실행 파일로 바꾼다.
 * 생산 기본 실행기(spawnReviewContextPackGh)가 그대로 PATH 를 지나므로, 주입 seam 만이 아니라
 * 실제 호출 경로가 시험된다.
 */
const TARGET_FILE = 'src/agent-substrate/self-review-cli.ts';

interface Stage {
  root: string;
  fakeDir: string;
  binDir: string;
  restore: () => void;
}

const stages: Stage[] = [];

function makeStage(): Stage {
  const root = mkdtempSync(join(tmpdir(), 'review-context-pack-'));
  const binDir = join(root, 'fake-bin');
  const fakeDir = join(root, 'fake-gh');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(fakeDir, { recursive: true });
  mkdirSync(join(root, 'release'), { recursive: true });
  const decisionMark = String.fromCodePoint(0x1f451);
  writeFileSync(join(root, 'AGENTS.md'), [
    '# Repository Collaboration Rules',
    '## ⭐ 제1원칙',
    '⭐⭐ **문법 = `SCQA`** — 운영 규칙.',
    `- ${decisionMark} 2026-10-25 16:1x «리뷰어가 이번 판·출시 목표·현재 작업 중인 맥락을 받아 근시안적 리뷰가 안 되게»`,
    `- ${decisionMark} 10-18 수용선: 새 코드는 실제 생산 진입점에서 호출되게 배선한다`,
  ].join('\n'), 'utf8');
  writeFileSync(join(root, 'release', 'next.md'), '0.2.39 판 — REVIEW-CONTEXT-PACK 칸 · 다음 착지 열차 금요일', 'utf8');
  const now = Date.now();
  writeFileSync(join(fakeDir, 'view.json'), JSON.stringify({
    number: 42,
    title: 'self review: 리뷰 맥락 팩',
    body: [
      '# PR — REVIEW-CONTEXT-PACK',
      '[OP · 0.2.39 칸 REVIEW-CONTEXT-PACK · TASK-AGENT(OP 디스패처)]',
      '- 완료 경계 코드: self review 가 맥락 팩 다섯 갈래를 만들어 리뷰 프롬프트에 싣고, 끄는 플래그(--no-context-pack)가 있다.',
      '- 완료 경계 증거 명령: bun test src/agent-substrate/review-context-pack.test.ts',
    ].join('\n'),
  }), 'utf8');
  writeFileSync(join(fakeDir, 'open.json'), JSON.stringify([
    { number: 42, title: '자기 자신', files: [TARGET_FILE] },
    { number: 77, title: '칸 경계 겹침 PR', files: [TARGET_FILE, 'src/other.ts'] },
    { number: 78, title: '무관 PR', files: ['docs/unrelated.md'] },
  ]), 'utf8');
  writeFileSync(join(fakeDir, 'merged.json'), JSON.stringify([
    { number: 90, title: '이틀 전 착지', mergedAt: new Date(now - 48 * 3_600_000).toISOString(), files: [TARGET_FILE] },
    { number: 99, title: '세 시간 전 착지', mergedAt: new Date(now - 3 * 3_600_000).toISOString(), files: [TARGET_FILE] },
  ]), 'utf8');
  const ghPath = join(binDir, 'gh');
  writeFileSync(ghPath, [
    '#!/bin/sh',
    'set -u',
    'if [ -n "${FAKE_GH_FAIL_ALL:-}" ]; then echo "gh: not authenticated" >&2; exit 1; fi',
    'case "$*" in',
    '  *"pr view"*) cat "${FAKE_GH_DIR:-/nonexistent}/view.json" ;;',
    '  *) echo "fake gh: unexpected args: $*" >&2; exit 2 ;;',
    'esac',
  ].join('\n'), 'utf8');
  chmodSync(ghPath, 0o755);

  const previousPath = process.env.PATH ?? '';
  const previousDir = process.env.FAKE_GH_DIR;
  const previousFailAll = process.env.FAKE_GH_FAIL_ALL;
  const previousFailOverlap = process.env.FAKE_GH_FAIL_OVERLAP;
  process.env.PATH = `${binDir}:${previousPath}`;
  process.env.FAKE_GH_DIR = fakeDir;
  delete process.env.FAKE_GH_FAIL_ALL;
  delete process.env.FAKE_GH_FAIL_OVERLAP;

  const stage: Stage = {
    root,
    fakeDir,
    binDir,
    restore: () => {
      process.env.PATH = previousPath;
      if (previousDir === undefined) delete process.env.FAKE_GH_DIR; else process.env.FAKE_GH_DIR = previousDir;
      if (previousFailAll === undefined) delete process.env.FAKE_GH_FAIL_ALL; else process.env.FAKE_GH_FAIL_ALL = previousFailAll;
      if (previousFailOverlap === undefined) delete process.env.FAKE_GH_FAIL_OVERLAP; else process.env.FAKE_GH_FAIL_OVERLAP = previousFailOverlap;
      rmSync(root, { recursive: true, force: true });
    },
  };
  stages.push(stage);
  return stage;
}

let stage: Stage;

beforeEach(() => {
  stage = makeStage();
});

afterEach(() => {
  stage.restore();
  const index = stages.indexOf(stage);
  if (index >= 0) stages.splice(index, 1);
});

function pack() {
  return buildReviewContextPack({
    pr: '42',
    files: [TARGET_FILE],
    rootDir: stage.root,
    gh: spawnReviewContextPackGh(),
    shared: () => {
      if (process.env.FAKE_GH_FAIL_OVERLAP) return { open: { why: 'rate limited' }, landed: { why: 'no main' } };
      const read = (name: string) => JSON.parse(readFileSync(join(stage.fakeDir, name), 'utf8'));
      return { open: { rows: read('open.json'), missing: 0, at: 'T1' }, landed: { rows: read('merged.json'), at: 'T2' } };
    },
  });
}

describe('REVIEW-CONTEXT-PACK', () => {
  it('겹치는 PR 하나·24h 착지 하나가 있는 PR → 팩에 칸 경계·겹침 줄·결정 줄이 들어간다', () => {
    const built = pack();
    const text = built.text;
    expect(text).toContain('칸 경계:');
    expect(text).toContain('REVIEW-CONTEXT-PACK');
    expect(text).toContain('겹침: #77');
    expect(text).toContain('겹침: main 착지 #99');
    expect(text).toContain('결정:');
    expect(text).toContain('must-fix:');
    // 24h 창 밖 착지(48h 전)와 무관 PR 은 싣지 않는다.
    expect(text).not.toContain('#90');
    expect(text).not.toContain('#78');
    expect(built.branches.map((branch) => branch.status)).toEqual([
      'measured', 'measured', 'measured', 'measured', 'measured',
    ]);
  });

  it('본부 사본이 있으면 겹침은 GitHub 목록 없이 나오고, 사본이 낡았거나 없으면 하나만 묻는다', async () => {
    const now = Date.now(), policy = liveGhGovernorPolicy(ghGovernorPolicyPath())!, target = { slug: 'acme/widget' };
    const repo = join(stage.root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } });
      if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
    };
    let when = new Date(now - 48 * 3_600_000).toISOString();
    git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', 'https://github.com/acme/widget.git');
    git('commit', '-q', '--allow-empty', '-m', '이틀 전 착지 (#90)');
    when = new Date(now - 3 * 3_600_000).toISOString();
    git('commit', '-q', '--allow-empty', '-m', '로컬 main 의 착지 (#98)'); git('commit', '-q', '--allow-empty', '-m', '번호 없는 커밋');
    mkdirSync(join(stage.root, 'gh-governor'), { recursive: true });
    const copy = (ageMs: number) => writeFileSync(snapshotPath(stage.root, target), JSON.stringify({ v: 1, slug: target.slug, fetchedAt: now - ageMs, by: 1,
      prs: [{ number: 42, headRefOid: 'a'.repeat(40), title: '자기 자신', files: [{ path: TARGET_FILE }] }, { number: 71, headRefOid: 'b'.repeat(40), title: '사본의 겹침 PR', files: [{ path: TARGET_FILE }] }],
      skipped: [{ number: 72, head: 'c'.repeat(40), why: 'files-unreadable' }] }));
    const main = (ageMs: number) => writeFileSync(localGitLatestPath(stage.root, target), JSON.stringify({ v: 1, slug: target.slug, repo, mainRef: 'refs/heads/main', mainSha: git('rev-parse', 'HEAD'),
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: {}, lastOkAt: now - ageMs, lastTryAt: now - ageMs, lastError: null }));
    const asked: string[] = [];
    const lines = () => {
      asked.length = 0;
      const real = spawnReviewContextPackGh();
      const built = buildReviewContextPack({ pr: '42', prTitle: 't', prBody: 'b', files: [TARGET_FILE], rootDir: stage.root,
        gh: (args) => { asked.push(args.join(' ')); return real(args); },
        shared: () => sharedPrFacts(repo, () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'HTTP 502' }), { stateRoot: stage.root, now: () => now, policy, sleep: () => {} }) });
      return built.branches.find((branch) => branch.id === 'overlap')!.lines.join('\n');
    };
    copy(60_000); main(60_000);
    const local = lines();
    expect(asked.filter((a) => a.startsWith('pr list'))).toEqual([]);
    expect(local).toContain('#71 사본의 겹침 PR'); expect(local).not.toContain('#42'); expect(local).toContain('1건은 파일 목록을 읽지 못해');
    expect(local).toContain('main 착지 #98 로컬 main 의 착지 (3.0h 전 main)'); expect(local).not.toContain('#90');
    const at = new Date(now - 60_000).toISOString();
    expect(local).toContain(`열린 PR 사본 ${at} · 로컬 main ${at}`);

    // 낡은 사본: 리뷰 셋이 함께 와도 잠금을 쥔 하나만 묻고, 그 답이 모두의 사본이 된다
    const script = join(stage.root, 'reader.ts'), log = join(stage.root, 'asked.log');
    writeFileSync(script, `import { appendFileSync } from 'node:fs';
      import { sharedPrFacts } from ${JSON.stringify(join(import.meta.dir, 'review-context-pack.ts'))};
      import { ghGovernorPolicyPath, liveGhGovernorPolicy } from ${JSON.stringify(join(import.meta.dir, '../kit/gh-governor/index.ts'))};
      const facts = sharedPrFacts(${JSON.stringify(repo)}, (args) => {
        const list = args[1] === 'list'; appendFileSync(${JSON.stringify(log)}, args.slice(0, 2).join(' ') + '\\n');
        if (list) Bun.sleepSync(1500); // 출처: 이 시험 — 나머지 둘이 그동안 함께 온다
        return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify(list ? [{ number: 73, headRefOid: 'd'.repeat(40), changedFiles: 1, title: '새 사본의 PR', state: 'OPEN' }]
          : { data: { repository: { p73: { headRefOid: 'd'.repeat(40), changedFiles: 1, files: { nodes: [{ path: 'x.ts' }], pageInfo: { hasNextPage: false } } } } } }) };
      }, { stateRoot: ${JSON.stringify(stage.root)}, now: Date.now, policy: liveGhGovernorPolicy(ghGovernorPolicyPath())! });
      console.log(JSON.stringify('rows' in facts.open ? facts.open.rows.map(r => r.number) : facts.open));`);
    copy(policy.snapshot.staleMaxSec * 1000);
    const readers = [1, 2, 3].map(() => Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'inherit' }));
    const said = await Promise.all(readers.map(async (r) => (await new Response(r.stdout).text()).trim()));
    expect(said).toEqual(['[73]', '[73]', '[73]']);
    expect(readFileSync(log, 'utf8').split('\n').filter((line) => line === 'pr list').length).toBe(1);

    // 물을 수도 없으면 그쪽만 «미측정» 이고 GitHub 목록으로 새지 않는다
    copy(policy.snapshot.staleMaxSec * 1000);
    const halfBlind = lines();
    expect(halfBlind).toContain('#98 로컬 main 의 착지'); expect(halfBlind).toContain('열린 PR 사본 미측정: gh pr list');
    expect(asked.filter((a) => a.startsWith('pr list'))).toEqual([]);
    copy(60_000); rmSync(localGitLatestPath(stage.root, target));
    expect(lines()).toContain('로컬 main 미측정: 동기화된 로컬 main 이 없다');
    expect(asked.filter((a) => a.startsWith('pr list'))).toEqual([]);

    // 사본 장치가 없는 서버: 열린 PR 은 «미측정», 착지는 이 저장소가 받은 main 이 답하고 아무것도 묻지 않는다
    const noAsk = () => { throw new Error('asked GitHub'); };
    expect(sharedPrFacts(repo, noAsk, null)).toEqual({ open: { why: '이 호스트에 본부 사본이 없다' }, landed: { why: '동기화된 로컬 main 이 없다' } });
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect(sharedPrFacts(repo, noAsk, null).landed).toMatchObject({ rows: [{ number: 98, title: '로컬 main 의 착지' }], at: new Date(Math.floor((now - 3 * 3_600_000) / 1000) * 1000).toISOString() });
  }, 30_000);

  it('두 사본을 모두 못 읽으면 ④ 겹침 갈래만 미측정이고 근거 줄은 남는다', () => {
    process.env.FAKE_GH_FAIL_OVERLAP = '1';
    const built = pack();
    const byId = new Map(built.branches.map((branch) => [branch.id, branch]));
    expect(byId.get('overlap')?.status).toBe('unmeasured');
    expect(byId.get('overlap')?.reason ?? '').toContain('rate limited');
    expect(byId.get('cell')?.status).toBe('measured');
    expect(byId.get('decisions')?.status).toBe('measured');
    expect(byId.get('release')?.status).toBe('measured');
    expect(byId.get('must-fix')?.status).toBe('measured');
    expect(built.text).toContain('겹침의 근거 시각: 열린 PR 사본 미측정: rate limited · 로컬 main 미측정: no main');
    expect(built.text).toContain('칸 경계:');
    expect(built.text).toContain('결정:');
  });

  it('gh 전면 실패 → gh 를 쓰는 갈래(①)만 미측정, 겹침·문서·must-fix 갈래는 남는다', () => {
    process.env.FAKE_GH_FAIL_ALL = '1';
    const built = pack();
    const byId = new Map(built.branches.map((branch) => [branch.id, branch]));
    expect(byId.get('cell')?.status).toBe('unmeasured');
    expect(byId.get('overlap')?.status).toBe('measured');
    expect(byId.get('decisions')?.status).toBe('measured');
    expect(byId.get('release')?.status).toBe('measured');
    expect(byId.get('must-fix')?.status).toBe('measured');
  });

  it('문서가 없으면 그 갈래만 미측정이다', () => {
    const built = buildReviewContextPack({
      pr: '42',
      files: [TARGET_FILE],
      rootDir: stage.root,
      decisionsDoc: join('docs', 'missing.md'),
      gh: spawnReviewContextPackGh(),
    });
    const byId = new Map(built.branches.map((branch) => [branch.id, branch]));
    expect(byId.get('decisions')?.status).toBe('unmeasured');
    expect(byId.get('decisions')?.reason ?? '').toContain('문서 없음');
    expect(byId.get('release')?.status).toBe('measured');
  });

  it('6KB 상한 — 넘치면 잘라 표시하고 상한 안에 머문다', () => {
    const branches = Array.from({ length: 5 }, (_, index) => ({
      id: 'must-fix' as const,
      title: `갈래 ${index}`,
      status: 'measured' as const,
      lines: Array.from({ length: 40 }, () => 'x'.repeat(200)),
    }));
    const rendered = renderReviewContextPack(branches, REVIEW_CONTEXT_PACK_CAP_BYTES);
    expect(rendered.truncated).toBe(true);
    expect(rendered.unmeasuredBranchIds.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(rendered.text, 'utf8')).toBeLessThanOrEqual(REVIEW_CONTEXT_PACK_CAP_BYTES);
    expect(rendered.text).toContain('6KB 상한');
  });

  it('잘린 갈래와 뒤의 미포함 갈래는 구조 결과도 미측정이다', () => {
    const built = buildReviewContextPack({
      pr: '42',
      prTitle: '칸 절단 시험',
      prBody: '칸: CONTEXT\n완료 경계: pack 주입',
      files: [],
      rootDir: stage.root,
      capBytes: 1024,
      readFile: () => Array.from({ length: 8 }, () => '출시 필수 칸 정보 '.repeat(12)).join('\n'),
      gh: () => ({ ok: true, stdout: '[]' }),
    });
    const byId = new Map(built.branches.map((branch) => [branch.id, branch]));
    expect(built.truncated).toBe(true);
    expect(byId.get('release')?.status).toBe('unmeasured');
    expect(byId.get('release')?.reason).toContain('상한');
    expect(byId.get('decisions')?.status).toBe('unmeasured');
  });

  it('죽은 export 경고 JSON 은 파일:줄로 팩에 붙고, 없으면 생략한다', () => {
    const report = join(stage.root, 'dead-export-warn.json');
    writeFileSync(report, JSON.stringify({
      status: 'WARN',
      warnings: [{ file: 'src/a.ts', line: 12, name: 'chooseSeatPull' }],
    }));
    const lines = deadExportWarningLines({ pr: '1', deadExportReportPath: report });
    expect(lines).toEqual(['src/a.ts:12 chooseSeatPull']);
    const built = buildReviewContextPack({
      pr: '42',
      prTitle: '칸 경고',
      prBody: '칸: DEAD-EXPORT\n완료 경계: 경고만',
      files: [],
      rootDir: stage.root,
      deadExportReportPath: report,
      gh: () => ({ ok: true, stdout: '[]' }),
    });
    expect(built.text).toContain('죽은 export 경고');
    expect(built.text).toContain('src/a.ts:12 chooseSeatPull');
    expect(deadExportWarningLines({ pr: '1' })).toEqual([]);
  });

  it('갈래는 문서·gh 순서와 무관하게 독립 실패한다(gh 실행 파일이 없어도 팩은 나온다)', () => {
    process.env.PATH = join(stage.root, 'empty-bin');
    const built = pack();
    expect(built.text.length).toBeGreaterThan(0);
    expect(built.text).toContain('must-fix:');
    const byId = new Map(built.branches.map((branch) => [branch.id, branch]));
    expect(byId.get('cell')?.status).toBe('unmeasured');
    expect(byId.get('overlap')?.status).toBe('measured');
  });
});

  it('#38412 r5 — head·pr 키가 다른 낡은 경고 리포트는 재사용 오염으로 버린다', () => {
    const report = join(stage.root, 'dead-export-warn.json');
    const full = '0123456789abcdef0123456789abcdef01234567';
    const warn = [{ file: 'src/a.ts', line: 12, name: 'chooseSeatPull' }];
    writeFileSync(report, JSON.stringify({ status: 'WARN', head: 'f'.repeat(40), warnings: warn }));
    expect(deadExportWarningLines({ pr: '1', deadExportReportPath: report, reviewHead: full })).toEqual([]);
    writeFileSync(report, JSON.stringify({ status: 'WARN', head: full.slice(0, 12), warnings: warn }));
    expect(deadExportWarningLines({ pr: '1', deadExportReportPath: report, reviewHead: full })).toEqual(['src/a.ts:12 chooseSeatPull']);
    writeFileSync(report, JSON.stringify({ status: 'WARN', warnings: warn }));
    expect(deadExportWarningLines({ pr: '1', deadExportReportPath: report, reviewHead: full })).toEqual([]);
    writeFileSync(report, JSON.stringify({ status: 'WARN', head: full, pr: '9', warnings: warn }));
    expect(deadExportWarningLines({ pr: '1', deadExportReportPath: report, reviewHead: full })).toEqual([]);
    const built = buildReviewContextPack({
      pr: '42', prTitle: '칸 경고', prBody: '칸: DEAD-EXPORT\n완료 경계: 경고만', files: [],
      rootDir: stage.root, deadExportReportPath: report, reviewHead: 'e'.repeat(40),
      gh: () => ({ ok: true, stdout: '[]' }),
    });
    expect(built.text).not.toContain('src/a.ts:12 chooseSeatPull');
    writeFileSync(report, JSON.stringify({ status: 'WARN', warnings: warn }));
    expect(deadExportWarningLines({ pr: '1', deadExportReportPath: report })).toEqual(['src/a.ts:12 chooseSeatPull']);
  });
