// CHANNEL-SLACK — Slack Web API client (dependency-free · fetch).
//
// The Slack sibling of the REST half of src/discord.ts. One `call(method, body)` that:
//   · sends the token only in the Authorization header (never in a URL or an error message),
//   · waits out HTTP 429 using Retry-After and tries again (bounded),
//   · turns `{ ok: false, error }` into a SlackApiError carrying only Slack's error code.
// The base URL is injectable so the CHANNEL-SLACK-TURN scene points it at a fake Slack.

import { debug } from '../debug/log.js';
import { SLACK_POLICY } from './slack-policy.js';

export const SLACK_API_BASE = 'https://slack.com/api';

/** Slack error codes after which retrying with the same token can never succeed. */
export const SLACK_FATAL_AUTH_ERRORS: ReadonlySet<string> = new Set([
  'invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'no_permission', 'team_access_not_granted',
]);

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string, readonly status?: number) {
    super(`slack ${method} failed: ${code}`);
    this.name = 'SlackApiError';
  }
  get fatalAuth(): boolean { return SLACK_FATAL_AUTH_ERRORS.has(this.code); }
}

export interface SlackWebApiOpts {
  token: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** How many times a 429 is waited out before giving up. */
  maxRateLimitRetries?: number;
  /** Injected for tests so a Retry-After does not really sleep. */
  sleep?: (ms: number) => Promise<void>;
}

export type SlackResponse = { ok: true } & Record<string, unknown>;

export interface SlackWebApi {
  call<T extends Record<string, unknown> = Record<string, unknown>>(method: string, body?: Record<string, unknown>): Promise<SlackResponse & T>;
  /** Upload a text body as a file into a conversation (files.getUploadURLExternal → PUT bytes → completeUploadExternal). */
  uploadText(args: { channel: string; threadTs?: string; filename: string; content: string; title?: string; comment?: string }): Promise<void>;
}

export function createSlackWebApi(opts: SlackWebApiOpts): SlackWebApi {
  if (!opts.token) throw new Error('slack web api: token required');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl ?? SLACK_API_BASE).replace(/\/$/, '');
  const maxRetries = opts.maxRateLimitRetries ?? SLACK_POLICY.rateLimit.retries;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const auth = { Authorization: `Bearer ${opts.token}` };

  async function send(method: string, init: RequestInit): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/${method}`, init);
      } catch {
        // The fetch error text can carry request details — report only the method.
        throw new SlackApiError(method, 'network_error');
      }
      if (res.status === 429) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || SLACK_POLICY.rateLimit.defaultWaitS, SLACK_POLICY.rateLimit.maxWaitS);
        debug.log('slack.api', 'rate-limited', { method, waitS: wait, attempt });
        if (attempt >= maxRetries) throw new SlackApiError(method, 'ratelimited', 429);
        await sleep(wait * 1000);
        continue;
      }
      let body: unknown;
      try { body = await res.json(); } catch { throw new SlackApiError(method, `http_${res.status}`, res.status); }
      const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      if (data.ok !== true) {
        const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
        debug.log('slack.api', 'error', { method, code }, { level: 'warn' });
        throw new SlackApiError(method, code, res.status);
      }
      return data;
    }
  }

  return {
    async call<T extends Record<string, unknown>>(method: string, body: Record<string, unknown> = {}) {
      return await send(method, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      }) as SlackResponse & T;
    },
    async uploadText({ channel, threadTs, filename, content, title, comment }) {
      const bytes = new TextEncoder().encode(content);
      // getUploadURLExternal takes form arguments, not JSON.
      const form = new URLSearchParams({ filename, length: String(bytes.byteLength) });
      const ticket = await send('files.getUploadURLExternal', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      });
      const uploadUrl = typeof ticket.upload_url === 'string' ? ticket.upload_url : '';
      const fileId = typeof ticket.file_id === 'string' ? ticket.file_id : '';
      if (!uploadUrl || !fileId) throw new SlackApiError('files.getUploadURLExternal', 'bad_response');
      let put: Response;
      try {
        put = await fetchImpl(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
      } catch {
        throw new SlackApiError('files.upload', 'network_error');
      }
      if (!put.ok) throw new SlackApiError('files.upload', `http_${put.status}`, put.status);
      await send('files.completeUploadExternal', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          files: [{ id: fileId, title: title ?? filename }],
          channel_id: channel,
          ...(threadTs ? { thread_ts: threadTs } : {}),
          ...(comment ? { initial_comment: comment } : {}),
        }),
      });
    },
  };
}
