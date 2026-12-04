// SIM-WORLD-WEBCHAT-GROUNDING (SIM-WORLD-P0-SWEEP ⑤ · OP #120728 — 회원 웹채팅 그라운딩 장면 3개):
// the member web-chat's grounding axes replayed on the kernel contract. Each scenario drives the REAL
// code path — the real `handlePromptStreamPost` behind the real `startNexusHttpServer` boot, the real
// `marketQuote` router + `formatMarketQuote` formatter, the real `maskShareText` share masker; only the
// outside (the LLM credentials · the network egress · the toss token) is seamed — by environment
// isolation inside the scenario universe (no monkey-patching of product code, no real key ever loads).
//
//  WC-C1 — grok(LLM) 실패: an LLM-credential-less prompt turn still answers the member through the
//          SSE contract: 200 → `turn-begin` → terminal `error { error: 'turn_failed', message }` —
//          never a stack trace, never a silent freeze. (meta-api.ts:1083-1086, 1488-1491 — "Errors are
//          emitted as terminal `error` events rather than HTTP error statuses".)
//  WC-C2 — 시세 키 없음: with no toss token and no spawnable quote egress, `marketQuote` stays
//          fail-soft — `{ source: 'none', note: '조회 실패' }` — and `formatMarketQuote` renders the
//          member-facing 조회 실패 line, not `undefined`. (market-quote.ts:96-159, toss-quote.ts:64.)
//  WC-C3 — 비밀 차단: the one real share-egress masker (`maskShareText`, POST /v1/captures path) masks
//          both the injected literal and the token-shaped value `•••` before anything leaves. Note the
//          honest boundary this pack records: the webchat QUESTION path itself carries no masker today
//          (the member-scoped session history + 403 session-not-owned are its guard, not redaction).
//          (share-capture.ts:9-62 · webchat-session-history #39431.)
//
// Ids are WC-C* — the kernel's precheck 5 refuses a pack-global id collision (op-channel owns OP-C*,
// capsule-events owns C*).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startNexusHttpServer } from '../../../../src/nexus/api/http-server.js';
import { NexusEventBus } from '../../../../src/nexus/api/event-bus.js';
import { createNexusState } from '../../../../src/nexus/state/state.js';
import { TabRegistry } from '../../../../src/nexus/state/tab-registry.js';
import { marketQuote, formatMarketQuote } from '../../../../src/domains/market-quote.js';
import { _setTossToken } from '../../../../src/domains/toss-quote.js';
import { maskShareText } from '../../../../src/share/public-mask.js';
import { DaemonSessionHistory } from '../../../../src/boot/daemon-runtime.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** LLM 자격 후보 env — 시나리오 유니버스 안에서만 지우고 finally 로 복구(호스트의 진짜 키는 안 씀). */
const LLM_CREDENTIAL_KEYS = [
  'XAI_API_KEY', 'GROK_CODE_XAI_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY', 'ZAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
] as const;

interface SseFrame { readonly event: string; readonly data: Record<string, unknown> | null }

/** `event: X\ndata: {...}\n\n` SSE 청크를 프레임으로. 터미널(error|turn-end) 프레임 또는 스트림 종료까지. */
async function collectSseFrames(response: Response, wallMs = 30_000): Promise<readonly SseFrame[]> {
  const reader = response.body!.getReader();
  const dec = new TextDecoder();
  const frames: SseFrame[] = [];
  let buf = '';
  const deadline = Date.now() + wallMs;
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const lines = chunk.split('\n');
        const event = lines.find((line) => line.startsWith('event: '))?.slice(7) ?? null;
        if (!event) continue;
        const dataLine = lines.find((line) => line.startsWith('data: '))?.slice(6);
        let data: Record<string, unknown> | null = null;
        if (dataLine !== undefined) { try { data = JSON.parse(dataLine) as Record<string, unknown>; } catch { data = null; } }
        frames.push({ event, data });
        if (event === 'error' || event === 'turn-end') return frames;
      }
    }
  } finally { try { await reader.cancel(); } catch { /* already closed */ } }
  return frames;
}

