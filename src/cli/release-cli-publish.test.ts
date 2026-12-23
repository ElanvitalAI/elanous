import { describe, expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { isPrerelease, isReleaseVersion, planPublish, publishRelease, tagRelease, verifyChecksums, type ReleaseManifest, type Runner } from './release-cli.js';
import { registerReleaseCommands } from './release-cli-test-helpers.js';

function fixture() {
  const out = mkdtempSync(join(tmpdir(), 'release-cli-'));
  const dist = join(out, 'dist');
  mkdirSync(dist);
  const files = ['elanous.tgz', 'install.sh', 'install.ps1'].map((name) => {
    const body = `content of ${name}`;
    writeFileSync(join(dist, name), body);
    return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length };
  });
  writeFileSync(join(dist, 'SHA256SUMS'), files.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n');
  const manifest: ReleaseManifest = {
    version: '0.1.1', tag: 'v0.1.1', prerelease: false, publicRepo: 'ElanvitalAI/elanous', sourceRef: 'origin/main',
    sourceCommit: 'a'.repeat(40), publicCommit: 'b'.repeat(40), publicDir: join(out, 'public'), distDir: dist,
    // files = release-build 가 내는 그대로 — SHA256SUMS 는 «목록에 없다»
    files, webUi: true, e2e: { ran: true, ok: true, versionLine: `0.1.1 ${'b'.repeat(40)}` },
    preparedAt: '2026-09-25T00:00:00Z',
  };
  writeFileSync(join(out, 'release.json'), JSON.stringify(manifest));
  const notes = join(out, 'notes.md');
  writeFileSync(notes, 'notes');
  return { out, dist, manifest, notes };
}

describe('release — 버전·자산', () => {
  test('버전 모양: x.y.z 와 -rc/-alpha/-beta.N 만 · 접두 v 는 아니다', () => {
    expect(['0.1.0', '0.2.0-rc.1', '1.0.0-beta.2'].every(isReleaseVersion)).toBe(true);
    expect(['v0.1.0', '0.1', '0.1.0-dev', ''].some(isReleaseVersion)).toBe(false);
    expect(isPrerelease('0.2.0-rc.1')).toBe(true);
    expect(isPrerelease('0.2.0')).toBe(false);
  });

  test('체크섬 재대조가 바뀐 파일의 «이름»을 댄다', () => {
    const f = fixture();
    try {
      expect(verifyChecksums(f.dist)).toEqual([]);
      writeFileSync(join(f.dist, 'install.sh'), 'tampered');
      expect(verifyChecksums(f.dist)).toEqual(['install.sh']);
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });
});

function tagRunner(calls: string[], opts: { releaseFails?: boolean; tagPushFails?: boolean; local?: string; remote?: string } = {}): Runner {
  return (command, args) => {
    calls.push(`${command} ${args.join(' ')}`);
    const success = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (command === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
    if (command === 'gh' && args[1] === 'create' && opts.releaseFails) return { status: 1, stdout: '', stderr: 'release failed' };
    if (command === 'git' && args[0] === 'push' && args[2]?.startsWith('refs/tags/') && opts.tagPushFails) return { status: 1, stdout: '', stderr: 'tag push failed' };
    // 실제 git 처럼: 없는 ref 는 `--quiet` 이면 1, 아니면 128
    if (command === 'git' && args[0] === 'show-ref') return opts.local ? success(opts.local) : { status: args.includes('--quiet') ? 1 : 128, stdout: '', stderr: args.includes('--quiet') ? '' : `fatal: '${args[args.length - 1]}' - not a valid ref` };
    if (command === 'git' && args[0] === 'ls-remote') return success(opts.remote ? `${opts.remote}\trefs/tags/v0.1.1^{}\n` : '');
    if (command === 'git' && args[0] === 'rev-parse') return success(args[2]?.startsWith('refs/tags/') ? opts.local : 'a'.repeat(40));
    return success();
  };
}

describe('release publish — 되돌릴 수 없으니 기본은 «보기만»', () => {
  test('계획: 공개 커밋 푸시 → 태그 릴리스(자산 전부 · 공개 커밋을 target · prerelease 면 표시)', () => {
    const f = fixture();
    try {
      const steps = planPublish(f.manifest, f.notes);
      expect(steps.map((s) => s.command)).toEqual(['git', 'gh']);
      expect(steps[0]!.args).toEqual(['push', 'origin', 'HEAD:main']);
      expect(steps[1]!.args).toContain('--target');
      expect(steps[1]!.args[steps[1]!.args.indexOf('--target') + 1]).toBe('b'.repeat(40));
      expect(steps[1]!.args).not.toContain('--prerelease');
      const preSteps = planPublish({ ...f.manifest, version: '0.2.18-rc.0', tag: 'v0.2.18-rc.0', prerelease: true }, f.notes);
      const pre = preSteps[1]!.args;
      expect(pre).toContain('--prerelease');
      expect(pre).toContain('--latest=false');
      expect(pre).toContain('--verify-tag');
      // RELEASE-REHEARSAL-RC public push: release/<v> branch ⊕ tag, atomically — never public main.
      expect(preSteps[0]!.args).toEqual(['push', '--atomic', 'origin', `${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0`, `${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`]);
      expect(preSteps.flatMap((s) => s.args).some((a) => /(^|:)(refs\/heads\/)?main$/.test(a))).toBe(false);
      expect(steps[1]!.args).not.toContain('--verify-tag');
      expect(pre[pre.indexOf('--title') + 1]).toEndWith('(pre-release)');
      expect(steps[1]!.args).not.toContain('--latest=false');
      // ⛔ 설치기가 읽는 SHA256SUMS 를 반드시 올린다(release-build 의 files 에는 없다)
      expect(steps[1]!.args).toContain(join(f.dist, 'SHA256SUMS'));
      expect(steps[1]!.args.filter((a) => a.startsWith(f.dist))).toHaveLength(4);
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('--yes 없으면 아무것도 실행하지 않는다 · 이미 있는 태그는 거부 · 자산이 바뀌었으면 거부', async () => {
    const f = fixture();
    const calls: string[] = [];
    const noRelease: Runner = (c, a) => { calls.push(`${c} ${a[0]} ${a[1]}`); return { status: c === 'gh' && a[1] === 'view' ? 1 : 0, stdout: '', stderr: '' }; };
    try {
      const dry = await publishRelease({ dir: f.out, notesFile: f.notes, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, noRelease);
      expect(dry.published).toBe(false);
      expect(calls).toEqual(['gh release view']);
      const exists: Runner = () => ({ status: 0, stdout: '', stderr: '' });
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, exists)).rejects.toThrow('이미 있는 릴리스');
      writeFileSync(join(f.dist, 'elanous.tgz'), 'changed');
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, noRelease)).rejects.toThrow('elanous.tgz');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('--yes 면 공개 성공 뒤 원본 주석 태그를 push 하고 인스턴스에 0600 판 기록을 남긴다', async () => {
    const f = fixture();
    const calls: string[] = [];
    const observations: Array<{ category: string; event: string; data: unknown }> = [];
    const observation = spyOn(debug, 'log').mockImplementation((category, event, data) => { observations.push({ category, event, data }); });
    // The machine release ledger is real state (the next gate reads it) — a test must never write there.
    const realRecord = join(releaseLedgerRoot(), 'release', '0.1.1', 'release.json');
    const realBefore = existsSync(realRecord) ? statSync(realRecord).mtimeMs : null;
    try {
      const r = await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls));
      expect(r.published).toBe(true);
      expect(existsSync(realRecord) ? statSync(realRecord).mtimeMs : null).toBe(realBefore);
      const published = calls.findIndex((c) => c.startsWith('gh release create'));
      const tagged = calls.findIndex((c) => c.startsWith('git tag -a v0.1.1 '));
      expect(published).toBeGreaterThan(calls.findIndex((c) => c === 'git push origin HEAD:main'));
      expect(tagged).toBeGreaterThan(published);
      expect(calls[tagged]).toBe(`git tag -a v0.1.1 ${'a'.repeat(40)} -m elanous v0.1.1`);
      expect(calls).toContain('git push origin refs/tags/v0.1.1:refs/tags/v0.1.1');
      const path = join(f.out, 'release', '0.1.1', 'release.json');
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ ...f.manifest, publishedAt: expect.any(String) });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(observations).toContainEqual({ category: 'release.publish', event: 'tagged', data: { version: '0.1.1', commit: 'a'.repeat(40) } });
    } finally { observation.mockRestore(); rmSync(f.out, { recursive: true, force: true }); }
  });

  test('RELEASE-REHEARSAL-RC: an rc publication pushes release/<v> ⊕ its tag and never public main; the GitHub release uses that tag', async () => {
    const f = fixture();
    const rc = { ...f.manifest, version: '0.2.18-rc.0', tag: 'v0.2.18-rc.0', prerelease: true };
    writeFileSync(join(f.out, 'release.json'), JSON.stringify(rc));
    const calls: string[] = [];
    try {
      // Without --yes: the plan shows the branch ⊕ tag target and runs nothing but the read-only release lookup.
      const lines: string[] = [];
      const plan = await publishRelease({ dir: f.out, notesFile: f.notes, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: (l) => { lines.push(l); } }, tagRunner(calls));
      expect(plan.published).toBe(false);
      expect(calls).toEqual(['gh release view v0.2.18-rc.0 --repo ElanvitalAI/elanous']);
      expect(lines.join('\n')).toContain(`git push --atomic origin ${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0 ${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`);
      expect(lines.join('\n')).toContain('--verify-tag');
      expect(lines.join('\n')).not.toContain('HEAD:main');
      calls.length = 0;
      const r = await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls));
      expect(r.published).toBe(true);
      const pushes = calls.filter((c) => c.startsWith('git push'));
      expect(pushes[0]).toBe(`git push --atomic origin ${'b'.repeat(40)}:refs/heads/release/0.2.18-rc.0 ${'b'.repeat(40)}:refs/tags/v0.2.18-rc.0`);
      expect(pushes.some((c) => /\bHEAD:main\b|:refs\/heads\/main\b/.test(c))).toBe(false);
      const create = calls.find((c) => c.startsWith('gh release create v0.2.18-rc.0 '))!;
      expect(calls.indexOf(create)).toBeGreaterThan(calls.indexOf(pushes[0]!));
      expect(create).toContain('--prerelease --latest=false --verify-tag');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('공개 릴리스 실패면 내부 태그와 판 기록은 없다', async () => {
    const f = fixture();
    const calls: string[] = [];
    try {
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, { releaseFails: true }))).rejects.toThrow('release failed');
      expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push origin refs/tags/'))).toHaveLength(0);
      expect(() => readFileSync(join(f.out, 'release', '0.1.1', 'release.json'))).toThrow();
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('내부 태그 push 실패면 판 기록을 남기지 않는다', async () => {
    const f = fixture();
    const calls: string[] = [];
    try {
      await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, { tagPushFails: true }))).rejects.toThrow('tag push failed');
      expect(calls.some((c) => c.startsWith('git tag -a v0.1.1 '))).toBe(true);
      expect(() => readFileSync(join(f.out, 'release', '0.1.1', 'release.json'))).toThrow();
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('로컬 또는 origin 태그가 다른 원본이면 공개·태그 변경 전에 거부한다', async () => {
    const f = fixture();
    try {
      for (const conflict of [{ local: 'b'.repeat(40) }, { remote: 'b'.repeat(40) }]) {
        const calls: string[] = [];
        await expect(publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: f.out, ledgerRoot: f.out, log: () => {} }, tagRunner(calls, conflict))).rejects.toThrow('태그 충돌');
        expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push ') || c.startsWith('gh release create'))).toHaveLength(0);
      }
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('같은 원본이면 태그 생성·push 는 각각 멱등이다', async () => {
    const f = fixture();
    try {
      const calls: string[] = [];
      await tagRelease({ version: '0.1.1', source: 'a'.repeat(40), repoRoot: f.out, yes: true, log: () => {} }, tagRunner(calls, { local: 'a'.repeat(40), remote: 'a'.repeat(40) }));
      expect(calls.filter((c) => c.startsWith('git tag ') || c.startsWith('git push '))).toHaveLength(0);
      const missingRemote: string[] = [];
      await tagRelease({ version: '0.1.1', source: 'a'.repeat(40), repoRoot: f.out, yes: true, log: () => {} }, tagRunner(missingRemote, { local: 'a'.repeat(40) }));
      expect(missingRemote.filter((c) => c.startsWith('git tag '))).toHaveLength(0);
      expect(missingRemote).toContain('git push origin refs/tags/v0.1.1:refs/tags/v0.1.1');
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('release tag CLI: --yes 없는 소급 판은 한 줄 계획 · exit 0 · 태그 미생성', async () => {
    const cli = new Command();
    registerReleaseCommands(cli);
    const lines: string[] = [];
    const output = spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    try {
      await cli.parseAsync(['release', 'tag', '--version', '0.2.2', '--source', '0a3902fb104f8d0501811a5402d1455b7d0e1a77'], { from: 'user' });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('v0.2.2 → 0a3902fb104f8d0501811a5402d1455b7d0e1a77');
      expect(process.exitCode ?? 0).toBe(0);
    } finally { output.mockRestore(); }
  });

  test('release tag --yes 없으면 계획만 · 버전/커밋 유효성 검사', async () => {
    const calls: string[] = [];
    const lines: string[] = [];
    expect(await tagRelease({ version: '0.2.2', source: '0a3902fb104f8d0501811a5402d1455b7d0e1a77', log: (line) => lines.push(line) }, tagRunner(calls))).toEqual({ tagged: false });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('v0.2.2 → 0a3902fb104f8d0501811a5402d1455b7d0e1a77');
    expect(calls).toHaveLength(0);
    await expect(tagRelease({ version: 'v0.2.2', source: 'a'.repeat(40) }, tagRunner(calls))).rejects.toThrow('버전 모양');
    await expect(tagRelease({ version: '0.2.2', source: 'HEAD' }, tagRunner(calls))).rejects.toThrow('커밋 SHA');
  });


  test('publish persists identical 0600 release metadata in the machine ledger and worktree universe', async () => {
    const f = fixture();
    const ledgerRoot = join(f.out, 'machine-ledger');
    const instanceRoot = join(f.out, 'worktree-universe');
    try {
      expect((await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot, ledgerRoot, log: () => {} }, tagRunner([]))).published).toBe(true);
      const paths = [ledgerRoot, instanceRoot].map((root) => join(root, 'release/0.1.1/release.json'));
      expect(readFileSync(paths[0]!, 'utf8')).toBe(readFileSync(paths[1]!, 'utf8'));
      for (const path of paths) {
        expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ sourceCommit: f.manifest.sourceCommit, publishedAt: expect.any(String) });
        expect(statSync(path).mode & 0o777).toBe(0o600);
      }
    } finally { rmSync(f.out, { recursive: true, force: true }); }
  });

  test('explicit config directory prevents publish from writing to another ledger universe', async () => {
    const f = fixture();
    const instanceRoot = join(f.out, 'explicit-universe');
    const other = join(f.out, 'outside-ledger');
    setElanousConfigDir(instanceRoot);
    try {
      expect((await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot, ledgerRoot: other, log: () => {} }, tagRunner([]))).published).toBe(true);
      expect(existsSync(join(instanceRoot, 'release/0.1.1/release.json'))).toBe(true);
      expect(existsSync(join(other, 'release/0.1.1/release.json'))).toBe(false);
      await publishRelease({ dir: f.out, notesFile: f.notes, yes: true, repoRoot: f.out, instanceRoot: other, ledgerRoot: other, log: () => {} }, tagRunner([]));
      expect(existsSync(join(other, 'release/0.1.1/release.json'))).toBe(false);
    } finally { resetElanousConfigDir(); rmSync(f.out, { recursive: true, force: true }); }
  });

});

// 09-30: 이 파일의 publish 시험이 ledgerRoot 를 안 넘겨 `releaseLedgerRoot()` = 본집 `~/.elanous` 에 가짜 0.1.1 release.json 을 썼다
// (진짜 v0.1.1 기록을 덮어 released 해석이 0.1.1 로 틀어졌다). 모든 publishRelease 호출은 두 뿌리를 시험 폴더로 못 박는다.
test('every publishRelease call in this file pins both instanceRoot and ledgerRoot, so no run can write the production ledger', () => {
  const source = readFileSync(import.meta.path, 'utf8');
  const calls = [...source.matchAll(/publishRelease\(\{([^}]*)\}/g)].map((m) => m[1]!);
  expect(calls.length).toBeGreaterThan(5);
  expect(calls.filter((args) => !/\binstanceRoot\b/.test(args) || !/\bledgerRoot\b/.test(args))).toEqual([]);
});
