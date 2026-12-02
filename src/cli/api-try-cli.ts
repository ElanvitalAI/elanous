// ── api-try-cli — 로컬·시뮬 앱 API 시험 호출 CLI (APP-API-TRY-CLI) ──
//
// `elanous api try <url>` — 생성 앱 또는 로컬 넥서스 API 를 CLI 에서 안전하게 시험 호출한다.
//   - `--dry-run` : 실제 전송 없이 정제된 요청 계획(비밀 헤더 마스킹)만 출력
//   - `--sim-har <path>` : HAR 1.2 픽스처 기반 오프라인 시뮬레이션 응답 재생(네트워크 0)
//   - `--json` : 상태·지연·정제 헤더·본문을 구조화 JSON 으로 출력

import { readFileSync } from 'node:fs';
import type { Command } from 'commander';

export interface ApiTryRequestPlan {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly mode: 'live' | 'sim-har' | 'dry-run';
}

export interface ApiTryResponseSummary {
  readonly ok: boolean;
  readonly mode: 'live' | 'sim-har' | 'dry-run';
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly statusText: string;
  readonly latencyMs: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
  readonly bodyJson?: unknown;
}

export interface ApiTryDeps {
  readonly fetchFn?: typeof fetch;
  readonly out?: { readonly log: (line: string) => void; readonly error: (line: string) => void };
  readonly exit?: (code: number) => void;
  readonly nowMs?: () => number;
}

const SENSITIVE_HEADER_RE = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i;

/** 출력용 헤더에서 인증·쿠키 비밀 값을 `[REDACTED]` 로 가린다. */
export function redactCliHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k.toLowerCase()] = SENSITIVE_HEADER_RE.test(k) ? '[REDACTED]' : v;
  }
  return out;
}

/** `Key: Value` 형식의 `--header` 인자 배열을 파싱한다. */
export function parseHeaderFlags(entries: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const raw of entries) {
    const idx = raw.indexOf(':');
    if (idx <= 0) {
      throw new Error(`invalid --header format (expected "Name: Value"): ${raw}`);
    }
    const name = raw.slice(0, idx).trim();
    const value = raw.slice(idx + 1).trim();
    if (!name) throw new Error(`empty header name in: ${raw}`);
    headers[name] = value;
  }
  return headers;
}

