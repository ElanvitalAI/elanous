import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { memoryRoot, writeFileDurable } from '../seat-memory/memory-files.js';
import { looksSecret } from '../seat-memory/seat-memory.js';

export type WritingStyleScope = 'work' | 'private';

export interface WritingStylePolicy {
  readonly minSentences: number;
  readonly exampleCount: number;
  readonly maxSentenceChars: number;
  readonly maxProfileChars: number;
  readonly shortMaxChars: number;
  readonly longMinChars: number;
}

export interface WritingStyleProfile {
  readonly scope: WritingStyleScope;
  readonly enabled: boolean;
  readonly updatedAt: string;
  readonly greetings: string;
  readonly endings: string;
  readonly speechLevel: string;
  readonly typicalLength: string;
  readonly preferredWords: readonly string[];
  readonly avoidedWords: readonly string[];
  readonly examples: readonly string[];
  readonly body: string;
}

export type LearnWritingStyleResult =
  | { readonly ok: true; readonly profile: WritingStyleProfile; readonly usedCount: number; readonly excludedCount: number }
  | { readonly ok: false; readonly reason: 'insufficient'; readonly message: '아직 부족해요'; readonly count: number; readonly required: number };

const DEFAULT_POLICY_PATH = resolve(policiesDir(), 'writing-style.yaml');

export function loadWritingStylePolicy(path = DEFAULT_POLICY_PATH): WritingStylePolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Partial<WritingStylePolicy> | null;
  const nums = ['minSentences', 'exampleCount', 'maxSentenceChars', 'maxProfileChars', 'shortMaxChars', 'longMinChars'] as const;
  if (!raw || typeof raw !== 'object') throw new Error('Invalid writing-style policy');
  for (const key of nums) {
    const val = raw[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val <= 0) {
      throw new Error(`Invalid writing-style policy field: ${key}`);
    }
  }
  return raw as WritingStylePolicy;
}

export function writingStyleDir(root?: string): string {
  if (root) return join(root, 'writing-style');
  return join(dirname(memoryRoot()), 'writing-style');
}

export function writingStylePath(scope: WritingStyleScope, root?: string): string {
  return join(writingStyleDir(root), `${scope}.md`);
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } | null {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const close = normalized.indexOf('\n---\n', 3);
  if (close < 0) return null;
  const meta: Record<string, string> = {};
  for (const line of normalized.slice(4, close).split('\n')) {
    const match = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (match) meta[match[1]!] = match[2]!.trim();
  }
  return { meta, body: normalized.slice(close + 5).trim() };
}

function extractLineValue(body: string, label: string): string {
  const match = new RegExp(`^-\\s*${label}\\s*:\\s*(.+)$`, 'm').exec(body);
  return match?.[1]?.trim() ?? '';
}

function extractListValue(body: string, label: string): string[] {
  const raw = extractLineValue(body, label);
  if (!raw || raw === '없음') return [];
  return raw.split(',').map((item) => item.trim()).filter(Boolean);
}

function extractExamples(body: string): string[] {
  const section = body.split(/^-\s*예시\s*:/m)[1];
  if (!section) return [];
  return section
    .split('\n')
    .map((line) => /^\s*\d+\.\s*(.+)$/.exec(line)?.[1]?.trim() ?? '')
    .filter(Boolean);
}

