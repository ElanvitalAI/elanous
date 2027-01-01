import { GLM_MODEL } from '../../src/kit/resource-facts/glm-model.js';
import { setDefaultTimeout, afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { commandRunner, graphDocs, runDocs } from './docs-node.js';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-node-'));
  scratch.push(root);
  const state = join(root, 'state');
  const notesDir = join(root, 'release/public/docs/releases');
  const docsDir = join(root, 'release/public/docs');
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  mkdirSync(notesDir, { recursive: true });
  mkdirSync(join(root, 'website'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }],
    deferred: [{ sha: 'later', reason: 'release-target-later' }], escalate: [],
  }));
  writeFileSync(join(root, 'website/pages.json'), JSON.stringify({ categories: [], pages: [
    { id: 'intro', title: 'Intro' }, { id: 'releases/9.9.8', title: '9.9.8' }, { id: 'other', title: 'Other' },
  ] }, null, 2) + '\n');
  writeFileSync(join(docsDir, 'architecture.md'), '🟡 on main — next release\n🔄 in progress\n📋 designed\n');
  writeFileSync(join(docsDir, 'harness.md'), '🟡 on main, in the next release\n');
  writeFileSync(join(docsDir, 'intro.md'), 'No marker here.\n');
  mkdirSync(join(docsDir, 'guides/deep'), { recursive: true });
  writeFileSync(join(docsDir, 'guides/deep/tutorial.md'), '🟡 on main — next release\n🔄 in progress\n');
  const context = join(root, 'context.json');
  writeFileSync(context, JSON.stringify({ input: { version: '9.9.9', base: root } }));
  const run = (args: string[], graph: 'file' | 'inline' | false = false) => {
    const result = spawnSync(process.execPath, [resolve(import.meta.dir, 'docs-node.ts'), ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_GRAPH_CONTEXT: graph === 'file' ? context : graph === 'inline' ? readFileSync(context, 'utf8') : '' },
    });
    return { status: result.status, output: JSON.parse(result.stdout.trim()), stderr: result.stderr };
  };
  return { root, run, notesDir, docsDir };
}

test('CLI writes IN-only release notes, flips every public-doc marker, and registers a page once', () => {
  const { root, docsDir, notesDir, run } = fixture();
  const first = run(['--version', '9.9.9', '--base', root, '--json']);
  expect(first.status).toBe(0);
  expect(first.output).toMatchObject({ outcome: 'ok', version: '9.9.9' });
  const notes = readFileSync(join(notesDir, '9.9.9.md'), 'utf8');
  expect(notes).toContain('## Behavior changes\n\n- New behavior');
  expect(notes).not.toContain('github.com');
  expect(notes).not.toContain('later');
  expect(readFileSync(join(docsDir, 'architecture.md'), 'utf8')).toBe('✅ in v9.9.9\n🔄 in progress\n📋 designed\n');
  expect(readFileSync(join(docsDir, 'harness.md'), 'utf8')).toBe('✅ in v9.9.9\n');
  expect(readFileSync(join(docsDir, 'guides/deep/tutorial.md'), 'utf8')).toBe('✅ in v9.9.9\n🔄 in progress\n');
  expect(first.output.flipped).toContain(join(docsDir, 'guides/deep/tutorial.md'));
  const pages = JSON.parse(readFileSync(join(root, 'website/pages.json'), 'utf8'));
  expect(pages.pages.slice(0, 3).map((page: { id: string }) => page.id)).toEqual(['intro', 'releases/9.9.9', 'releases/9.9.8']);
  expect(pages.pages[1]).toMatchObject({ slug: '/releases/9-9-9', source: 'release/public/docs/releases/9.9.9.md', since: '9.9.9' });
  const before = readFileSync(join(root, 'website/pages.json'), 'utf8');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  expect(readFileSync(join(root, 'website/pages.json'), 'utf8')).toBe(before);
  writeFileSync(join(notesDir, '9.9.9.md'), 'Curated release notes.\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  expect(readFileSync(join(notesDir, '9.9.9.md'), 'utf8')).toBe('Curated release notes.\n');
});

test('RELEASE-LINE-0-4: 0.4.1 registers /releases/0-4-1 and release/public/docs/releases/0.4.1.md', () => {
  const { root, notesDir, run } = fixture();
  mkdirSync(join(root, 'state/release/0.4.1'), { recursive: true });
  writeFileSync(join(root, 'state/release/0.4.1/manifest.json'), JSON.stringify({
    version: '0.4.1', baseline: { ref: 'v0.3.40', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: 'Title', line: 'Release line 0.4.1 start', kind: 'feat', docs: 'present', prNumber: 42 }],
    deferred: [], escalate: [],
  }));
  const res = run(['--version', '0.4.1', '--base', root, '--json']);
  expect(res.status).toBe(0);
  expect(res.output).toMatchObject({ outcome: 'ok', version: '0.4.1' });
  expect(readFileSync(join(notesDir, '0.4.1.md'), 'utf8')).toContain('Release line 0.4.1 start');
  const pages = JSON.parse(readFileSync(join(root, 'website/pages.json'), 'utf8'));
  expect(pages.pages[1]).toMatchObject({
    id: 'releases/0.4.1',
    slug: '/releases/0-4-1',
    source: 'release/public/docs/releases/0.4.1.md',
    since: '0.4.1',
  });
});

test('RELEASE-NOTES-EN-AUTOFIX translates only Hangul public lines through the production docs path', async () => {
  const { root } = fixture();
  const state = join(root, 'state');
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [
      { sha: 'one', title: '비공개 PR 제목', line: '한국어 공개 항목', kind: 'feat', docs: 'present', prNumber: 42 },
      { sha: 'two', title: 'private title', line: 'English public line', kind: 'fix', docs: 'present', prNumber: 43 },
    ], deferred: [], escalate: [],
  }));
  const pages = join(root, 'website/pages.json');
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => { calls.push(line); return 'Translated public line'; },
  });
  expect(result.outcome).toBe('ok');
  expect(calls).toEqual(['한국어 공개 항목']);
  const notes = readFileSync(join(root, 'release/public/docs/releases/9.9.9.md'), 'utf8');
  expect(notes).toContain('- Translated public line');
  expect(notes).toContain('- English public line');
  expect(notes).not.toContain('한국어');
  expect(notes).not.toContain('비공개 PR 제목');
  expect(notes).not.toContain('#42');
  expect(notes).not.toMatch(/[\uac00-\ud7a3]/);
  expect(JSON.parse(readFileSync(pages, 'utf8')).pages.filter((page: { id: string }) => page.id === 'releases/9.9.9')).toHaveLength(1);
});

test('RELEASE-NOTES-EN-AUTOFIX translates Hangul already present in a rendered release note on resume', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  writeFileSync(notes, '# 9.9.9\n\n## Behavior changes\n\n- 한국어 공개 항목\n');
  const pages = join(root, 'website/pages.json');
  const registry = JSON.parse(readFileSync(pages, 'utf8'));
  registry.pages.unshift({ id: 'releases/9.9.9', title: '9.9.9' });
  writeFileSync(pages, JSON.stringify(registry));
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => { calls.push(line); return 'Translated public line'; },
  });
  expect(result.outcome).toBe('ok');
  expect(calls).toEqual(['한국어 공개 항목']);
  expect(readFileSync(notes, 'utf8')).toContain('- Translated public line');
});