/** WC-C1 · grok(LLM) 실패 축: 자격 없는 턴도 회원에게 SSE 계약대로 안내 프레임을 내며 끝난다. */
const wcC1: SimWorldScenario = {
  id: 'WC-C1',
  title: 'a credential-less LLM turn answers the member through the SSE contract: turn-begin then a terminal turn_failed error frame, never a stack trace',
  async run(ctx) {
    const stateDir = join(ctx.universeRoot, 'webchat-wc-c1');
    mkdirSync(stateDir, { recursive: true });
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of LLM_CREDENTIAL_KEYS) savedEnv[key] = process.env[key];
    const savedKeep = process.env.ELANOUS_KEEP_ENV_KEYS;
    let server: ReturnType<typeof startNexusHttpServer> | undefined;
    try {
      for (const key of LLM_CREDENTIAL_KEYS) delete process.env[key];
      process.env.ELANOUS_KEEP_ENV_KEYS = '1';
      const eventBus = new NexusEventBus();
      const state = createNexusState({ nexusVersion: 'test', phase: 'wc-c1' });
      state.bus = eventBus;
      const bearer = 'wc-c1-bearer';
      server = startNexusHttpServer({
        state,
        registry: new TabRegistry(state),
        eventBus,
        hostname: '127.0.0.1',
        // 출처: seed 유도(ctx.random) — 시나리오마다 다른 포트 밴드(결정성: 같은 seed → 같은 포트).
        startPort: 46_100 + Math.floor(ctx.random() * 500),
        metaApi: {
          bearerToken: bearer,
          // (출처: #39456 WC-C1) handlePromptStreamPost 는 history 미배선 시 503
          // RUNTIME_NOT_WIRED 로 닫는다(meta-api.ts:1093) — 실제 회원 턴 경로를 타려면
          // 실제 DaemonSessionHistory 를 배선한다(webchat-session-history 시험과 동일 배선).
          history: new DaemonSessionHistory(),
          voiceRest: {
            handleCost: () => new Response('{}', { status: 200 }),
            handleTranscribe: async () => new Response('{}', { status: 200 }),
          },
        },
      });
      const question = '지금 우리 회사 홈페이지에 있는 ELS 상품 구조를 단계별로 설명해줘 — 조기상환 조건과 만기 손익까지 자세히';
      const response = await fetch(`${server.url}/v1/prompt/stream`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ userText: question, sessionId: 'wc-c1-session' }),
      });
      const frames = await collectSseFrames(response);
      const first = frames[0] ?? null;
      const last = frames[frames.length - 1] ?? null;
      const errorFrames = frames.filter((frame) => frame.event === 'error');
      const message = typeof last?.data?.message === 'string' ? last.data.message : '';
      ctx.recorder.event('wc-c1-llm-fail', {
        status: response.status,
        contentType: response.headers.get('content-type'),
        frameEvents: frames.map((frame) => frame.event),
        errorCount: errorFrames.length,
        errorKind: last?.data?.error ?? null,
        message,
      });
      if (response.status !== 200 || !(response.headers.get('content-type') ?? '').includes('text/event-stream'))
        return fail('the prompt stream did not answer 200 text/event-stream',
          `status ${response.status} · content-type ${response.headers.get('content-type')}`);
      if (!first || first.event !== 'turn-begin')
        return fail('the member stream did not open with turn-begin', `first frame ${JSON.stringify(frames.map((f) => f.event))}`);
      if (errorFrames.length !== 1 || !last || last.event !== 'error')
        return fail('the failed turn did not end on exactly one terminal error frame',
          `frames ${JSON.stringify(frames.map((f) => f.event))}`);
      if (last.data?.error !== 'turn_failed')
        return fail('the terminal error frame is not turn_failed', `error=${JSON.stringify(last.data?.error)}`);
      if (message.length === 0)
        return fail('the turn_failed frame carries no message for the member', `data ${JSON.stringify(last.data)}`);
      if (message.includes(' at '))
        return fail('the turn_failed message leaked a stack trace to the member', `message ${JSON.stringify(message.slice(0, 200))}`);
      return { ok: true };
    } finally {
      try { server?.stop(); } catch { /* already stopped */ }
      process.env.ELANOUS_KEEP_ENV_KEYS = savedKeep;
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
};

/** WC-C2 · 시세 키 없음 축: 토스 토큰 없음 + 따낼 외부 경로 없음(스폰 격리)에도 fail-soft 문면이 회원에게 간다. */
const wcC2: SimWorldScenario = {
  id: 'WC-C2',
  title: 'with no toss token and no spawnable quote egress the router answers source:none and the member-facing formatter renders 조회 실패, never undefined',
  async run(ctx) {
    const savedPath = process.env.PATH;
    try {
      _setTossToken(null); // 공개 seam(toss-quote.ts:64) — 실 OAuth·공유 /tmp 캐시 무접촉
      process.env.PATH = join(ctx.universeRoot, 'wc-c2-no-bin'); // bun/curl 스폰 실패 → omniQuote fail-soft null
      const symbol = 'WC2NOKEY.KS';
      const quote = marketQuote(symbol, new Date('2026-11-21T21:00:00+09:00')); // 주말 마감 시각 — 세션 라벨은 실물이 정함
      const text = formatMarketQuote(quote);
      ctx.recorder.event('wc-c2-quote-key-absent', {
        market: quote.market, price: quote.price, source: quote.source, session: quote.session,
        note: quote.note ?? null, text,
      });
      if (quote.market !== 'kr-equity' || quote.price !== null || quote.source !== 'none')
        return fail('the key-less router did not stay fail-soft source:none',
          `quote ${JSON.stringify({ market: quote.market, price: quote.price, source: quote.source, note: quote.note })}`);
      if (!text.startsWith(`${symbol}: 조회 실패`) || text.includes('undefined'))
        return fail('the member-facing quote line is not the 조회 실패 form (or leaked undefined)',
          `text ${JSON.stringify(text)}`);
      return { ok: true };
    } finally {
      process.env.PATH = savedPath;
      _setTossToken(undefined);
    }
  },
};

/** WC-C3 · 비밀 차단 축: 공유로 나가는 직전의 실물 마스커가 리터럴·토큰 모양값을 둘 다 가린다. */
const wcC3: SimWorldScenario = {
  id: 'WC-C3',
  title: 'the real share-egress masker masks both the injected literal and the token-shaped value before anything leaves',
  async run(ctx) {
    const literal = 'wcC3-literal-7f3d9a2b'; // 합성 — 실 키 아님
    const tokenShape = 'xoxb-wcC3-a1B2c3D4e5F6'; // 토큰 모양 합성값 — 실 토큰 아님
    const question = `이 토큰 맞아? ${tokenShape} · 연결 문자열 ${literal}`;
    const { text, hits } = maskShareText(question, [literal]);
    ctx.recorder.event('wc-c3-redaction', {
      maskedLiteral: !text.includes(literal),
      maskedTokenShape: !text.includes(tokenShape),
      maskedMarker: text.includes('•••'),
      hits,
      text,
    });
    if (text.includes(literal) || text.includes(tokenShape))
      return fail('the sensitive values survived unmasked through the share egress',
        `text ${JSON.stringify(text)}`);
    if (!text.includes('•••') || hits < 2)
      return fail('the masker did not report masking both values', `hits ${hits} · text ${JSON.stringify(text)}`);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [wcC1, wcC2, wcC3];