export function readWritingStyleProfile(scope: WritingStyleScope, root?: string): WritingStyleProfile | null {
  const filePath = writingStylePath(scope, root);
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`could not read writing style (${scope}): ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = parseFrontmatter(raw);
  if (!parsed || (parsed.meta.scope !== 'work' && parsed.meta.scope !== 'private')) {
    throw new Error(`could not read writing style (${scope}): invalid format`);
  }
  const enabled = parsed.meta.enabled === 'true' ? true : parsed.meta.enabled === 'false' ? false : null;
  if (enabled === null) throw new Error(`could not read writing style (${scope}): invalid enabled flag`);
  const { body } = parsed;
  return {
    scope: parsed.meta.scope,
    enabled,
    updatedAt: parsed.meta.updatedAt ?? '',
    greetings: extractLineValue(body, '인사'),
    endings: extractLineValue(body, '끝맺음'),
    speechLevel: extractLineValue(body, '말투'),
    typicalLength: extractLineValue(body, '보통 길이'),
    preferredWords: extractListValue(body, '자주 쓰는 말'),
    avoidedWords: extractListValue(body, '피하는 말'),
    examples: extractExamples(body),
    body,
  };
}

function serializeProfile(profile: WritingStyleProfile): string {
  return [
    '---',
    `scope: ${profile.scope}`,
    `enabled: ${profile.enabled ? 'true' : 'false'}`,
    `updatedAt: ${profile.updatedAt}`,
    '---',
    '',
    profile.body.trim(),
    '',
  ].join('\n');
}

export function saveWritingStyleProfile(profile: WritingStyleProfile, root?: string): WritingStyleProfile {
  const dir = writingStyleDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = writingStylePath(profile.scope, root);
  writeFileDurable(filePath, serializeProfile(profile));
  return profile;
}

export function updateWritingStyleProfile(
  scope: WritingStyleScope,
  patch: { readonly enabled?: boolean; readonly body?: string },
  root?: string,
): WritingStyleProfile | null {
  const existing = readWritingStyleProfile(scope, root);
  if (!existing) return null;
  const policy = loadWritingStylePolicy();
  const nextBody = patch.body !== undefined ? patch.body.trim().slice(0, policy.maxProfileChars) : existing.body;
  const updated: WritingStyleProfile = {
    ...existing,
    enabled: patch.enabled ?? existing.enabled,
    updatedAt: new Date().toISOString(),
    greetings: extractLineValue(nextBody, '인사') || existing.greetings,
    endings: extractLineValue(nextBody, '끝맺음') || existing.endings,
    speechLevel: extractLineValue(nextBody, '말투') || existing.speechLevel,
    typicalLength: extractLineValue(nextBody, '보통 길이') || existing.typicalLength,
    preferredWords: extractListValue(nextBody, '자주 쓰는 말'),
    avoidedWords: extractListValue(nextBody, '피하는 말'),
    examples: extractExamples(nextBody),
    body: nextBody,
  };
  return saveWritingStyleProfile(updated, root);
}

export function deleteWritingStyleProfile(scope: WritingStyleScope, root?: string): boolean {
  const filePath = writingStylePath(scope, root);
  try {
    unlinkSync(filePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function isCodeLike(line: string): boolean {
  if (/^\s*(?:import |export |const |let |var |function |class |return |if\s*\(|for\s*\(|while\s*\(|def |async def |SELECT |INSERT |UPDATE |curl |bun |git |npm )/i.test(line)) return true;
  if (/^\s*(?:\{|\[|<\/?[a-z]+[\s>]|#include|#!\/)/i.test(line)) return true;
  if (/=>|\{\s*$|;\s*$/.test(line) && /[{}()[\]=<>]/.test(line)) return true;
  if (/^\s*at\s+\S+\s+\([^)]+:\d+:\d+\)/.test(line)) return true;
  return false;
}

function isPastedLike(line: string): boolean {
  if (/^\s*>/.test(line)) return true;
  if (/^\s*(?:From:|Sent:|To:|Subject:|Date:|보낸\s*사람:|받은\s*사람:|제목:|날짜:|-----Original Message-----|Forwarded message|\[붙여넣기\]|\[pasted\])/i.test(line)) return true;
  return false;
}

function containsOtherName(line: string, otherNames: readonly string[]): boolean {
  for (const raw of otherNames) {
    const name = raw.trim();
    if (!name) continue;
    if (line.includes(name)) return true;
  }
  return /@[A-Za-z0-9_.-]+/.test(line);
}

export function sanitizeWritingSamples(
  rawTexts: readonly string[],
  opts: { readonly otherNames?: readonly string[]; readonly maxSentenceChars?: number } = {},
): { readonly sentences: string[]; readonly excluded: number } {
  const maxChars = opts.maxSentenceChars ?? loadWritingStylePolicy().maxSentenceChars;
  const otherNames = opts.otherNames ?? [];
  const seen = new Set<string>();
  const sentences: string[] = [];
  let excluded = 0;

  for (const raw of rawTexts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    // Strip fenced code blocks before splitting lines.
    const withoutFences = raw.replace(/```[\s\S]*?```/g, (block) => {
      if (block.trim()) excluded += 1;
      return '\n';
    });
    for (const rawLine of withoutFences.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (isPastedLike(line) || isCodeLike(line) || looksSecret(line) || containsOtherName(line, otherNames)) {
        excluded += 1;
        continue;
      }
      if (line.length > maxChars) {
        excluded += 1;
        continue;
      }
      if (!seen.has(line)) {
        seen.add(line);
        sentences.push(line);
      }
    }
  }
  return { sentences, excluded };
}

export function collectOwnChatSentences(historyDir: string): string[] {
  if (!existsSync(historyDir)) return [];
  const files = readdirSync(historyDir).filter((f) => f.endsWith('.jsonl')).sort();
  const out: string[] = [];
  for (const file of files) {
    const raw = readFileSync(join(historyDir, file), 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: { role?: unknown; content?: unknown } | null = null;
      try { parsed = JSON.parse(trimmed) as { role?: unknown; content?: unknown }; } catch { continue; }
      if (parsed?.role !== 'user') continue;
      if (typeof parsed.content === 'string') {
        out.push(parsed.content);
      } else if (Array.isArray(parsed.content)) {
        for (const block of parsed.content) {
          if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string') {
            out.push((block as { text: string }).text);
          }
        }
      }
    }
  }
  return out;
}

function analyzeSentences(sentences: readonly string[], scope: WritingStyleScope, policy: WritingStylePolicy): Omit<WritingStyleProfile, 'enabled' | 'updatedAt' | 'body'> {
  const greetingHits = new Map<string, number>();
  const greetingPatterns: ReadonlyArray<readonly [string, RegExp]> = [
    ['안녕하세요', /^안녕하세요[!.,\s]?/],
    ['안녕', /^안녕[!.,\s]?/],
    ['수고하세요', /수고하세요/],
    ['좋은 하루 되세요', /좋은\s*하루/],
    ['Hi', /^hi\b/i],
    ['Hello', /^hello\b/i],
  ];
  for (const s of sentences) {
    for (const [label, re] of greetingPatterns) {
      if (re.test(s)) greetingHits.set(label, (greetingHits.get(label) ?? 0) + 1);
    }
  }
  const topGreeting = [...greetingHits.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const greetings = topGreeting ? `${topGreeting} (인사로 시작)` : '인사 없이 바로 본론 시작';

  const endingPatterns: ReadonlyArray<readonly [string, RegExp]> = [
    ['~습니다/~ㅂ니다', /(?:습니다|ㅂ니다)[.!]?\s*$/],
    ['~요/~해요', /(?:해요|어요|아요|에요|예요|네요|죠|요)[.!?]?\s*$/],
    ['~다/~해/~지/~야 (반말 어미)', /(?:해|야|지|거야|거든|어|아|다|냐|니|ㅋ+|ㅎ+)[.!?]?\s*$/],
  ];
  const endingCounts = new Map<string, number>();
  for (const s of sentences) {
    for (const [label, re] of endingPatterns) {
      if (re.test(s)) { endingCounts.set(label, (endingCounts.get(label) ?? 0) + 1); break; }
    }
  }
  const topEnding = [...endingCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '~요';

  const formalCount = (endingCounts.get('~습니다/~ㅂ니다') ?? 0) + (endingCounts.get('~요/~해요') ?? 0);
  const casualCount = endingCounts.get('~다/~해/~지/~야 (반말 어미)') ?? 0;
  const targetNote = scope === 'work' ? '업무 상대' : '친한 사람';
  const speechLevel = casualCount > formalCount
    ? `반말 (${targetNote})`
    : formalCount > casualCount
      ? `존댓말 (${targetNote})`
      : `혼합 (${targetNote})`;

  const avgChars = Math.round(sentences.reduce((sum, s) => sum + s.length, 0) / sentences.length);
  const typicalLength = avgChars <= policy.shortMaxChars
    ? `짧음 (평균 ${avgChars}자)`
    : avgChars >= policy.longMinChars
      ? `긴 편 (평균 ${avgChars}자)`
      : `보통 (평균 ${avgChars}자)`;

  const tokenCounts = new Map<string, number>();
  const skipTokens = new Set(['그냥', '오늘', '내일', '지금', '이거', '저거', '안녕하세요', '안녕', '감사합니다', '부탁드립니다']);
  for (const s of sentences) {
    for (const token of s.split(/[^\p{L}\p{N}]+/u)) {
      if (token.length < 2 || skipTokens.has(token)) continue;
      tokenCounts.set(token, (tokenCounts.get(token) ?? 0) + 1);
    }
  }
  const preferredWords = [...tokenCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([word]) => word);
  if (preferredWords.length === 0) preferredWords.push(casualCount > formalCount ? '바로' : '확인');

  const avoidedWords = casualCount > formalCount
    ? ['과도한 격식체', '장황한 서론']
    : ['반말 어미', '모호한 줄임말'];

  const examples = buildInventedExamples({
    scope,
    greeting: topGreeting,
    casual: casualCount > formalCount,
    formalBieup: topEnding === '~습니다/~ㅂ니다',
    long: avgChars >= policy.longMinChars,
    count: policy.exampleCount,
  });

  return { scope, greetings, endings: topEnding, speechLevel, typicalLength, preferredWords, avoidedWords, examples };
}

function buildInventedExamples(opts: {
  readonly scope: WritingStyleScope;
  readonly greeting?: string;
  readonly casual: boolean;
  readonly formalBieup: boolean;
  readonly long: boolean;
  readonly count: number;
}): string[] {
  const g = opts.greeting ? `${opts.greeting}. ` : '';
  const pool = opts.casual
    ? [
        `${g}방금 확인했어, 오늘 오후에 다시 얘기하자`,
        `${g}이거 먼저 처리해 두고 바로 공유할게`,
        `${g}내일 오전이면 괜찮아, 그때 보자`,
      ]
    : opts.formalBieup
      ? opts.long
        ? [
            `${g}보내주신 자료와 일정 내용을 꼼꼼하게 확인했습니다. 말씀하신 부분은 내일 오전까지 정리해서 다시 회신드리겠습니다.`,
            `${g}이번 주 회의 안건과 관련하여 몇 가지 확인이 필요한 사항이 있습니다. 검토 후 편하신 시간에 말씀 부탁드립니다.`,
            `${g}요청하신 초안은 말씀해 주신 방향에 맞춰서 보완해 두었습니다. 추가 수정이 필요하시면 언제든 알려주시기 바랍니다.`,
          ]
        : [
            `${g}전달해 주신 내용 확인했습니다. 내일 오전 중으로 정리해서 회신드리겠습니다.`,
            `${g}일정 조율 건 확인 부탁드립니다. 검토 후 다시 연락드리겠습니다.`,
            `${g}요청하신 문서 초안 공유드립니다. 확인 후 의견 부탁드립니다.`,
          ]
      : [
          `${g}보내주신 내용 확인했어요. 오늘 안에 정리해서 다시 알려드릴게요.`,
          `${g}일정은 말씀하신 시간으로 맞춰볼게요. 확인 후 말씀 부탁드려요.`,
          `${g}관련 문서 초안 먼저 공유드려요. 수정할 부분 있으면 편하게 알려주세요.`,
        ];
  return pool.slice(0, opts.count);
}

function formatProfileBody(facts: Omit<WritingStyleProfile, 'enabled' | 'updatedAt' | 'body'>): string {
  const title = facts.scope === 'work' ? '내 글투 (업무)' : '내 글투 (개인)';
  return [
    `# ${title}`,
    `- 인사: ${facts.greetings}`,
    `- 끝맺음: ${facts.endings}`,
    `- 말투: ${facts.speechLevel}`,
    `- 보통 길이: ${facts.typicalLength}`,
    `- 자주 쓰는 말: ${facts.preferredWords.join(', ') || '없음'}`,
    `- 피하는 말: ${facts.avoidedWords.join(', ') || '없음'}`,
    '- 예시:',
    ...facts.examples.map((ex, idx) => `  ${idx + 1}. ${ex}`),
  ].join('\n');
}