test('RELEASE-NOTES-EN-AUTOFIX preserves Markdown blockquote markers while translating their text', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  writeFileSync(notes, '# 9.9.9\n\n> 한국어 인용 문장\n> > 한국어 중첩 인용\n> - 한국어 대시 목록\n> + 한국어 더하기 목록\n> * 한국어 별표 목록\n> 1. 한국어 번호 목록\n> - > 한국어 목록 안 인용\n');
  const pages = join(root, 'website/pages.json');
  const registry = JSON.parse(readFileSync(pages, 'utf8'));
  registry.pages.unshift({ id: 'releases/9.9.9', title: '9.9.9' });
  writeFileSync(pages, JSON.stringify(registry));
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => {
      calls.push(line);
      const translations: Record<string, string> = {
        '한국어 인용 문장': 'Quoted sentence',
        '한국어 중첩 인용': 'Nested quote',
        '한국어 대시 목록': 'Dash list item',
        '한국어 더하기 목록': 'Plus list item',
        '한국어 별표 목록': 'Star list item',
        '한국어 번호 목록': 'Numbered list item',
        '한국어 목록 안 인용': 'Nested quoted list item',
      };
      return translations[line]!;
    },
  });
  expect(result.outcome).toBe('ok');
  expect(calls).toEqual([
    '한국어 인용 문장', '한국어 중첩 인용', '한국어 대시 목록', '한국어 더하기 목록',
    '한국어 별표 목록', '한국어 번호 목록', '한국어 목록 안 인용',
  ]);
  expect(readFileSync(notes, 'utf8')).toBe(
    '# 9.9.9\n\n> Quoted sentence\n> > Nested quote\n> - Dash list item\n> + Plus list item\n> * Star list item\n> 1. Numbered list item\n> - > Nested quoted list item\n',
  );
});

test('RELEASE-NOTES-EN-AUTOFIX preserves inline comments and CRLF, accepts ASCII digits, and rejects non-Latin digits on resume', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  writeFileSync(notes, '# 9.9.9\r\n\r\n## Behavior changes\r\n\r\n- 한국어 공개 항목 <!-- retain this marker -->\r\n- 한국어 계정 항목\r\n- 한국어 숫자 항목\r\n');
  const pages = join(root, 'website/pages.json');
  const registry = JSON.parse(readFileSync(pages, 'utf8'));
  registry.pages.unshift({ id: 'releases/9.9.9', title: '9.9.9' });
  writeFileSync(pages, JSON.stringify(registry));
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => {
      calls.push(line);
      return line.includes('숫자') ? 'English ٣' : line.includes('계정') ? 'Added 3 accounts' : 'Claude·Codex — “Translated public item”';
    },
  });
  expect(result.outcome).toBe('ok');
  expect(result.translationFallbacks).toBe(1);
  expect(calls).toEqual(['한국어 공개 항목', '한국어 계정 항목', '한국어 숫자 항목']);
  expect(readFileSync(notes, 'utf8')).toBe('# 9.9.9\r\n\r\n## Behavior changes\r\n\r\n- Claude·Codex — “Translated public item” <!-- retain this marker -->\r\n- Added 3 accounts\r\n- 한국어 숫자 항목\r\n');
});

test('RELEASE-NOTES-EN-AUTOFIX preserves inline code, comments, and the original line on partial failure', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  writeFileSync(notes, '# 9.9.9\n\n<!--\n```\n한국어 주석 문장\n-->\n- 한국어 공개 문장 `foo()`\n- `<!--` 한국어 공개 후속\n- 한국어 먼저 `bar` 한국어 실패\n```\n```text\n한국어 코드 줄\n```\n');
  const pages = join(root, 'website/pages.json');
  const registry = JSON.parse(readFileSync(pages, 'utf8'));
  registry.pages.unshift({ id: 'releases/9.9.9', title: '9.9.9' });
  writeFileSync(pages, JSON.stringify(registry));
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => {
      calls.push(line);
      if (line === '한국어 실패') throw new Error('simulated translation failure');
      return line === '한국어 먼저' ? 'First translated part' : 'English public sentence';
    },
  });
  expect(result.outcome).toBe('ok');
  expect(result.translationFallbacks).toBe(1);
  expect(calls).toEqual(['한국어 공개 문장', '한국어 공개 후속', '한국어 먼저', '한국어 실패']);
  expect(readFileSync(notes, 'utf8')).toBe('# 9.9.9\n\n<!--\n```\n한국어 주석 문장\n-->\n- English public sentence `foo()`\n- `<!--` English public sentence\n- 한국어 먼저 `bar` 한국어 실패\n```\n```text\n한국어 코드 줄\n```\n');
});

test('RELEASE-NOTES-EN-AUTOFIX preserves failed translations for the downstream Korean-text gate', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: 'private title', line: 'English public line', kind: 'feat', docs: 'present' }], deferred: [], escalate: [],
  }));
  writeFileSync(join(root, 'release/public/docs/releases/9.9.9.md'), '## Also in this release\n\n- 한국어 공개 항목  \n');
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state, translateLine: () => '한국어 결과',
  });
  expect(result.outcome).toBe('ok');
  expect(result.translationFallbacks).toBe(1);
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  expect(readFileSync(notes, 'utf8')).toContain('- 한국어 공개 항목\n');
  expect(readFileSync(notes, 'utf8')).toMatch(/[\uac00-\ud7a3]/);
});

test('RELEASE-NOTES-EN-AUTOFIX rejects non-Latin output and leaves fenced code/comments untouched', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: 'private title', line: '한국어 공개 항목', kind: 'feat', docs: 'present' }], deferred: [], escalate: [],
  }));
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  writeFileSync(notes, '## Also in this release\n\n```text\n> ```\n한국어 인용 표식은 코드 안\n- ```\n한국어 목록 표식은 코드 안\n```\n한국어 root fence 후속\n> ```text\n>     ```\n> 한국어 인용 코드 줄\n> ```\n> 한국어 인용 fence 후속\n> ```text\n> 한국어 인용 코드\n> ```\n> - > ```text\n>   > 한국어 목록 인용 코드\n>   > ```\n> - 한국어 인용 후속 문장\n```text\n    ```\n한국어 들여쓴 코드 줄\n```\n한국어 fence 후속 문장\n\t```\n한국어 탭 표식 뒤 산문\n<!-- 한국어 주석 -->\n- 한국어 이모지 항목\n');
  const calls: string[] = [];
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: state,
    translateLine: (line) => { calls.push(line); return line.includes('이모지') ? 'Fixed 🚀' : line.includes('후속') || line.includes('산문') ? 'Quoted follow-up' : 'Elanous 新機能を追加'; },
  });
  expect(result.translationFallbacks).toBe(2);
  expect(calls).toEqual(['한국어 공개 항목', '한국어 root fence 후속', '한국어 인용 fence 후속', '한국어 인용 후속 문장', '한국어 fence 후속 문장', '한국어 탭 표식 뒤 산문', '한국어 이모지 항목']);
  expect(readFileSync(notes, 'utf8')).toContain('```text\n> ```\n한국어 인용 표식은 코드 안\n- ```\n한국어 목록 표식은 코드 안\n```\nQuoted follow-up\n> ```text\n>     ```\n> 한국어 인용 코드 줄\n> ```\n> Quoted follow-up\n> ```text\n> 한국어 인용 코드\n> ```\n> - > ```text\n>   > 한국어 목록 인용 코드\n>   > ```\n> - Quoted follow-up\n```text\n    ```\n한국어 들여쓴 코드 줄\n```\nQuoted follow-up\n\t```\nQuoted follow-up\n<!-- 한국어 주석 -->\n- 한국어 이모지 항목\n');
});

test('RELEASE-NOTES-EN-AUTOFIX pins the approved model at the llm child process boundary', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: '비공개 제목', line: '한국어 공개 항목', kind: 'feat', docs: 'present', prNumber: 42 }], deferred: [], escalate: [],
  }));
  const calls: Array<{ command: string; args: string[]; cwd?: string | URL; env: NodeJS.ProcessEnv }> = [];
  const originalCwd = process.cwd();
  let result: ReturnType<typeof runDocs>;
  try {
    // Run from a fixture directory with no bin/elanous.mjs to prove the child path is repo-rooted.
    process.chdir(root);
    result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
      stateRoot: state,
      llmSpawn: (command, args, options) => {
        calls.push({ command, args, cwd: options.cwd, env: options.env ?? { NODE_ENV: 'test' } });
        return { pid: 1, output: [], stdout: JSON.stringify({ reply: 'English public line' }), stderr: '', status: 0, signal: null, error: undefined };
      },
    });
  } finally {
    process.chdir(originalCwd);
  }
  expect(result.outcome).toBe('ok');
  expect(calls).toHaveLength(1);
  expect(calls[0]!.args).toContain('llm');
  expect(calls[0]!.args[0]).toBe(resolve(import.meta.dir, '../../bin/elanous.mjs'));
  expect(existsSync(calls[0]!.args[0]!)).toBe(true);
  expect(realpathSync(calls[0]!.cwd!)).toBe(realpathSync(root));
  expect(calls[0]!.args.join(' ')).not.toContain('비공개 제목');
  expect(calls[0]!.args.join(' ')).not.toContain('42');
  expect(calls[0]!.env).toMatchObject({ ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: `z-ai/${GLM_MODEL}` });
});

