import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  adoptSession,
  appendMessage,
  createSession,
  listSessions,
  loadSession,
  replaceSessionHistory,
} from './index.js';
import {
  deriveSessionTitleFromContent,
  isPlaceholderSessionTitle,
  loadSessionTitleSentinelPolicy,
} from './title-sentinel.js';

const BASE_NOW_MS = 1_800_000_000_000;
const ts = (offsetMs: number) => new Date(BASE_NOW_MS + offsetMs).toISOString();
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe('SESSION-TITLE-NEW-SESSION-SENTINEL', () => {
  test('loads declarative policy and identifies placeholder titles cleanly', () => {
    const policy = loadSessionTitleSentinelPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.defaultTitle).toBe('(new session)');
    expect(policy.maxTitleLength).toBe(60);
    expect(isPlaceholderSessionTitle('(new session)', policy)).toBe(true);
    expect(isPlaceholderSessionTitle('(empty)', policy)).toBe(true);
    expect(isPlaceholderSessionTitle('   ', policy)).toBe(true);
    expect(isPlaceholderSessionTitle('Real conversation title', policy)).toBe(false);
    expect(deriveSessionTitleFromContent('   \n\t  ', policy)).toBeNull();
    expect(deriveSessionTitleFromContent('  Check   deployment\nstatus  ', policy)).toBe(
      'Check deployment status',
    );
  });

  test('appendMessage skips whitespace-only first user message instead of locking title to (empty), then titles on first non-empty turn', () => {
    const root = tempRoot('sess-title-append-');
    const created = createSession({ source: 'cli' }, root);
    expect(created.title).toBe('(new session)');

    const afterBlank = appendMessage(
      created.id,
      { role: 'user', content: '   ', ts: ts(1_000) },
      root,
    );
    expect(afterBlank.title).toBe('(new session)');

    const afterReal = appendMessage(
      created.id,
      { role: 'user', content: 'Fix resume picker session titles', ts: ts(2_000) },
      root,
    );
    expect(afterReal.title).toBe('Fix resume picker session titles');

    const afterSecond = appendMessage(
      created.id,
      { role: 'user', content: 'Follow-up question', ts: ts(3_000) },
      root,
    );
    expect(afterSecond.title).toBe('Fix resume picker session titles');
  });

  test('replaceSessionHistory (adopted TUI/ACP session) derives title from first user message instead of staying (new session)', () => {
    const root = tempRoot('sess-title-replace-');
    const meta = replaceSessionHistory(
      'adopted-acp-1',
      [
        { role: 'user', content: 'Inspect why picker shows new session', ts: ts(10_000) },
        { role: 'assistant', content: 'Checking index.ts now.', ts: ts(12_000) },
      ],
      root,
    );
    expect(meta.title).toBe('Inspect why picker shows new session');
    expect(listSessions({}, root)[0]?.title).toBe('Inspect why picker shows new session');
  });

  test('listSessions and loadSession heal legacy index entries stuck on (new session) when turns exist on disk', () => {
    const root = tempRoot('sess-title-legacy-');
    const adopted = adoptSession('legacy-stuck-1', { source: 'tui' }, root);
    expect(adopted.title).toBe('(new session)');

    const jsonlPath = join(root, 'legacy-stuck-1.jsonl');
    writeFileSync(
      jsonlPath,
      [
        JSON.stringify({ role: 'user', content: 'Legacy turn that lacked auto-title', ts: ts(20_000) }),
        JSON.stringify({ role: 'assistant', content: 'Recovered cleanly.', ts: ts(25_000) }),
      ].join('\n') + '\n',
      'utf-8',
    );
    const idxPath = join(root, 'index.json');
    const idx = JSON.parse(readFileSync(idxPath, 'utf-8')) as Array<Record<string, unknown>>;
    idx[0]!.messageCount = 2;
    idx[0]!.title = '(new session)';
    writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n', 'utf-8');

    const listed = listSessions({}, root);
    expect(listed[0]?.title).toBe('Legacy turn that lacked auto-title');

    const loaded = loadSession('legacy-stuck-1', root);
    expect(loaded?.meta.title).toBe('Legacy turn that lacked auto-title');
  });
});

describe('a chat that starts with an attached file', () => {
  const path = 'C:\\tmp\\elanous-attachments\\att-my22g0dg-yure\\견적서.csv';
  test('takes the words of the person, never the place of the file on disk', () => {
    expect(deriveSessionTitleFromContent(`[attached] ${path}\n\n이 표의 합계를 확인해 줘`)).toBe('이 표의 합계를 확인해 줘');
    expect(deriveSessionTitleFromContent([{ type: 'text', text: `[attached] ${path}\n\n확인해 줘` }, { type: 'resource_link' }])).toBe('확인해 줘');
  });
  test('the same when the page sends the file line and the words as two blocks', () => {
    expect(deriveSessionTitleFromContent([{ type: 'text', text: `[attached] ${path}` }, { type: 'text', text: '확인해 줘' }])).toBe('확인해 줘');
  });
  test('without words, takes the name of the file', () => {
    expect(deriveSessionTitleFromContent(`[attached] ${path}`)).toBe('견적서.csv');
    expect(deriveSessionTitleFromContent('[attached] /tmp/elanous-attachments/att-a-b123/note.pdf')).toBe('note.pdf');
  });
});
