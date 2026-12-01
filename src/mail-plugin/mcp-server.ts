// ELANOUS-MAIL-PLUGIN — Shared MCP inbox server (mail_inbox · mail_ack · mail_reply · mail_post).
// Works identically across agy, Claude Code, and codex over line-delimited JSON-RPC 2.0 stdio or in-process calls.
// Every tool call binds sender/recipient strictly to the verified seat token and records consumption receipts.
import { createInterface } from 'node:readline';
import type { MsgStore, Message } from '../msg/msg-store.js';
import type { JsonRpcRequest, JsonRpcResponse } from '../mcp/protocol.js';
import { negotiateMcpProtocolVersion } from '../mcp/protocol.js';
import { verifySeatToken } from './seat-token.js';

export const INFORMATIONAL_MAIL_KINDS = new Set([
  'info',
  'report',
  'event',
  'status',
  'digest',
  'notice',
]);

export function isInformationalMail(message: Pick<Message, 'kind' | 'intent' | 'needsAck'>): boolean {
  if (message.needsAck === true) return false;
  if (message.intent === 'request' || message.intent === 'decision' || message.intent === 'alert') return false;
  const kind = (message.kind ?? '').trim().toLowerCase();
  if (kind === 'request' || kind === 'decision' || kind === 'alert' || kind === 'question' || kind === 'urgent') return false;
  if (message.intent === 'info') return true;
  return INFORMATIONAL_MAIL_KINDS.has(kind);
}

export function requiresExplicitAck(message: Pick<Message, 'kind' | 'intent' | 'needsAck'>): boolean {
  return !isInformationalMail(message);
}

export interface MailPluginToolDescriptor {
  readonly name: 'mail_inbox' | 'mail_ack' | 'mail_reply' | 'mail_post';
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export const MAIL_PLUGIN_TOOLS: readonly MailPluginToolDescriptor[] = [
  {
    name: 'mail_inbox',
    description: 'Read unread seat mail for the verified seat; auto-consumes informational messages (info/report/event) and returns pending request items.',
    inputSchema: {
      type: 'object',
      properties: {
        after: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        kind: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'mail_ack',
    description: 'Acknowledge a pending message for the verified seat and record a consumption/action receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'integer', minimum: 1 },
        state: { type: 'string', enum: ['accepted', 'done', 'rejected'] },
        reason: { type: 'string' },
      },
      required: ['messageId'],
      additionalProperties: false,
    },
  },
  {
    name: 'mail_reply',
    description: 'Reply to a received message from the verified seat and record a done receipt on the original message.',
    inputSchema: {
      type: 'object',
      properties: {
        replyTo: { type: 'integer', minimum: 1 },
        body: { type: 'string', minLength: 1 },
        kind: { type: 'string' },
        done: { type: 'boolean' },
      },
      required: ['replyTo', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'mail_post',
    description: 'Post a new message from the verified seat to another seat.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', minLength: 1 },
        body: { type: 'string', minLength: 1 },
        kind: { type: 'string' },
        intent: { type: 'string', enum: ['request', 'decision', 'info', 'alert'] },
        refs: { type: 'array', items: { type: 'string' } },
        correlationId: { type: 'string' },
        replyTo: { type: 'integer', minimum: 1 },
      },
      required: ['to', 'body'],
      additionalProperties: false,
    },
  },
];

export interface MailPluginMcpDeps {
  readonly store: MsgStore;
  readonly seatToken: string | undefined;
  readonly seatSecret: string | undefined;
  readonly expectedSeat?: string;
}

export interface MailInboxToolResult {
  readonly seat: string;
  readonly messages: readonly Message[];
  readonly consumedInfoIds: readonly number[];
  readonly pendingRequestIds: readonly number[];
}

function jsonRpcError(id: JsonRpcRequest['id'], code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function jsonRpcToolOk(id: JsonRpcRequest['id'], payload: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload,
    },
  };
}