for (const failedFile of ['9.9.9.md', 'harness.md', 'pages.json']) {
  test(`partial ${failedFile} temp write keeps destination intact and retry finishes`, () => {
    const { root, docsDir, notesDir } = fixture();
    const state = join(root, 'state');
    const target = failedFile === 'pages.json' ? join(root, 'website/pages.json')
      : failedFile === 'harness.md' ? join(docsDir, failedFile) : join(notesDir, failedFile);
    const original = existsSync(target) ? readFileSync(target, 'utf8') : null;
    const failed = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
      stateRoot: state,
      writeTemp: (path, text) => {
        if (path.startsWith(join(dirname(target), `.${failedFile}.`))) {
          writeFileSync(path, text.slice(0, 5));
          throw new Error(`partial ${failedFile}`);
        }
        writeFileSync(path, text);
      },
    });
    expect(failed.outcome).toBe('error');
    expect(failed.error).toBe(`partial ${failedFile}`);
    expect(existsSync(target) ? readFileSync(target, 'utf8') : null).toBe(original);
    expect(readdirSync(dirname(target)).filter((name) => name.startsWith(`.${failedFile}.`))).toEqual([]);
    const retry = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, { stateRoot: state });
    expect(retry.outcome).toBe('ok');
    expect(readFileSync(join(notesDir, '9.9.9.md'), 'utf8')).toStartWith('# 9.9.9\n');
    expect(readFileSync(join(docsDir, 'harness.md'), 'utf8')).toBe('✅ in v9.9.9\n');
    expect(JSON.parse(readFileSync(join(root, 'website/pages.json'), 'utf8')).pages.filter((page: { id: string }) => page.id === 'releases/9.9.9')).toHaveLength(1);
  });
}

test('CLI rerun keeps previously landed linked and unlinked notes when their origin is unknown', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  const existing = '# 9.9.9\n\nLaunch headline.\n\n## Behavior changes\n\n- Hand-written fix ([#52](https://github.com/ElanvitalAI/elanous/pull/52))\n- Hand-written unlinked fix.\n';
  writeFileSync(notes, existing);
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  expect(readFileSync(notes, 'utf8')).toBe(existing);
});

test('pre-existing unrelated release notes without a pages entry are folded in, never overwritten or refused', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, 'Unrelated notes.\n');
  const result = run(['--version', '9.9.9', '--base', root, '--json']);
  expect(result.status).toBe(0);
  const text = readFileSync(notes, 'utf8');
  expect(text).toStartWith('# 9.9.9\n\nUnrelated notes.\n');
  expect(text).toContain('- New behavior');
});

// Real sample (main, 09-29): #21496 landed its own line into releases/0.2.4.md before the release loop ran,
// and a headline paragraph is written at the top — the docs node used to throw and stall v0.2.4.
test('a line a PR landed early and a headline paragraph are both kept around the rendered notes', () => {
  const { root, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  const landed = '- 크레딧 정책일 때 매시 한도 알림이 세 계정의 크레딧 합계와 합계 소모 속도로 «언제 바닥나는지»를 말합니다.';
  writeFileSync(notes, `Elanous now drives coding agents from inside their own screens.\n\n${landed}\n`);
  const result = runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: join(root, 'state'),
    translateLine: (line) => line.startsWith('크레딧 정책일 때') ? 'Credit alerts estimate when all three accounts run out.' : line,
  });
  expect(result.outcome).toBe('ok');
  const text = readFileSync(notes, 'utf8');
  expect(text).toStartWith('# 9.9.9\n\nElanous now drives coding agents from inside their own screens.\n');
  expect(text).toContain('## Behavior changes\n\n- New behavior');
  expect(text).toContain('## Also in this release\n\n- Credit alerts estimate when all three accounts run out.\n');
  expect(text).not.toContain(landed);
  const pages = JSON.parse(readFileSync(join(root, 'website/pages.json'), 'utf8'));
  expect(pages.pages.filter((page: { id: string }) => page.id === 'releases/9.9.9')).toHaveLength(1);
  // Idempotent through the fold path itself: drop the pages entry the first run added, run again.
  pages.pages = pages.pages.filter((page: { id: string }) => page.id !== 'releases/9.9.9');
  writeFileSync(join(root, 'website/pages.json'), JSON.stringify(pages, null, 2) + '\n');
  expect(runDocs(['--version', '9.9.9', '--base', root, '--json'], root, { NODE_ENV: 'test' }, {
    stateRoot: join(root, 'state'), translateLine: () => 'Credit alerts estimate when all three accounts run out.',
  }).outcome).toBe('ok');
  expect(readFileSync(notes, 'utf8')).toBe(text);
});

test('a line that differs from a rendered one only by its PR link is not repeated · pre-landed sections keep their heading', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, '- New behavior\n\n## Known issues\n\n- Windows needs a restart after install.\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  const text = readFileSync(notes, 'utf8');
  expect(text.match(/New behavior/g)).toHaveLength(1);
  expect(text).toContain('## Known issues\n\n- Windows needs a restart after install.\n');
  expect(text).not.toContain('## Also in this release');
});

test('paragraph breaks and empty pre-landed sections are kept', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, 'First paragraph.\n\n\nSecond paragraph.\n\n## Known issues\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  const text = readFileSync(notes, 'utf8');
  expect(text).toStartWith('# 9.9.9\n\nFirst paragraph.\n\nSecond paragraph.\n\n## Behavior changes');
  expect(text).toContain('## Known issues');
});

test('paragraph breaks inside a pre-landed section are kept · a same-text line in another section is not dropped', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, '## Known issues\n\nFirst note.\n\nSecond note.\n\n- New behavior\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  const text = readFileSync(notes, 'utf8');
  expect(text).toContain('## Known issues\n\nFirst note.\n\nSecond note.\n\n- New behavior\n');
  expect(text).toContain('## Behavior changes\n\n- New behavior');
});

test('merging into a rendered section keeps a paragraph apart from the rendered list', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, '## Behavior changes\n\n- New behavior\n\nA note about this change.\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  expect(readFileSync(notes, 'utf8')).toContain('- New behavior\n\nA note about this change.\n');
});

test('a pre-landed section with the same heading as a rendered one merges into it', () => {
  const { root, run, notesDir } = fixture();
  const notes = join(notesDir, '9.9.9.md');
  writeFileSync(notes, '## Behavior changes\n\n- Early line under the same heading.\n');
  expect(run(['--version', '9.9.9', '--base', root, '--json']).status).toBe(0);
  const text = readFileSync(notes, 'utf8');
  expect(text).toContain('## Behavior changes\n\n- New behavior\n- Early line under the same heading.\n');
  expect(text.match(/## Behavior changes/g)).toHaveLength(1);
  expect(text).not.toContain('## Also in this release');
});

test('invalid graph context still emits a final failure JSON line', () => {
  const { root } = fixture();
  const result = spawnSync(process.execPath, [resolve(import.meta.dir, 'docs-node.ts'), '--json'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_GRAPH_CONTEXT: '{invalid' },
  });
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout.trim().split('\n').at(-1)!)).toMatchObject({ outcome: 'error', verdict: 'fail' });
});