/** http/https URL 만 허용(file:, javascript: 등 비허용 스킴 fail-closed 거부). */
export function validateApiTryUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`invalid URL for api try: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`unsupported URL scheme for api try (http/https only): ${parsed.protocol}`);
  }
  return parsed.toString();
}

interface MinimalHarEntry {
  request?: { method?: string; url?: string };
  response?: {
    status?: number;
    statusText?: string;
    headers?: Array<{ name?: string; value?: string }>;
    content?: { text?: string };
  };
}

function lookupHarMatch(
  harPath: string,
  method: string,
  url: string,
): { status: number; statusText: string; headers: Record<string, string>; bodyText: string } {
  const parsed = JSON.parse(readFileSync(harPath, 'utf8')) as { log?: { entries?: MinimalHarEntry[] } };
  const entries = parsed.log?.entries ?? [];
  const wantedMethod = method.toUpperCase();
  const match = entries.find(
    (entry) =>
      (entry.request?.method ?? 'GET').toUpperCase() === wantedMethod &&
      entry.request?.url === url,
  );
  if (!match || !match.response) {
    throw new Error(`no matching HAR entry for ${wantedMethod} ${url} in ${harPath}`);
  }
  const headers: Record<string, string> = {};
  for (const h of match.response.headers ?? []) {
    if (typeof h.name === 'string' && typeof h.value === 'string') {
      headers[h.name.toLowerCase()] = h.value;
    }
  }
  return {
    status: match.response.status ?? 200,
    statusText: match.response.statusText ?? 'OK',
    headers,
    bodyText: match.response.content?.text ?? '',
  };
}

export interface ExecuteApiTryInput {
  readonly url: string;
  readonly method?: string;
  readonly headers?: readonly string[];
  readonly data?: string;
  readonly dryRun?: boolean;
  readonly simHarPath?: string;
}

/** 단일 API 시험 호출을 실행하고 정제된 결과 요약을 반환한다. */
export async function executeApiTry(
  input: ExecuteApiTryInput,
  deps: ApiTryDeps = {},
): Promise<ApiTryResponseSummary> {
  const url = validateApiTryUrl(input.url);
  const method = (input.method ?? 'GET').toUpperCase();
  const rawHeaders = parseHeaderFlags(input.headers ?? []);
  const body = input.data ?? null;
  const now = deps.nowMs ?? (() => Date.now());

  if (input.dryRun) {
    const plan: ApiTryRequestPlan = {
      method,
      url,
      headers: redactCliHeaders(rawHeaders),
      body,
      mode: 'dry-run',
    };
    return {
      ok: true,
      mode: 'dry-run',
      method,
      url,
      status: 0,
      statusText: 'DRY_RUN',
      latencyMs: 0,
      headers: plan.headers,
      bodyText: JSON.stringify(plan),
      bodyJson: plan,
    };
  }

  const started = now();
  if (input.simHarPath) {
    const hit = lookupHarMatch(input.simHarPath, method, url);
    let bodyJson: unknown;
    try { bodyJson = JSON.parse(hit.bodyText); } catch { /* plain text */ }
    return {
      ok: hit.status >= 200 && hit.status < 400,
      mode: 'sim-har',
      method,
      url,
      status: hit.status,
      statusText: hit.statusText,
      latencyMs: Math.max(0, Math.round(now() - started)),
      headers: redactCliHeaders(hit.headers),
      bodyText: hit.bodyText,
      ...(bodyJson !== undefined ? { bodyJson } : {}),
    };
  }

  const fetchImpl = deps.fetchFn ?? fetch;
  const response = await fetchImpl(url, {
    method,
    headers: rawHeaders,
    ...(body !== null && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
  });
  const bodyText = await response.text();
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((val, key) => {
    responseHeaders[key.toLowerCase()] = val;
  });
  let bodyJson: unknown;
  try { bodyJson = JSON.parse(bodyText); } catch { /* plain text */ }

  return {
    ok: response.ok,
    mode: 'live',
    method,
    url,
    status: response.status,
    statusText: response.statusText || 'OK',
    latencyMs: Math.max(0, Math.round(now() - started)),
    headers: redactCliHeaders(responseHeaders),
    bodyText,
    ...(bodyJson !== undefined ? { bodyJson } : {}),
  };
}

/** `elanous api try <url>` 명령을 Commander 트리에 등록한다. */
export function registerApiTryCommand(program: Command, deps: ApiTryDeps = {}): void {
  const out = deps.out ?? { log: (s: string) => console.log(s), error: (s: string) => console.error(s) };
  const exit = deps.exit ?? ((code: number) => { process.exitCode = code; });

  const api = program.command('api').description('앱 API 로컬·시뮬 시험 도구');
  api
    .command('try <url>')
    .description('로컬 또는 HAR 시뮬레이션 앱 API 엔드포인트를 안전하게 시험 호출한다')
    .option('-X, --method <method>', 'HTTP 메서드', 'GET')
    .option('-H, --header <header>', '요청 헤더 (Name: Value · 반복 가능)', (val: string, prev: string[]) => [...prev, val], [] as string[])
    .option('-d, --data <payload>', '요청 본문 문자열')
    .option('--sim-har <path>', 'HAR 1.2 파일에서 오프라인 응답 재생')
    .option('--dry-run', '실제 전송 없이 정제된 요청 계획만 출력')
    .option('--json', '결과를 JSON 으로 출력')
    .action(async (url: string, opts: {
      method: string;
      header: string[];
      data?: string;
      simHar?: string;
      dryRun?: boolean;
      json?: boolean;
    }) => {
      try {
        const result = await executeApiTry(
          {
            url,
            method: opts.method,
            headers: opts.header,
            data: opts.data,
            dryRun: opts.dryRun,
            simHarPath: opts.simHar,
          },
          deps,
        );
        if (opts.json) {
          out.log(JSON.stringify(result, null, 2));
        } else {
          out.log(`${result.method} ${result.url} -> ${result.status} ${result.statusText} (${result.mode} · ${result.latencyMs}ms)`);
          if (result.bodyText) out.log(result.bodyText);
        }
        if (!result.ok) exit(1);
      } catch (err) {
        out.error(err instanceof Error ? err.message : String(err));
        exit(2);
      }
    });
}