export function createMailPluginMcpHandler(deps: MailPluginMcpDeps) {
  const verify = () => verifySeatToken({
    token: deps.seatToken,
    secret: deps.seatSecret,
    expectedSeat: deps.expectedSeat,
  });

  const handleRequest = (req: JsonRpcRequest): JsonRpcResponse => {
    if (req.method === 'initialize') {
      const requested = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : undefined;
      return {
        jsonrpc: '2.0',
        id: req.id ?? null,
        result: {
          protocolVersion: negotiateMcpProtocolVersion(requested),
          capabilities: { tools: {} },
          serverInfo: { name: 'elanous-mail', version: '1.0.0' },
        },
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: req.id ?? null,
        result: { tools: MAIL_PLUGIN_TOOLS },
      };
    }

    if (req.method !== 'tools/call') {
      return jsonRpcError(req.id, -32601, `method not found: ${req.method}`);
    }

    const identity = verify();
    if (!identity.ok) {
      return jsonRpcError(req.id, -32001, `unauthorized seat token: ${identity.reason}`);
    }
    const seat = identity.identity.seat;
    const params = (req.params ?? {}) as { name?: unknown; arguments?: Record<string, unknown> };
    const name = typeof params.name === 'string' ? params.name : '';
    const args = (params.arguments && typeof params.arguments === 'object') ? params.arguments : {};

    try {
      if (name === 'mail_inbox') {
        const after = typeof args.after === 'number' && Number.isSafeInteger(args.after) && args.after >= 0 ? args.after : 0;
        const limit = typeof args.limit === 'number' && Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 100
          ? args.limit
          : 50; // 출처: elanous-mail MCP default inbox page size
        const kindFilter = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : '';
        const raw = deps.store.list(seat, after, limit);
        const messages = kindFilter
          ? raw.filter((m) => (m.kind ?? '').toLowerCase() === kindFilter)
          : raw;
        const consumedInfoIds: number[] = [];
        const pendingRequestIds: number[] = [];
        for (const msg of messages) {
          if (isInformationalMail(msg)) {
            deps.store.recordReceipt({
              messageId: msg.id,
              recipient: seat,
              state: 'seen',
              source: 'tool-ack',
              evidence: 'mcp:mail_inbox:auto-consume',
            });
            consumedInfoIds.push(msg.id);
          } else {
            deps.store.recordReceipt({
              messageId: msg.id,
              recipient: seat,
              state: 'delivered',
              source: 'tool-ack',
              evidence: 'mcp:mail_inbox',
            });
            pendingRequestIds.push(msg.id);
          }
        }
        const out: MailInboxToolResult = { seat, messages, consumedInfoIds, pendingRequestIds };
        return jsonRpcToolOk(req.id, out);
      }

      if (name === 'mail_ack') {
        const messageId = Number(args.messageId);
        if (!Number.isSafeInteger(messageId) || messageId < 1) {
          return jsonRpcError(req.id, -32602, 'messageId must be a positive integer');
        }
        const stateRaw = typeof args.state === 'string' ? args.state : 'accepted';
        if (stateRaw !== 'accepted' && stateRaw !== 'done' && stateRaw !== 'rejected') {
          return jsonRpcError(req.id, -32602, 'state must be accepted, done, or rejected');
        }
        const reason = typeof args.reason === 'string' ? args.reason : undefined;
        const outcome = deps.store.recordReceipt({
          messageId,
          recipient: seat,
          state: stateRaw,
          source: 'tool-ack',
          ...(reason ? { reason } : {}),
          evidence: 'mcp:mail_ack',
        });
        const acked = deps.store.ackMessage(seat, messageId, stateRaw === 'done' ? 'done' : 'acked');
        return jsonRpcToolOk(req.id, { seat, messageId, state: stateRaw, acked, receiptOutcome: outcome });
      }

      if (name === 'mail_reply') {
        const replyTo = Number(args.replyTo);
        const body = typeof args.body === 'string' ? args.body.trim() : '';
        if (!Number.isSafeInteger(replyTo) || replyTo < 1 || !body) {
          return jsonRpcError(req.id, -32602, 'replyTo (positive integer) and non-empty body are required');
        }
        const original = deps.store.getMessage(replyTo);
        if (!original) {
          return jsonRpcError(req.id, -32602, `message #${replyTo} not found`);
        }
        if (original.to !== seat && original.to !== 'ALL') {
          return jsonRpcError(req.id, -32001, `message #${replyTo} is not addressed to ${seat}`);
        }
        const kind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim() : 'report';
        const done = args.done !== false;
        const posted = deps.store.post({
          from: seat,
          to: original.from,
          body,
          kind,
          replyTo,
          ...(original.correlationId ? { correlationId: original.correlationId } : {}),
          ...(done ? { result: { state: 'done', summary: body.slice(0, 160) } } : {}),
        }, { dedupe: true });
        deps.store.recordReceipt({
          messageId: replyTo,
          recipient: seat,
          state: done ? 'done' : 'accepted',
          source: 'tool-ack',
          evidence: `mcp:mail_reply:${posted.id}`,
        });
        deps.store.ackMessage(seat, replyTo, done ? 'done' : 'acked');
        return jsonRpcToolOk(req.id, { seat, replyTo, postedId: posted.id, to: posted.to, done });
      }

      if (name === 'mail_post') {
        const to = typeof args.to === 'string' ? args.to.trim() : '';
        const body = typeof args.body === 'string' ? args.body.trim() : '';
        if (!to || !body) {
          return jsonRpcError(req.id, -32602, 'to and non-empty body are required');
        }
        const kind = typeof args.kind === 'string' && args.kind.trim() ? args.kind.trim() : 'info';
        const intent = args.intent === 'request' || args.intent === 'decision' || args.intent === 'info' || args.intent === 'alert'
          ? args.intent
          : undefined;
        const refs = Array.isArray(args.refs) ? args.refs.filter((r): r is string => typeof r === 'string') : undefined;
        const correlationId = typeof args.correlationId === 'string' && args.correlationId.trim() ? args.correlationId.trim() : undefined;
        const replyTo = typeof args.replyTo === 'number' && Number.isSafeInteger(args.replyTo) && args.replyTo > 0 ? args.replyTo : undefined;
        const posted = deps.store.post({
          from: seat,
          to,
          body,
          kind,
          ...(intent ? { intent } : {}),
          ...(refs && refs.length > 0 ? { refs } : {}),
          ...(correlationId ? { correlationId } : {}),
          ...(replyTo ? { replyTo } : {}),
        }, { dedupe: true });
        return jsonRpcToolOk(req.id, { seat, postedId: posted.id, to: posted.to, kind: posted.kind ?? kind });
      }

      return jsonRpcError(req.id, -32602, `unknown tool: ${name}`);
    } catch (error) {
      return jsonRpcError(req.id, -32603, error instanceof Error ? error.message : String(error));
    }
  };

  return { handleRequest };
}

export function startMailPluginMcpStdio(
  deps: MailPluginMcpDeps,
  io: { readonly input?: NodeJS.ReadableStream; readonly output?: NodeJS.WritableStream } = {},
): () => void {
  const { handleRequest } = createMailPluginMcpHandler(deps);
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      if (req.method?.startsWith('notifications/')) return;
      const resp = handleRequest(req);
      output.write(`${JSON.stringify(resp)}\n`);
    } catch {
      output.write(`${JSON.stringify(jsonRpcError(null, -32700, 'parse error'))}\n`);
    }
  });
  return () => rl.close();
}