test('graph context file supplies version and base without flags', () => {
  const { root, run } = fixture();
  for (const graph of ['file', 'inline'] as const) {
    const result = run(['--json'], graph);
    expect(result.status).toBe(0);
    expect(result.output).toMatchObject({ outcome: 'ok', version: '9.9.9', notes: join(root, 'release/public/docs/releases/9.9.9.md') });
  }
});

test('explicit version and base override graph context inputs', () => {
  const { root, run, notesDir } = fixture();
  const graphBase = join(root, 'graph-base');
  writeFileSync(join(root, 'context.json'), JSON.stringify({ input: { version: '1.2.3', base: graphBase } }));
  const result = run(['--version', '9.9.9', '--base', root, '--json'], 'file');
  expect(result.status).toBe(0);
  expect(result.output).toMatchObject({ outcome: 'ok', version: '9.9.9', notes: join(notesDir, '9.9.9.md') });
  expect(readFileSync(join(notesDir, '9.9.9.md'), 'utf8')).toStartWith('# 9.9.9\n');
  expect(existsSync(join(graphBase, 'release/public/docs/releases/1.2.3.md'))).toBe(false);
});

test('missing manifest and invalid version fail before changing any public docs', () => {
  const { root, docsDir, run } = fixture();
  const original = readFileSync(join(docsDir, 'architecture.md'), 'utf8');
  for (const version of ['9.9.8', '../escape']) {
    const result = run(['--version', version, '--base', root, '--json']);
    expect(result.status).toBe(1);
    expect(result.output.outcome).toBe('error');
  }
  expect(readFileSync(join(docsDir, 'architecture.md'), 'utf8')).toBe(original);
});

test('GATE-NODES-PARALLEL: a staged prefetch is what the late tui and docs nodes consume — one worktree, no TUI rerun, cache spent', async () => {
  const { stagePrefetch, joinTui, graphDocs, commandRunner } = await import('./docs-node.js');
  const { tuiChecks } = await import('./tui-node-checks.js');
  const { tuiNodeOutput } = await import('./tui-sim-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-prefetch-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  const main = 'b'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: commit },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }], deferred: [], escalate: [],
  }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: Object.fromEntries([
    ['version-release', { outcome: 'ok', commit }], ...['gate', 'prepare', 'upgrade', 'tui'].map((node) => [node, { outcome: 'ok' }]),
  ]) } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath };
  const calls: string[] = [];
  let currentMain = main;
  const run = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    // Docs staging is a real subprocess (the deadline must be able to stop it).
    if (command === process.execPath) return commandRunner(command, args, cwd, timeout, childEnv);
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'git' && args[0] === 'rev-parse') return currentMain;
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const tree = args.includes('--detach') ? args[args.indexOf('--detach') + 1]! : args[args.indexOf('-b') + 2]!;
      mkdirSync(join(tree, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(tree, 'website'), { recursive: true });
      writeFileSync(join(tree, 'website/pages.json'), JSON.stringify({ pages: [] }));
    }
    return '';
  };
  const first = '❯ /command, or type a question\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  const help = 'Commands\n/help · /help next — Command and key guide\nKeys\nEsc returns to input\n❯\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  let tuiRuns = 0;
  const tui = (at: string) => { tuiRuns++; return tuiNodeOutput(at, [{ checks: tuiChecks({ readyMs: 9000, first, help, afterEsc: first, marker: 'esc-alive-docs-fixture', afterMarker: first.replace('❯', '❯ esc-alive-docs-fixture') }) }], { unmeasured: 'fixture' }); };

  const staged = stagePrefetch(context, env, root, run, { stateRoot: state, tui });
  expect(staged).toMatchObject({ version: '9.9.9', commit, main });
  expect(staged.tree.startsWith(join(contexts, 'docs-prefetch/tree-'))).toBe(true);
  expect(staged.docs.outcome).toBe('ok');
  expect(tuiRuns).toBe(1);
  const cacheFiles = () => readdirSync(join(contexts, 'docs-prefetch')).filter((name) => name.endsWith('.json'));
  // Two separately published cache files: the docs result and the finished TUI (should-fix ②).
  expect(cacheFiles()).toHaveLength(2);
  const cacheDir = join(contexts, 'docs-prefetch');
  const docsCacheFile = cacheFiles().find((name) => !name.endsWith('.tui.json'))!;
  const tuiCacheFile = cacheFiles().find((name) => name.endsWith('.tui.json'))!;
  const docsCache = JSON.parse(readFileSync(join(cacheDir, docsCacheFile), 'utf8'));
  const tuiCache = JSON.parse(readFileSync(join(cacheDir, tuiCacheFile), 'utf8'));
  expect(docsCache).not.toHaveProperty('tui');
  expect(tuiCache.tui).toMatchObject({ verdict: 'pass', commit });
  // Second stage of the same cut is a cache hit (no second worktree, no second TUI).
  stagePrefetch(context, env, root, run, { stateRoot: state, tui });
  expect(tuiRuns).toBe(1);

  const joined = joinTui(context, env, root, () => { throw new Error('fallback must not run on a cache hit'); }, state);
  expect(joined).toMatchObject({ outcome: 'ok', commit, verdict: 'pass' });

  const docs = graphDocs(context, env, root, run, state);
  expect(docs).toMatchObject({ outcome: 'ok', version: '9.9.9', branch: 'release-docs/9.9.9', worktree: staged.tree });
  expect(calls.filter((call) => call.startsWith('git worktree add'))).toHaveLength(1);
  expect(calls).toContain(`git -C ${staged.tree} switch -c release-docs/9.9.9`);
  expect(calls.at(-1)).toBe('git push -u origin release-docs/9.9.9');
  // The DOCS cache is spent (a resumed docs node must not reuse a tree now on the branch);
  // the tui cache file survives in its own file — the tui node's result is not docs' to throw away.
  expect(cacheFiles()).toHaveLength(1);
  expect(cacheFiles()[0]).toEndWith('.tui.json');

  // Spent cache: a resumed docs node (or a moved origin/main) takes the original fresh-worktree path.
  currentMain = 'c'.repeat(40);
  const fresh = graphDocs(context, env, root, run, state);
  if (fresh.worktree) scratch.push(dirname(fresh.worktree));
  expect(fresh.outcome).toBe('ok');
  expect(fresh.worktree).not.toBe(staged.tree);
  expect(calls.filter((call) => call.startsWith('git worktree add'))).toHaveLength(2);
});

// Real `bun scripts/release-loop/tui-sim-node.ts --commit <cut> --json` stdout (msb1 shadow rehearsal 2026-10-10, 0.2.23 cut).
// esc-alive entry spliced in (#39559 — the 0.2.23 capture predates the check).
// It has NO `outcome` — node-verdict.ts tui adds that. The prefetch reuses THIS shape, so the reuse test must feed it.
const TUI_SIM_RAW_STDOUT = "{\"verdict\": \"pass\", \"commit\": \"4a8b340ca05e8e110a770563bd93c651146405e4\", \"attempts\": 1, \"checks\": [{\"id\": \"boot\", \"pass\": true, \"detail\": \"ready in 13430ms\"}, {\"id\": \"prompt\", \"pass\": true, \"detail\": \"input line (❯) on the first screen\"}, {\"id\": \"status-bar\", \"pass\": true, \"detail\": \"status bar with model and ctx\"}, {\"id\": \"help-opens\", \"pass\": true, \"detail\": \"/help shows the help overlay\"}, {\"id\": \"help-closes\", \"pass\": true, \"detail\": \"Esc closes the overlay\"}, {\"id\": \"esc-alive\", \"pass\": true, \"detail\": \"Esc-alive marker echoed on the input line\"}, {\"id\": \"no-error-text\", \"pass\": true, \"detail\": \"no error text on any screen\"}], \"png\": \"/var/folders/6w/lwcnwd3146s1sd01fxn67ggr0000gn/T/tui-node-2yTEFm/snap-001-release-check.png\", \"regress\": {\"results\": [{\"id\": \"R1\", \"title\": \"첫 화면 — 입력칸 · «Step 1» 0 (ONB1)\", \"ok\": true, \"reason\": \"입력칸이 보이고 «Step 1» 이 없다\"}, {\"id\": \"R2\", \"title\": \"빈 입력 Ctrl+C → 안내 → 2초 뒤 사라짐 (U1a · #22868)\", \"ok\": true, \"reason\": \"안내가 떴다가 2초 뒤 사라졌다\"}, {\"id\": \"R3\", \"title\": \"글 친 뒤 Ctrl+C → 입력 지움 · 안내 없음 (U1a)\", \"ok\": true, \"reason\": \"글이 지워지고 안내는 없다\"}, {\"id\": \"R4\", \"title\": \"owner 팔레트 — /directive · /help 보임 (MAT1c)\", \"ok\": true, \"reason\": \"/directive 보임 · /help 보임\"}, {\"id\": \"R5\", \"title\": \"general 팔레트 — /directive 숨김 · /help 보임 (MAT1c)\", \"ok\": true, \"reason\": \"/directive 숨김 · /help 보임\"}, {\"id\": \"R6\", \"title\": \"/help 가 그려지고 입력칸이 남는다 (U1b · #22802)\", \"ok\": true, \"reason\": \"도움말이 그려졌다(명령 줄 32 · Keys 절 · 입력칸 유지)\"}, {\"id\": \"R7\", \"title\": \"답 오는 중 쳐 둔 두 줄이 내 말로 차례로 (U1c2 · #23026 · 실제 LLM 턴)\", \"ok\": true, \"reason\": \"내 말2 → 답2 → 내 말3 → 답3\"}], \"pass\": 7, \"fail\": 0}}";

