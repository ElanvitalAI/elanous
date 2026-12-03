// 코드 노드 — 하니스 그래프 «코드» kind 의 격리 실행 코어 (GRAPH-CODE-NODE slice 1).
// runner 배선은 slice 2 (src/graph-runner/runner.ts = H2 단독 · TA-GRAPH-1124-PLAN §3).
// 격리 = 별도 프로세스(js = bun -e · python = python3 -c) · stdin JSON 전달 → stdout 전체가 단일 JSON 객체 · 타임아웃 SIGKILL.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export type CodeNodeLanguage = 'js' | 'python';

export interface CodeNodeSpec {
  readonly language: CodeNodeLanguage;
  readonly code: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly inputSchema?: readonly string[];
  readonly outputSchema?: readonly string[];
  readonly timeoutMs?: number;
}

export type CodeNodeErrorCode =
  | 'language'
  | 'input-schema'
  | 'timeout'
  | 'exit'
  | 'stdout-parse'
  | 'output-schema';

export type CodeNodeResult =
  | { readonly ok: true; readonly output: Record<string, unknown> }
  | { readonly ok: false; readonly error: CodeNodeErrorCode; readonly message: string; readonly stderr?: string };

const policy: unknown = parse(readFileSync(new URL('../../graphs/policies/code-node.yaml', import.meta.url), 'utf8'));
if (!policy || typeof policy !== 'object' || !('timeout_ms' in policy) || !('stderr_limit' in policy)
  || !Number.isSafeInteger(policy.timeout_ms) || (policy.timeout_ms as number) <= 0
  || !Number.isSafeInteger(policy.stderr_limit) || (policy.stderr_limit as number) <= 0) {
  throw new Error('Invalid code-node policy');
}
const defaultTimeoutMs = policy.timeout_ms as number;
const stderrLimit = policy.stderr_limit as number;

function commandFor(language: CodeNodeLanguage): readonly string[] | null {
  if (language === 'js') return ['bun', '-e'];
  if (language === 'python') return ['python3', '-c'];
  return null;
}

function missingKeys(schema: readonly string[], object: Record<string, unknown>): string[] {
  // 상속 키(constructor·toString)는 키 보유로 치지 않는다(작성자 점검표 1).
  return schema.filter((key) => !Object.prototype.hasOwnProperty.call(object, key));
}

function parseStdoutObject(stdout: string): Record<string, unknown> | null {
  const text = stdout.trim();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // JSON 아니면 아래 null 반환
  }
  return null;
}

export async function runCodeNode(spec: CodeNodeSpec): Promise<CodeNodeResult> {
  const command = commandFor(spec.language);
  if (!command) {
    return { ok: false, error: 'language', message: `unsupported code-node language: ${String(spec.language)}` };
  }
  const input: Record<string, unknown> = spec.input ?? {};
  if (spec.inputSchema) {
    const missing = missingKeys(spec.inputSchema, input);
    if (missing.length > 0) {
      return { ok: false, error: 'input-schema', message: `missing input keys: ${missing.join(', ')}` };
    }
  }
  const timeoutMs = spec.timeoutMs ?? defaultTimeoutMs;
  return new Promise<CodeNodeResult>((resolve) => {
    const child = spawn(command[0], [...command.slice(1), spec.code]);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: CodeNodeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ ok: false, error: 'timeout', message: `code exceeded timeoutMs=${timeoutMs}` });
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('error', (err: Error) => {
      finish({ ok: false, error: 'exit', message: `spawn failed: ${err.message}` });
    });
    child.on('close', (code: number | null) => {
      if (code !== 0) {
        finish({ ok: false, error: 'exit', message: `code exited with ${String(code)}`, stderr: stderr.slice(0, stderrLimit) });
        return;
      }
      const output = parseStdoutObject(stdout);
      if (!output) {
        finish({ ok: false, error: 'stdout-parse', message: 'stdout is not a single JSON object', stderr: stderr.slice(0, stderrLimit) });
        return;
      }
      if (spec.outputSchema) {
        const missing = missingKeys(spec.outputSchema, output);
        if (missing.length > 0) {
          finish({ ok: false, error: 'output-schema', message: `missing output keys: ${missing.join(', ')}` });
          return;
        }
      }
      finish({ ok: true, output });
    });
    child.stdin.on('error', () => {}); // child may exit before reading stdin (code throw) — EPIPE must not crash the runner.
    child.stdin.write(JSON.stringify(input));
    child.stdin.end();
  });
}
