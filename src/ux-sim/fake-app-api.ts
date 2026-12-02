// ── fake-app-api — 앱 API 모의 녹화·HAR 1.2 변환·재현 시뮬레이터 (APP-API-MOCK-RECORD) ──
//
// `src/webclone/network-record.ts` 의 RecordedRequest / HAR 1.2 표현과
// `src/ux-sim/fake-fetch.ts` 의 createFakeFetchDevice 를 연결해,
// 실제 외부 네트워크 호출 0 으로 앱 API 요청/응답을 녹화·정제(비밀 헤더 마스킹)·재현한다.

import { createFakeFetchDevice, type FakeFetchDevice, type FakeFetchRoute } from './fake-fetch.js';
import type { RecordedRequest } from '../webclone/network-record.js';

export interface FakeAppApiExchange {
  readonly method: string;
  readonly url: string;
  readonly requestHeaders?: Readonly<Record<string, string>>;
  readonly requestBody?: string | null;
  readonly status: number;
  readonly statusText?: string;
  readonly responseHeaders?: Readonly<Record<string, string>>;
  readonly responseBody: string;
  readonly mimeType?: string;
  readonly step?: { readonly index: number; readonly label: string } | null;
}

export interface HarHeaderEntry {
  readonly name: string;
  readonly value: string;
}

export interface FakeAppApiHarEntry {
  readonly startedDateTime: string;
  readonly time: number;
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly headers: readonly HarHeaderEntry[];
    readonly postData?: { readonly mimeType: string; readonly text: string };
  };
  readonly response: {
    readonly status: number;
    readonly statusText: string;
    readonly headers: readonly HarHeaderEntry[];
    readonly content: {
      readonly size: number;
      readonly mimeType: string;
      readonly text: string;
    };
  };
}

export interface FakeAppApiHarArchive {
  readonly log: {
    readonly version: '1.2';
    readonly creator: { readonly name: 'elanous-fake-app-api'; readonly version: '1.0' };
    readonly entries: readonly FakeAppApiHarEntry[];
  };
}

const SENSITIVE_HEADER_PATTERN = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i;

/** 민감 인증 헤더 값을 `[REDACTED]` 로 치환해 녹화본에 비밀이 남지 않게 한다. */
export function redactApiHeaders(
  headers: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!headers) return clean;
  for (const [key, value] of Object.entries(headers)) {
    clean[key.toLowerCase()] = SENSITIVE_HEADER_PATTERN.test(key) ? '[REDACTED]' : value;
  }
  return clean;
}

/** `RecordedRequest` (network-record.ts) 목록을 재현 가능한 `FakeAppApiExchange` 목록으로 변환한다. */
export function exchangesFromRecordedRequests(
  records: readonly RecordedRequest[],
): FakeAppApiExchange[] {
  return records
    .filter((rec) => rec.outcome === 'finished' && rec.status !== null)
    .map((rec) => ({
      method: rec.method.toUpperCase(),
      url: rec.url,
      requestHeaders: redactApiHeaders(rec.requestHeaders),
      requestBody: rec.postData,
      status: rec.status!,
      statusText: rec.statusText || 'OK',
      responseHeaders: redactApiHeaders(rec.responseHeaders),
      responseBody: rec.body ?? '',
      mimeType: rec.mimeType ?? 'application/json',
      step: rec.step,
    }));
}

/** 녹화된 교환 목록을 표준 HAR 1.2 JSON 구조로 직렬화한다. */
export function buildFakeAppApiHar(
  exchanges: readonly FakeAppApiExchange[],
  now: () => Date = () => new Date(),
): FakeAppApiHarArchive {
  const timestamp = now().toISOString();
  return {
    log: {
      version: '1.2',
      creator: { name: 'elanous-fake-app-api', version: '1.0' },
      entries: exchanges.map((ex) => {
        const reqHeaders = redactApiHeaders(ex.requestHeaders);
        const resHeaders = redactApiHeaders(ex.responseHeaders);
        const mimeType = ex.mimeType ?? resHeaders['content-type'] ?? 'application/json';
        return {
          startedDateTime: timestamp,
          time: 1,
          request: {
            method: ex.method.toUpperCase(),
            url: ex.url,
            headers: Object.entries(reqHeaders).map(([name, value]) => ({ name, value })),
            ...(ex.requestBody !== undefined && ex.requestBody !== null
              ? { postData: { mimeType: reqHeaders['content-type'] ?? 'application/json', text: ex.requestBody } }
              : {}),
          },
          response: {
            status: ex.status,
            statusText: ex.statusText ?? 'OK',
            headers: Object.entries(resHeaders).map(([name, value]) => ({ name, value })),
            content: {
              size: Buffer.byteLength(ex.responseBody, 'utf8'),
              mimeType,
              text: ex.responseBody,
            },
          },
        };
      }),
    },
  };
}