test('GATE-NODES-PARALLEL: a prefetched raw tui-sim result (no outcome field) is reused by the late tui node — no rerun', async () => {
  const { stagePrefetch, joinTui, commandRunner } = await import('./docs-node.js');
  const { lastResult } = await import('./node-verdict.js');
  const raw = JSON.parse(TUI_SIM_RAW_STDOUT) as Record<string, unknown>;
  expect(raw).not.toHaveProperty('outcome');
  const commit = String(raw.commit);
  const root = mkdtempSync(join(tmpdir(), 'release-docs-prefetch-raw-tui-'));
  scratch.push(root);
  const state = join(root, 'state');
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: commit },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }], deferred: [], escalate: [],
  }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: Object.fromEntries([
    ['version-release', { outcome: 'ok', commit }], ...['gate', 'prepare', 'upgrade'].map((node) => [node, { outcome: 'ok' }]),
  ]) } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath };
  const run = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    if (command === process.execPath) return commandRunner(command, args, cwd, timeout, childEnv);
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const tree = args[args.indexOf('--detach') + 1]!;
      mkdirSync(join(tree, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(tree, 'website'), { recursive: true });
      writeFileSync(join(tree, 'website/pages.json'), JSON.stringify({ pages: [] }));
    }
    return '';
  };
  // Exactly what the default (spawned) path yields: lastResult of the raw stdout line.
  const tui = () => lastResult({ status: 0, stdout: `${TUI_SIM_RAW_STDOUT}\n`, stderr: '' }) ?? null;
  const staged = stagePrefetch(context, env, root, run, { stateRoot: state, tui });
  expect(staged.tui).toMatchObject({ outcome: 'ok', verdict: 'pass', commit, attempts: 1 });
  const joined = joinTui(context, env, root, () => { throw new Error('fallback must not run: the prefetched TUI is reusable'); }, state);
  expect(joined).toMatchObject({ outcome: 'ok', verdict: 'pass', commit, summary: 'tui pass' });
});

test('GATE-NODES-PARALLEL: the real prefetch entrypoint treats a pre-worker failure as a cache miss, not a graph failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-prefetch-miss-'));
  scratch.push(root);
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  // No manifest under the state root → cutFor throws before any worker could start.
  writeFileSync(contextPath, JSON.stringify({ nodeId: 'prefetch', input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: { 'version-release': { outcome: 'ok', commit: 'a'.repeat(40) } } }));
  const result = spawnSync(process.execPath, [resolve(import.meta.dir, 'docs-node.ts')], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_GRAPH_CONTEXT: contextPath },
  });
  expect(result.status).toBe(0);
  const output = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  expect(output).toMatchObject({ outcome: 'ok', verdict: 'pass', version: '9.9.9' });
  expect(output.summary).toStartWith('prefetch skipped (cache miss):');
  expect(existsSync(join(contexts, 'docs-prefetch'))).toBe(false);
});

test('GATE-NODES-PARALLEL: an asynchronous worker spawn error is handled (cache miss), and a failed TUI fallback never passes on an earlier ok line', async () => {
  const { EventEmitter } = await import('node:events');
  const { startPrefetchWorker, joinTui } = await import('./docs-node.js');
  // Spawn that reports failure asynchronously (no pid, then an `error` event) — must throw synchronously and leave a handled listener.
  const failing = Object.assign(new EventEmitter(), { pid: undefined, unref() {} });
  expect(() => startPrefetchWorker('9.9.9', 'a'.repeat(40), () => failing as never)).toThrow('prefetch worker did not start');
  expect(failing.listenerCount('error')).toBe(1);
  expect(() => failing.emit('error', new Error('spawn ENOENT'))).not.toThrow();
  const started = Object.assign(new EventEmitter(), { pid: 4242, unrefCalled: false, unref() { this.unrefCalled = true; } });
  expect(startPrefetchWorker('9.9.9', 'a'.repeat(40), () => started as never)).toBe(4242);
  expect(started.unrefCalled).toBe(true);
  expect(() => started.emit('error', new Error('late'))).not.toThrow();

  const root = mkdtempSync(join(tmpdir(), 'release-docs-tui-fallback-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit }, in: [] }));
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: {
    'version-release': { outcome: 'ok', commit }, upgrade: { outcome: 'ok' } } } as Parameters<typeof joinTui>[0];
  const ok = JSON.stringify({ outcome: 'ok', verdict: 'pass', summary: 'tui pass' }) + '\n';
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: join(root, 'no-run.json') };
  expect(() => joinTui(context, env, root, () => ({ status: null, stdout: ok, stderr: 'timeout' }), state)).toThrow('tui fallback exited null');
  expect(() => joinTui(context, env, root, () => ({ status: 2, stdout: ok, stderr: '' }), state)).toThrow('tui fallback exited 2');
  expect(joinTui(context, env, root, () => ({ status: 0, stdout: ok, stderr: '' }), state)).toMatchObject({ outcome: 'ok' });
  // No manifest at all (cache key cannot be computed) is a miss → the original TUI path runs.
  let fellBack = 0;
  expect(joinTui(context, env, root, () => { fellBack++; return { status: 0, stdout: ok, stderr: '' }; }, join(root, 'no-state'))).toMatchObject({ outcome: 'ok' });
  expect(fellBack).toBe(1);
  expect(() => joinTui(context, env, root, () => ({ status: 0, stdout: JSON.stringify({ outcome: 'ok', verdict: 'fail' }) + '\n', stderr: '' }), state)).toThrow('verdict fail');
  const failed = JSON.stringify({ outcome: 'fail', verdict: 'fail', summary: 'tui fail' }) + '\n';
  expect(() => joinTui(context, env, root, () => ({ status: 5, stdout: failed, stderr: '' }), state)).toThrow('tui fallback exited 5');
  expect(() => joinTui(context, env, root, () => ({ status: 2, stdout: JSON.stringify({ outcome: 'error', verdict: 'pass' }) + '\n', stderr: '' }), state)).toThrow('verdict pass');
  expect(joinTui(context, env, root, () => ({ status: 2, stdout: JSON.stringify({ outcome: 'error', verdict: 'fail' }) + '\n', stderr: '' }), state)).toMatchObject({ outcome: 'error' });
  expect(() => joinTui(context, env, root, () => ({ status: 1, stdout: JSON.stringify({ outcome: 'fail', verdict: 'pass' }) + '\n', stderr: '' }), state)).toThrow('verdict pass');
  expect(joinTui(context, env, root, () => ({ status: 1, stdout: failed, stderr: '' }), state)).toMatchObject({ outcome: 'fail' });
});

