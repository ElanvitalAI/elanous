// ELN-INPUT-API — the eln input socket's rules (graphs/policies/eln-input.yaml · 내부 문서 `ELN-INPUT-API` §2).
// 대표 12-02 17:0x «eln input 에 API 나 기타 입력 방법이 있어야 첨부나 기타 행위를 쉘 작업대에서 전달할 수 있지 않나요?»
// A malformed pack throws, naming the field — no silent default (the TUI then opens no input socket and logs why).
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parse } from 'yaml';

export interface ElnInputPolicy {
  /** A paste over this many UTF-8 bytes (or `asFile`) becomes a file chip instead of inline text. */
  readonly pasteInlineMaxBytes: number;
  /** The person typed within this long → machine input waits (person first). */
  readonly typingQuietMs: number;
  /** Most machine requests waiting at once; one more answers `queue-full`. */
  readonly queueMax: number;
  /** One request line is at most this many bytes (bounds every string in it). */
  readonly requestMaxBytes: number;
  /** Paste files live under `<state root>/<pasteDir>/<pane>/` (relative to the state root). */
  readonly pasteDir: string;
}

export const elnInputPolicyPath = (): string => join(import.meta.dir, '../../../graphs/policies/eln-input.yaml');

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`eln-input policy: ${field} must be a positive integer`);
  return value;
}

export function parseElnInputPolicy(text: string): ElnInputPolicy {
  const raw = parse(text) as { version?: unknown; eln_input?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('eln-input policy: version must be 1');
  const body = raw.eln_input;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('eln-input policy: eln_input must be a mapping');
  const pasteDir = body.paste_dir;
  if (typeof pasteDir !== 'string' || !pasteDir.trim() || isAbsolute(pasteDir) || pasteDir.split(/[\\/]/).includes('..')) {
    throw new Error('eln-input policy: eln_input.paste_dir must be a relative path inside the state root');
  }
  return {
    pasteInlineMaxBytes: positiveInt(body.paste_inline_max_bytes, 'eln_input.paste_inline_max_bytes'),
    typingQuietMs: positiveInt(body.typing_quiet_ms, 'eln_input.typing_quiet_ms'),
    queueMax: positiveInt(body.queue_max, 'eln_input.queue_max'),
    requestMaxBytes: positiveInt(body.request_max_bytes, 'eln_input.request_max_bytes'),
    pasteDir: pasteDir.trim(),
  };
}

export function loadElnInputPolicy(path = elnInputPolicyPath()): ElnInputPolicy {
  if (!existsSync(path)) throw new Error(`eln-input policy missing: ${path}`);
  return parseElnInputPolicy(readFileSync(path, 'utf8'));
}