export async function learnWritingStyle(opts: {
  readonly scope: WritingStyleScope;
  readonly root?: string;
  readonly historyDir?: string;
  readonly localSentences?: readonly string[];
  readonly addedText?: string;
  readonly otherNames?: readonly string[];
  readonly policy?: WritingStylePolicy;
  readonly llm?: (system: string, user: string) => Promise<string>;
}): Promise<LearnWritingStyleResult> {
  const policy = opts.policy ?? loadWritingStylePolicy();
  const fromHistory = opts.historyDir ? collectOwnChatSentences(opts.historyDir) : [];
  const rawSources = [...fromHistory, ...(opts.localSentences ?? []), ...(opts.addedText ? [opts.addedText] : [])];
  const { sentences, excluded } = sanitizeWritingSamples(rawSources, {
    otherNames: opts.otherNames,
    maxSentenceChars: policy.maxSentenceChars,
  });

  if (sentences.length < policy.minSentences) {
    return { ok: false, reason: 'insufficient', message: '아직 부족해요', count: sentences.length, required: policy.minSentences };
  }

  const facts = analyzeSentences(sentences, opts.scope, policy);
  let body = formatProfileBody(facts);

  // Optional local/subscription LLM refinement using ONLY sanitized sentences (never sent to Elanous server).
  if (opts.llm) {
    try {
      const llmOut = await opts.llm(
        'Summarize the user writing style in Korean keeping the exact bullet labels (- 인사:, - 끝맺음:, - 말투:, - 보통 길이:, - 자주 쓰는 말:, - 피하는 말:, - 예시: 1..3).',
        sentences.join('\n'),
      );
      if (llmOut.includes('- 인사:') && llmOut.includes('- 끝맺음:') && llmOut.includes('- 보통 길이:')) {
        body = llmOut.trim().slice(0, policy.maxProfileChars);
      }
    } catch {
      // Fall back to deterministic local extraction if subscription LLM is unavailable.
    }
  }

  const profile: WritingStyleProfile = {
    ...facts,
    enabled: true,
    updatedAt: new Date().toISOString(),
    body: body.slice(0, policy.maxProfileChars),
  };
  saveWritingStyleProfile(profile, opts.root);
  return { ok: true, profile, usedCount: sentences.length, excludedCount: excluded };
}