test('GATE-NODES-PARALLEL: a prefetch that publishes after the docs node missed is never consumed by a resumed docs node', async () => {
  const { stagePrefetch, graphDocs, commandRunner } = await import('./docs-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-late-prefetch-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }], deferred: [], escalate: [] }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: Object.fromEntries([
    ['version-release', { outcome: 'ok', commit }], ...['gate', 'prepare', 'upgrade', 'tui'].map((node) => [node, { outcome: 'ok' }]),
  ]) } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath };
  const calls: string[] = [];
  const run = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    // Docs staging is a real subprocess (the deadline must be able to stop it).
    if (command === process.execPath) return commandRunner(command, args, cwd, timeout, childEnv);
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const tree = args.includes('--detach') ? args[args.indexOf('--detach') + 1]! : args[args.indexOf('-b') + 2]!;
      if (!args.includes('--detach')) scratch.push(dirname(tree));
      mkdirSync(join(tree, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(tree, 'website'), { recursive: true });
      writeFileSync(join(tree, 'website/pages.json'), JSON.stringify({ pages: [] }));
    }
    return '';
  };
  // A first docs attempt that FAILS before any check (gate output missing) still claims the slot — the worker cannot publish after it.
  const failedGate = { ...context, outputs: { ...context.outputs, tui: { outcome: 'fail' } } } as typeof context;
  expect(graphDocs(failedGate, env, root, run, state)).toMatchObject({ outcome: 'error', error: 'tui did not pass' });
  expect(readFileSync(join(contexts, 'docs-prefetch', 'claim'), 'utf8')).toBe('docs');
  // docs runs (cache miss → fresh path), then the slow worker tries to publish.
  expect(graphDocs(context, env, root, run, state).outcome).toBe('ok');
  expect(() => stagePrefetch(context, env, root, run, { stateRoot: state, tui: () => null })).toThrow('docs node already ran');
  expect(readdirSync(join(contexts, 'docs-prefetch')).filter((name) => name.endsWith('.json'))).toHaveLength(0);
  // Even a cache file that slipped in is ignored on a resumed docs attempt: no `switch -c`, a fresh worktree again.
  writeFileSync(join(contexts, 'docs-prefetch', 'stray.json'), '{}');
  const resumed = graphDocs(context, env, root, run, state);
  expect(resumed.outcome).toBe('ok');
  expect(calls.some((call) => call.includes(' switch -c '))).toBe(false);
  expect(calls.filter((call) => call.startsWith('git worktree add -b'))).toHaveLength(2);
});

test('GATE-NODES-PARALLEL: the detached worker has one whole deadline — a docs stage running past it is killed, nothing is published, the staged worktree is removed', async () => {
  const { stagePrefetch, commandRunner } = await import('./docs-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-prefetch-deadline-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit }, in: [] }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: { 'version-release': { outcome: 'ok', commit } } } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const calls: Array<{ call: string; timeout?: number }> = [];
  let docsTimeout: number | undefined;
  const run = (command: string, args: string[], cwd?: string, timeout?: number) => {
    if (command === process.execPath) {
      // The real docs stage, slowed to 10 s — far past the budget the deadline leaves it.
      docsTimeout = timeout;
      return commandRunner(process.execPath, ['-e', 'await Bun.sleep(10_000)'], cwd, timeout);
    }
    calls.push({ call: `${command} ${args.slice(0, 2).join(' ')}`, timeout });
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    return '';
  };
  const started = Date.now();
  expect(() => stagePrefetch(context, { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath }, root, run, { stateRoot: state, tui: () => null, deadline: started + 1_500 }))
    .toThrow(/failed/);
  expect(Date.now() - started).toBeLessThan(8_000);
  expect(docsTimeout).toBeLessThanOrEqual(1_500);
  expect(calls.map(({ call }) => call)).toContain('git worktree remove');
  expect(readdirSync(join(contexts, 'docs-prefetch')).filter((name) => name.endsWith('.json') || name === 'claim')).toHaveLength(0);
});

test('GATE-NODES-PARALLEL: worker claimed first but its valid cache appears only after the first docs attempt — a resumed docs never consumes it', async () => {
  const { stagePrefetch, graphDocs, commandRunner } = await import('./docs-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-late-valid-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }], deferred: [], escalate: [] }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: Object.fromEntries([
    ['version-release', { outcome: 'ok', commit }], ...['gate', 'prepare', 'upgrade', 'tui'].map((node) => [node, { outcome: 'ok' }]),
  ]) } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath };
  const calls: string[] = [];
  const run = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    if (command === process.execPath) return commandRunner(command, args, cwd, timeout, childEnv);
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const tree = args.includes('--detach') ? args[args.indexOf('--detach') + 1]! : args[args.indexOf('-b') + 2]!;
      if (!args.includes('--detach')) scratch.push(dirname(tree));
      mkdirSync(join(tree, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(tree, 'website'), { recursive: true });
      writeFileSync(join(tree, 'website/pages.json'), JSON.stringify({ pages: [] }));
    }
    return '';
  };
  // The worker wins the claim and publishes a VALID cache for this cut …
  stagePrefetch(context, env, root, run, { stateRoot: state, tui: () => null });
  const dir = join(contexts, 'docs-prefetch');
  const [cacheName] = readdirSync(dir).filter((name) => name.endsWith('.json'));
  expect(readFileSync(join(dir, 'claim'), 'utf8')).toBe('worker');
  // … but it is not visible yet when the first docs attempt looks (published «late»).
  renameSync(join(dir, cacheName!), join(dir, `${cacheName}.late`));
  expect(graphDocs(context, env, root, run, state).outcome).toBe('ok');
  renameSync(join(dir, `${cacheName}.late`), join(dir, cacheName!));
  const resumed = graphDocs(context, env, root, run, state);
  expect(resumed.outcome).toBe('ok');
  expect(resumed.worktree).not.toBe(join(dir, 'tree'));
  expect(calls.some((call) => call.includes(' switch -c '))).toBe(false);
  expect(calls.filter((call) => call.startsWith('git worktree add -b'))).toHaveLength(2);
});

test('GATE-NODES-PARALLEL: failed worktree add removes only its own tree, preserving an earlier checkout for retry', async () => {
  const { stagePrefetch, commandRunner } = await import('./docs-node.js');
  const { tuiChecks } = await import('./tui-node-checks.js');
  const { tuiNodeOutput } = await import('./tui-sim-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-prefetch-addfail-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit }, in: [] }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: { 'version-release': { outcome: 'ok', commit } } } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const calls: string[] = [];
  const earlierTree = join(contexts, 'docs-prefetch/tree');
  mkdirSync(earlierTree, { recursive: true });
  writeFileSync(join(earlierTree, 'marker'), 'earlier cut');
  let tree = '';
  const run = (command: string, args: string[]) => {
    calls.push(`${command} ${args.join(' ')}`);
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    // Real-world shape: `git worktree add` creates the tree directory and THEN fails (e.g. a checkout error).
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      tree = args[args.indexOf('--detach') + 1]!;
      mkdirSync(tree, { recursive: true });
      throw new Error('worktree add: checkout failed');
    }
    return '';
  };
  expect(() => stagePrefetch(context, { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath }, root, run, { stateRoot: state, tui: () => null }))
    .toThrow('worktree add: checkout failed');
  // The tree directory existed when add failed — the cleanup must run anyway and leave nothing behind (should-fix ①).
  expect(existsSync(tree)).toBe(false);
  expect(readFileSync(join(earlierTree, 'marker'), 'utf8')).toBe('earlier cut');
  expect(calls).toContain(`git worktree remove --force ${tree}`);
  expect(readdirSync(join(contexts, 'docs-prefetch')).filter((name) => name.endsWith('.json') || name === 'claim')).toHaveLength(0);
  // The run can now be retried: the tree path is free again.
  const first = '❯ /command, or type a question\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  const help = 'Commands\n/help · /help next — Command and key guide\nKeys\nEsc returns to input\n❯\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  const tui = () => tuiNodeOutput(commit, [{ checks: tuiChecks({ readyMs: 9000, first, help, afterEsc: first, marker: 'esc-alive-docs-fixture', afterMarker: first.replace('❯', '❯ esc-alive-docs-fixture') }) }], { unmeasured: 'fixture' });
  const retry = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const target = args.includes('--detach') ? args[args.indexOf('--detach') + 1]! : args[args.indexOf('-b') + 2]!;
      mkdirSync(join(target, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(target, 'website'), { recursive: true });
      writeFileSync(join(target, 'website/pages.json'), JSON.stringify({ pages: [] }));
      return '';
    }
    if (command === process.execPath) return commandRunner(command, args, cwd, timeout, childEnv);
    return '';
  };
  expect(stagePrefetch(context, { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath }, root, retry, { stateRoot: state, tui }).docs.outcome).toBe('ok');
});