/** HAR 1.2 아카이브에서 모의 교환 목록을 복원한다. */
export function exchangesFromHarArchive(har: FakeAppApiHarArchive): FakeAppApiExchange[] {
  return har.log.entries.map((entry) => {
    const reqHeaders: Record<string, string> = {};
    for (const h of entry.request.headers) reqHeaders[h.name.toLowerCase()] = h.value;
    const resHeaders: Record<string, string> = {};
    for (const h of entry.response.headers) resHeaders[h.name.toLowerCase()] = h.value;
    return {
      method: entry.request.method.toUpperCase(),
      url: entry.request.url,
      requestHeaders: redactApiHeaders(reqHeaders),
      requestBody: entry.request.postData?.text ?? null,
      status: entry.response.status,
      statusText: entry.response.statusText,
      responseHeaders: redactApiHeaders(resHeaders),
      responseBody: entry.response.content.text,
      mimeType: entry.response.content.mimeType,
    };
  });
}

export interface FakeAppApiSimulator {
  readonly device: FakeFetchDevice;
  readonly recordedExchanges: () => readonly FakeAppApiExchange[];
  readonly toHar: () => FakeAppApiHarArchive;
  readonly restore: () => void;
}

/**
 * 녹화된 교환(또는 HAR 1.2)으로 `createFakeFetchDevice` 기반의 오프라인 앱 API 시뮬레이터를 연다.
 * 동일 method+url 에 여러 응답이 녹화되어 있으면 순차 재생하며 마지막 응답을 유지한다.
 */
export function createFakeAppApiSimulator(
  source: readonly FakeAppApiExchange[] | FakeAppApiHarArchive,
  options: { readonly now?: () => Date } = {},
): FakeAppApiSimulator {
  const initialExchanges: readonly FakeAppApiExchange[] = Array.isArray(source)
    ? source
    : exchangesFromHarArchive(source as FakeAppApiHarArchive);
  if (initialExchanges.length === 0) {
    throw new Error('fake-app-api: at least one exchange is required');
  }

  const grouped = new Map<string, FakeAppApiExchange[]>();
  for (const ex of initialExchanges) {
    const key = `${ex.method.toUpperCase()} ${ex.url}`;
    const list = grouped.get(key) ?? [];
    list.push(ex);
    grouped.set(key, list);
  }

  const playCounts = new Map<string, number>();
  const liveRecorded: FakeAppApiExchange[] = [];
  const routes: FakeFetchRoute[] = [];

  for (const [key, list] of grouped.entries()) {
    const [method, ...urlParts] = key.split(' ');
    const url = urlParts.join(' ');
    routes.push({
      method,
      url,
      response: (req) => {
        const index = playCounts.get(key) ?? 0;
        playCounts.set(key, index + 1);
        const chosen = list[Math.min(index, list.length - 1)];
        const headers = new Headers(chosen.responseHeaders ?? {});
        if (!headers.has('content-type')) {
          headers.set('content-type', chosen.mimeType ?? 'application/json; charset=utf-8');
        }
        liveRecorded.push({
          method: req.method.toUpperCase(),
          url: req.url,
          requestHeaders: redactApiHeaders(req.headers),
          requestBody: req.body,
          status: chosen.status,
          statusText: chosen.statusText ?? 'OK',
          responseHeaders: redactApiHeaders(chosen.responseHeaders),
          responseBody: chosen.responseBody,
          mimeType: chosen.mimeType ?? 'application/json',
        });
        return new Response(chosen.responseBody, {
          status: chosen.status,
          statusText: chosen.statusText ?? 'OK',
          headers,
        });
      },
    });
  }

  const device = createFakeFetchDevice(routes);
  return {
    device,
    recordedExchanges: () => [...liveRecorded],
    toHar: () => buildFakeAppApiHar(liveRecorded, options.now),
    restore: () => device.restore(),
  };
}
