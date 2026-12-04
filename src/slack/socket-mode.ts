// CHANNEL-SLACK — Slack Socket Mode client (no public URL).
//
// apps.connections.open (app-level token xapp-…) → a wss URL → envelopes. Each envelope is acked
// with `{ envelope_id }` BEFORE it is handled (Slack retries un-acked envelopes after ~3 s, and a
// turn takes much longer). The connection is refreshed by Slack itself (`disconnect` with
// reason refresh_requested / warning): a new socket is opened and the old one is let go.
// A dropped socket reconnects with backoff; an auth failure (bad / revoked token) stops for good
// and reports once through onFatal — retrying a dead token only burns the rate limit.

import { debug } from '../debug/log.js';
import { SLACK_POLICY } from './slack-policy.js';
import { createSlackWebApi, SlackApiError, type SlackWebApi } from './web-api.js';

export interface SlackEnvelope {
  envelope_id: string;
  type: string;
  payload: Record<string, unknown>;
  retry_attempt?: number;
  retry_reason?: string;
}

export interface SlackSocketModeOpts {
  appToken: string;
  onEnvelope: (env: SlackEnvelope) => void | Promise<void>;
  /** Called once when the connection can never come back with this token. */
  onFatal?: (code: string) => void;
  /** Called on every `hello` (fresh or refreshed connection). */
  onConnected?: () => void;
  fetchImpl?: typeof fetch;
  apiBaseUrl?: string;
  wsImpl?: typeof WebSocket;
  /** Reconnect waits, last value repeats. */
  backoffMs?: readonly number[];
}

export class SlackSocketMode {
  private readonly api: SlackWebApi;
  private readonly wsImpl: typeof WebSocket;
  private readonly backoff: readonly number[];
  private running = false;
  private ws: WebSocket | null = null;
  private generation = 0;
  private failures = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly seen: string[] = [];
  private readonly seenSet = new Set<string>();
  connected = false;

  constructor(private readonly opts: SlackSocketModeOpts) {
    if (!opts.appToken) throw new Error('slack socket mode: app-level token required');
    this.api = createSlackWebApi({
      token: opts.appToken,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.apiBaseUrl ? { baseUrl: opts.apiBaseUrl } : {}),
    });
    this.wsImpl = opts.wsImpl ?? WebSocket;
    this.backoff = opts.backoffMs ?? SLACK_POLICY.reconnectBackoffMs;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.connect();
  }

  stop(): void {
    this.running = false;
    this.connected = false;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.generation++;
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(1000); } catch { /* already closed */ }
  }

  private fatal(code: string): void {
    debug.log('slack.socket', 'fatal', { code }, { level: 'error' });
    this.stop();
    this.opts.onFatal?.(code);
  }

  private scheduleReconnect(reason: string): void {
    if (!this.running || this.reconnectTimer) return;
    const wait = this.backoff[Math.min(this.failures, this.backoff.length - 1)] ?? SLACK_POLICY.reconnectBackoffMs.at(-1)!;
    this.failures++;
    debug.log('slack.socket', 'reconnect-scheduled', { reason, waitMs: wait, failures: this.failures });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, wait);
    (this.reconnectTimer as { unref?: () => void }).unref?.();
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    let url: string;
    try {
      const res = await this.api.call<{ url?: string }>('apps.connections.open');
      url = typeof res.url === 'string' ? res.url : '';
      if (!url) throw new SlackApiError('apps.connections.open', 'bad_response');
    } catch (err) {
      if (err instanceof SlackApiError && err.fatalAuth) { this.fatal(err.code); return; }
      this.scheduleReconnect(err instanceof SlackApiError ? err.code : 'open-failed');
      return;
    }
    if (!this.running) return;
    const gen = ++this.generation;
    const previous = this.ws;
    let ws: WebSocket;
    try { ws = new this.wsImpl(url); } catch { this.scheduleReconnect('ws-construct-failed'); return; }
    this.ws = ws;
    // A refresh opens the new socket first, then lets the old one go.
    if (previous) { try { previous.close(1000); } catch { /* noop */ } }
    ws.onmessage = (ev: MessageEvent) => { if (gen === this.generation) this.onFrame(ws, ev.data); };
    ws.onclose = () => {
      if (gen !== this.generation) return;
      this.connected = false;
      this.ws = null;
      this.scheduleReconnect('socket-closed');
    };
    ws.onerror = () => { debug.log('slack.socket', 'socket-error', { gen }, { level: 'warn' }); };
  }

  private onFrame(ws: WebSocket, data: unknown): void {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(typeof data === 'string' ? data : String(data)) as Record<string, unknown>; } catch { return; }
    if (msg.type === 'hello') {
      this.connected = true;
      this.failures = 0;
      debug.log('slack.socket', 'hello', {});
      this.opts.onConnected?.();
      return;
    }
    if (msg.type === 'disconnect') {
      const reason = typeof msg.reason === 'string' ? msg.reason : 'unknown';
      debug.log('slack.socket', 'disconnect', { reason });
      if (reason === 'link_disabled') { this.fatal('link_disabled'); return; }
      this.connected = false;
      void this.connect();
      return;
    }
    const envelopeId = typeof msg.envelope_id === 'string' ? msg.envelope_id : '';
    if (!envelopeId) return;
    try { ws.send(JSON.stringify({ envelope_id: envelopeId })); }
    catch { debug.log('slack.socket', 'ack-failed', { type: String(msg.type) }, { level: 'warn' }); }
    if (this.seenSet.has(envelopeId)) return;
    this.seen.push(envelopeId);
    this.seenSet.add(envelopeId);
    if (this.seen.length > SLACK_POLICY.dedupeIds) this.seenSet.delete(this.seen.shift()!);
    const env: SlackEnvelope = {
      envelope_id: envelopeId,
      type: typeof msg.type === 'string' ? msg.type : '',
      payload: (msg.payload && typeof msg.payload === 'object' ? msg.payload : {}) as Record<string, unknown>,
      ...(typeof msg.retry_attempt === 'number' ? { retry_attempt: msg.retry_attempt } : {}),
      ...(typeof msg.retry_reason === 'string' ? { retry_reason: msg.retry_reason } : {}),
    };
    Promise.resolve()
      .then(() => this.opts.onEnvelope(env))
      .catch((err: unknown) => {
        debug.log('slack.socket', 'handler-failed', { type: env.type, reason: err instanceof Error ? err.message.slice(0, 120) : 'unknown' }, { level: 'warn' });
      });
  }
}