test('GATE-NODES-PARALLEL: a failed docs stage does not discard the finished tui — joinTui reuses the separate tui cache, fallback must not run', async () => {
  const { stagePrefetch, joinTui, commandRunner } = await import('./docs-node.js');
  const { tuiChecks } = await import('./tui-node-checks.js');
  const { tuiNodeOutput } = await import('./tui-sim-node.js');
  const root = mkdtempSync(join(tmpdir(), 'release-docs-tui-split-'));
  scratch.push(root);
  const state = join(root, 'state');
  const commit = 'a'.repeat(40);
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', cutoff: { sha: commit }, in: [] }));
  const contexts = join(root, 'run.json.contexts');
  mkdirSync(contexts);
  const contextPath = join(contexts, '1.json');
  const context = { input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: {
    'version-release': { outcome: 'ok', commit }, upgrade: { outcome: 'ok' } } } as Parameters<typeof stagePrefetch>[0];
  writeFileSync(contextPath, JSON.stringify(context));
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: contextPath };
  const run = (command: string, args: string[], cwd?: string, timeout?: number, childEnv?: NodeJS.ProcessEnv) => {
    if (command === 'git' && args[0] === 'rev-parse') return 'b'.repeat(40);
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'add') {
      const target = args[args.indexOf('--detach') + 1]!;
      mkdirSync(join(target, 'release/public/docs/releases'), { recursive: true });
      mkdirSync(join(target, 'website'), { recursive: true });
      writeFileSync(join(target, 'website/pages.json'), JSON.stringify({ pages: [] }));
      return '';
    }
    // The docs stage fails for real (unknown version under its isolated tree state root).
    if (command === process.execPath) return commandRunner(command, [args[0], '--version', '8.8.8', '--base', cwd ?? root, '--json'], cwd, timeout, childEnv);
    return '';
  };
  const first = '❯ /command, or type a question\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  const help = 'Commands\n/help · /help next — Command and key guide\nKeys\nEsc returns to input\n❯\nTurn idle · Model some-model · Queue 0 · Bg 0 · …/T/tui-node-1Dc7mS/tree · 9.9.9-dev.0 · dev · 261122_1209';
  let tuiRuns = 0;
  const tui = () => { tuiRuns++; return tuiNodeOutput(commit, [{ checks: tuiChecks({ readyMs: 9000, first, help, afterEsc: first, marker: 'esc-alive-docs-fixture', afterMarker: first.replace('❯', '❯ esc-alive-docs-fixture') }) }], { unmeasured: 'fixture' }); };
  expect(() => stagePrefetch(context, env, root, run, { stateRoot: state, tui })).toThrow(/failed/);
  expect(tuiRuns).toBe(1);
  const dir = join(contexts, 'docs-prefetch');
  // docs failed → NO docs cache file was published; the finished tui lives on in its own file (should-fix ②).
  expect(readdirSync(dir).filter((name) => name.endsWith('.json') && !name.endsWith('.tui.json'))).toHaveLength(0);
  expect(readdirSync(dir).filter((name) => name.endsWith('.tui.json'))).toHaveLength(1);
  // The late tui node reads that separate file and never reruns the costly check.
  const joined = joinTui(context, env, root, () => { throw new Error('fallback must not run: the finished tui survives the docs failure'); }, state);
  expect(joined).toMatchObject({ outcome: 'ok', verdict: 'pass', commit });
});

// Fake-bin stage: the real docs-node.ts graph entry runs as its own process under an isolated state root,
// and only the translation CLI child (the model boundary) is a stand-in — no network, no real provider.
// Everything asserted here is an artifact of that run: the written release-notes file, the files the
// translation child was asked for, and the node ledger line emitNodeResult printed last.
test('RELEASE-NOTES-EN-AUTOFIX: the production graph entry writes English release notes, keeps its ledger line, and translates Korean already on disk on resume', () => {
  const { root } = fixture();
  const state = join(root, 'state');
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [
      { sha: 'one', title: '비공개 PR 제목', line: '한국어 공개 항목', kind: 'feat', docs: 'present', prNumber: 42 },
      { sha: 'two', title: 'private title', line: '한국어 이어지는 항목', kind: 'fix', docs: 'present', prNumber: 43 },
      { sha: 'three', title: 'private title', line: 'English public line', kind: 'feat', docs: 'present', prNumber: 44 },
    ], deferred: [], escalate: [],
  }));
  const llmLog = join(root, 'llm-calls.log');
  const fakeLlmCli = join(root, 'fake-bin/llm-cli.ts');
  mkdirSync(dirname(fakeLlmCli), { recursive: true });
  writeFileSync(fakeLlmCli, [
    "import { appendFileSync } from 'node:fs';",
    "const prompt = process.argv.at(-1) ?? '';",
    "const source = prompt.trim().split('\\n').at(-1) ?? '';",
    'const translations: Record<string, string> = {',
    "  '한국어 공개 항목': 'Translated public item',",
    "  '한국어 이어지는 항목': 'Translated follow-up item',",
    "  '한국어 늦게 착지한 항목': 'Late-landed item',",
    '};',
    `appendFileSync(${JSON.stringify(llmLog)}, source + '\\n');`,
    "console.log(JSON.stringify({ reply: translations[source] ?? 'UNEXPECTED ' + source }));",
    '',
  ].join('\n'));
  const contextPath = join(root, 'docs-node.context.json');
  writeFileSync(contextPath, JSON.stringify({ input: { version: '9.9.9', base: root } }));
  // No subcommand: the graph context supplies version/base, exactly as the release graph launches this node.
  const runNode = () => spawnSync(process.execPath, [resolve(import.meta.dir, 'docs-node.ts')], {
    cwd: root, encoding: 'utf8', timeout: 100_000,
    env: {
      ...process.env, ELANOUS_STATE_DIR: state, ELANOUS_GRAPH_CONTEXT: contextPath,
      ELANOUS_RELEASE_LLM_BIN: fakeLlmCli,
    },
  });
  const readOr = (path: string) => existsSync(path) ? readFileSync(path, 'utf8') : '<absent>';
  const notes = join(root, 'release/public/docs/releases/9.9.9.md');
  const first = runNode();
  const ledger = JSON.parse(first.stdout.trim().split('\n').at(-1)!);
  // The node ledger keeps its one-line JSON contract (node-verdict.ts emitNodeResult).
  expect(first.status).toBe(0);
  expect(ledger).toMatchObject({ outcome: 'ok', verdict: 'pass', version: '9.9.9', summary: 'docs v9.9.9 · 3 pages' });
  expect(ledger.translationFallbacks).toBeUndefined();
  // Only public Hangul lines reach the model — never the private PR titles or numbers.
  expect(readOr(llmLog)).toBe('한국어 공개 항목\n한국어 이어지는 항목\n');
  const rendered = '# 9.9.9\n\n## Behavior changes\n\n- Translated public item\n- Translated follow-up item\n- English public line\n';
  expect(readOr(notes)).toBe(rendered);
  expect(readOr(notes)).not.toContain('#42');
  expect(JSON.parse(readFileSync(join(root, 'website/pages.json'), 'utf8'))
    .pages.filter((page: { id: string }) => page.id === 'releases/9.9.9')).toHaveLength(1);
  // A resumed graph run finds Korean already on disk (a line a PR landed before the loop ran): the same
  // production entry translates it and writes English, so notes-check B11 never sees Hangul.
  writeFileSync(notes, `${rendered}\n## Also in this release\n\n- 한국어 늦게 착지한 항목\n`);
  const resumed = runNode();
  expect(resumed.status).toBe(0);
  expect(JSON.parse(resumed.stdout.trim().split('\n').at(-1)!)).toMatchObject({ outcome: 'ok', verdict: 'pass', version: '9.9.9' });
  expect(readOr(llmLog).split('\n').filter(Boolean).at(-1)).toBe('한국어 늦게 착지한 항목');
  expect(readOr(notes)).toContain('## Also in this release\n\n- Late-landed item\n');
  expect(readOr(notes)).not.toMatch(/[\uac00-\ud7a3]/);
}, 120_000);

