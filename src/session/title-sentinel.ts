import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { inShort } from '../share/shared-thing.js';

export interface SessionTitleSentinelPolicy {
  schema: number;
  defaultTitle: string;
  maxTitleLength: number;
  placeholderTitles: string[];
}

export interface SessionTitleMessageLike {
  role?: string;
  content?: unknown;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/session-title-sentinel.yaml',
);

let cachedPolicy: SessionTitleSentinelPolicy | null = null;

export function loadSessionTitleSentinelPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): SessionTitleSentinelPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) {
    return cachedPolicy;
  }
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<SessionTitleSentinelPolicy> | null;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.schema !== 'number' ||
    typeof parsed.defaultTitle !== 'string' ||
    typeof parsed.maxTitleLength !== 'number' ||
    !Array.isArray(parsed.placeholderTitles)
  ) {
    throw new Error(`Invalid session-title-sentinel policy at ${policyPath}`);
  }
  const result: SessionTitleSentinelPolicy = {
    schema: parsed.schema,
    defaultTitle: parsed.defaultTitle,
    maxTitleLength: parsed.maxTitleLength,
    placeholderTitles: parsed.placeholderTitles.map((t) => String(t).trim().toLowerCase()),
  };
  if (policyPath === DEFAULT_POLICY_PATH) {
    cachedPolicy = result;
  }
  return result;
}

export function isPlaceholderSessionTitle(
  title: string | null | undefined,
  policy = loadSessionTitleSentinelPolicy(),
): boolean {
  const normalized = (title ?? '').trim().toLowerCase();
  if (!normalized) return true;
  return policy.placeholderTitles.includes(normalized);
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object' && 'text' in block) {
        const text = (block as { text?: unknown }).text;
        if (typeof text === 'string') parts.push(text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

export function deriveSessionTitleFromContent(
  content: unknown,
  policy = loadSessionTitleSentinelPolicy(),
): string | null {
  // The line that carries an attached file's place on disk is for the assistant. The title is what the person wrote, else the file's name.
  let attached = '';
  const text = inShort(extractTextFromContent(content)).replace(/^\[attached\] (.+)$/gmu, (_line, path: string) => { attached ||= path.trim().split(/[\\/]/).at(-1)!; return ''; });
  const collapsed = text.replace(/\s+/g, ' ').trim() || attached;
  if (!collapsed) return null;
  return collapsed.slice(0, policy.maxTitleLength).trim() || null;
}

export function deriveSessionTitleFromMessages(
  messages: readonly SessionTitleMessageLike[],
  policy = loadSessionTitleSentinelPolicy(),
): string | null {
  let fallback: string | null = null;
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const derived = deriveSessionTitleFromContent(msg.content, policy);
    if (!derived) continue;
    if (msg.role === 'user') return derived;
    if (fallback === null && msg.role !== 'tool' && msg.role !== 'system') {
      fallback = derived;
    }
  }
  return fallback;
}

export function deriveSessionTitleFromJsonlFile(
  filePath: string,
  policy = loadSessionTitleSentinelPolicy(),
): string | null {
  if (!existsSync(filePath)) return null;
  const raw = readFileSync(filePath, 'utf-8');
  let fallback: string | null = null;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed) as SessionTitleMessageLike;
      const derived = deriveSessionTitleFromContent(msg.content, policy);
      if (!derived) continue;
      if (msg.role === 'user') return derived;
      if (fallback === null && msg.role !== 'tool' && msg.role !== 'system') {
        fallback = derived;
      }
    } catch {
      // ignore malformed JSONL lines
    }
  }
  return fallback;
}