function ownedDocsFixture() {
  const root = mkdtempSync(join(tmpdir(), 'release-docs-owned-'));
  scratch.push(root);
  const bare = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  const git = (cwd: string, ...args: string[]) => commandRunner('git', args, cwd);
  git(root, 'init', '--bare', '-b', 'main', bare);
  git(root, 'clone', bare, repo);
  git(repo, 'config', 'user.name', 'Docs Fixture');
  git(repo, 'config', 'user.email', 'docs@example.invalid');
  mkdirSync(join(repo, 'release/public/docs/releases'), { recursive: true });
  mkdirSync(join(repo, 'website'), { recursive: true });
  writeFileSync(join(repo, 'release/public/docs/releases/.gitkeep'), '');
  writeFileSync(join(repo, 'release/public/docs/intro.md'), '🟡 on main — next release\n');
  writeFileSync(join(repo, 'website/pages.json'), JSON.stringify({ pages: [] }) + '\n');
  git(repo, 'add', 'release/public/docs', 'website/pages.json');
  git(repo, 'commit', '-m', 'seed');
  git(repo, 'push', '-u', 'origin', 'main');
  mkdirSync(join(state, 'release/9.9.9'), { recursive: true });
  writeFileSync(join(state, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', baseline: { ref: 'v9.9.8', sha: 'base' }, cutoff: { sha: 'cut' },
    in: [{ sha: 'one', title: 'Title', line: 'New behavior', kind: 'feat', docs: 'present', prNumber: 42 }],
    deferred: [], escalate: [],
  }));
  const context = (runId = 'run-one') => ({ runId, input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: Object.fromEntries(['gate', 'prepare', 'upgrade', 'tui'].map((id) => [id, { outcome: 'ok' }])) });
  const runner = (command: string, args: string[], cwd?: string, timeout?: number, env?: NodeJS.ProcessEnv) =>
    command === 'bun' && args[0] === 'install' ? '' : commandRunner(command, args, cwd, timeout, env);
  const execute = (runId?: string) => graphDocs(context(runId), { NODE_ENV: 'test' }, repo, runner, state);
  return { root, bare, repo, state, git, execute };
}

test('RELEASE-NODE-IDEMPOTENT docs: same run and attempt reuse the verified tree and pushed head', () => {
  const f = ownedDocsFixture();
  const first = f.execute();
  expect(first).toMatchObject({ outcome: 'ok', branch: 'release-docs/9.9.9', artifactOwner: { runId: 'run-one', attempt: 0 } });
  const head = f.git(f.repo, 'rev-parse', 'release-docs/9.9.9');
  const second = f.execute();
  expect(second).toMatchObject({ outcome: 'ok', worktree: first.worktree, artifactOwner: { runId: 'run-one', attempt: 0 } });
  expect(f.git(f.repo, 'rev-parse', 'release-docs/9.9.9')).toBe(head);
  expect(f.git(f.bare, 'rev-parse', 'release-docs/9.9.9')).toBe(head);
});

test('RELEASE-NODE-IDEMPOTENT docs: new attempt backs up local and remote refs, then pushes a descendant without force', () => {
  const f = ownedDocsFixture();
  const first = f.execute();
  expect(first.outcome).toBe('ok');
  const foreign = join(f.root, 'foreign');
  f.git(f.root, 'clone', f.bare, foreign);
  f.git(foreign, 'config', 'user.name', 'Foreign Fixture');
  f.git(foreign, 'config', 'user.email', 'foreign@example.invalid');
  f.git(foreign, 'switch', '-c', 'release-docs/9.9.9', '--track', 'origin/release-docs/9.9.9');
  writeFileSync(join(foreign, 'release/public/docs/foreign.md'), 'Old attempt note.\n');
  f.git(foreign, 'add', 'release/public/docs/foreign.md');
  f.git(foreign, 'commit', '-m', 'old attempt changed docs');
  f.git(foreign, 'push', 'origin', 'release-docs/9.9.9');
  const oldRemote = f.git(f.bare, 'rev-parse', 'release-docs/9.9.9');
  mkdirSync(join(f.state, 'release/9.9.9/resume-attempts'), { recursive: true });
  writeFileSync(join(f.state, 'release/9.9.9/resume-attempts/run-one.json'), JSON.stringify({
    version: '9.9.9', runId: 'run-one', attempts: ['2026-10-23T00:00:00.000Z'],
  }));
  const resumed = f.execute();
  expect(resumed).toMatchObject({ outcome: 'ok', artifactOwner: { runId: 'run-one', attempt: 1, remoteHead: oldRemote } });
  const backup = resumed.artifactOwner!.remoteBackup!;
  expect(f.git(f.bare, 'rev-parse', backup)).toBe(oldRemote);
  expect(f.git(f.repo, 'rev-parse', resumed.artifactOwner!.localBackup!)).toBe(f.git(first.worktree!, 'rev-parse', 'HEAD'));
  const newRemote = f.git(f.bare, 'rev-parse', 'release-docs/9.9.9');
  expect(f.git(f.repo, 'merge-base', oldRemote, newRemote)).toBe(oldRemote);
  expect(existsSync(join(resumed.worktree!, 'release/public/docs/foreign.md'))).toBe(false);
  expect(readFileSync(join(resumed.worktree!, 'release/public/docs/releases/9.9.9.md'), 'utf8')).toContain('New behavior');
  const receipt = JSON.parse(readFileSync(join(f.state, 'release/9.9.9/docs-branch-owner.json'), 'utf8'));
  expect(receipt).toMatchObject({ outcome: 'pushed', owner: { runId: 'run-one', attempt: 1, remoteBackup: backup }, head: newRemote });
});

test('RELEASE-NODE-IDEMPOTENT docs: foreign remote code changes fail closed and leave its tip untouched', () => {
  const f = ownedDocsFixture();
  expect(f.execute().outcome).toBe('ok');
  const foreign = join(f.root, 'foreign-code');
  f.git(f.root, 'clone', f.bare, foreign);
  f.git(foreign, 'config', 'user.name', 'Foreign Fixture');
  f.git(foreign, 'config', 'user.email', 'foreign@example.invalid');
  f.git(foreign, 'switch', '-c', 'release-docs/9.9.9', '--track', 'origin/release-docs/9.9.9');
  mkdirSync(join(foreign, 'src'));
  writeFileSync(join(foreign, 'src/foreign.ts'), 'export const foreign = true;\n');
  f.git(foreign, 'add', 'src/foreign.ts');
  f.git(foreign, 'commit', '-m', 'foreign code');
  f.git(foreign, 'push', 'origin', 'release-docs/9.9.9');
  const before = f.git(f.bare, 'rev-parse', 'release-docs/9.9.9');
  const result = f.execute('run-two');
  expect(result).toMatchObject({ outcome: 'error' });
  expect(result.error).toContain('outside public docs');
  expect(f.git(f.bare, 'rev-parse', 'release-docs/9.9.9')).toBe(before);
});
