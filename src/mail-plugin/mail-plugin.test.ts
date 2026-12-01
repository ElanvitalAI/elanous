import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { MsgStore } from '../msg/msg-store.js';
import {
  MAIL_SEAT_SECRET_ENV,
  MAIL_SEAT_TOKEN_ENV,
  createMailPluginMcpHandler,
  mintSeatToken,
  resolveVerifiedSeatFromEnv,
  runAgyPreInvocationHook,
  runPromptContextHook,
  runStopGuardHook,
  startMailPluginMcpStdio,
  verifySeatToken,
} from './index.js';

const dirs: string[] = [];
const stores: MsgStore[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-mail-plugin-'));
  dirs.push(dir);
  const store = new MsgStore(join(dir, 'msg.sqlite'));
  stores.push(store);
  const secret = 'test-seat-token-secret-2026';
  return { dir, store, secret };
}

describe('ELANOUS-MAIL-PLUGIN', () => {
  test('HMAC seat token verifies legitimate seat and fails closed on forgery, tampering, or wrong secret', () => {
    const secret = 'secret-key-a';
    const token = mintSeatToken({ seat: 'hand-agy-1', secret, issuedAt: 1_700_000_000_000 });
    expect(verifySeatToken({ token, secret })).toEqual({
      ok: true,
      identity: { seat: 'HAND-AGY-1', issuedAt: 1_700_000_000_000 },
    });
    expect(resolveVerifiedSeatFromEnv({
      [MAIL_SEAT_TOKEN_ENV]: token,
      [MAIL_SEAT_SECRET_ENV]: secret,
    })).toEqual({
      ok: true,
      identity: { seat: 'HAND-AGY-1', issuedAt: 1_700_000_000_000 },
    });
    expect(verifySeatToken({ token, secret: 'wrong-secret' })).toEqual({ ok: false, reason: 'bad-signature' });
    expect(verifySeatToken({ token: token.replace('HAND-AGY-1', 'OP'), secret })).toEqual({ ok: false, reason: 'bad-signature' });
    expect(verifySeatToken({ token, secret, expectedSeat: 'OP' })).toEqual({ ok: false, reason: 'seat-mismatch' });
    expect(verifySeatToken({ token: undefined, secret })).toEqual({ ok: false, reason: 'missing-token' });
    expect(verifySeatToken({ token: 'bad-format', secret })).toEqual({ ok: false, reason: 'malformed' });
  });

  test('MCP tools (mail_inbox, mail_ack, mail_reply, mail_post) bind verified seat, auto-consume info mail, and record receipts', () => {
    const { store, secret } = fixture();
    const token = mintSeatToken({ seat: 'HAND-PILOT-1', secret, issuedAt: 1_000 });
    const handler = createMailPluginMcpHandler({ store, seatToken: token, seatSecret: secret });

    // Handshake + tool listing
    const init = handler.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(init.error).toBeUndefined();
    const listed = handler.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = ((listed.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
    expect(toolNames).toEqual(['mail_inbox', 'mail_ack', 'mail_reply', 'mail_post']);

    // Post 2 informational + 1 request mail to HAND-PILOT-1
    const info1 = store.post({ from: 'DSP', to: 'HAND-PILOT-1', kind: 'info', body: 'status broadcast 1' });
    const rep1 = store.post({ from: 'DSP', to: 'HAND-PILOT-1', kind: 'report', body: 'pregate green summary' });
    const req1 = store.post({ from: 'TC', to: 'HAND-PILOT-1', kind: 'request', intent: 'request', body: 'please review cell X' });

    // mail_inbox auto-consumes info/report and keeps request pending
    const inboxResp = handler.handleRequest({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'mail_inbox', arguments: {} } });
    const inboxData = (inboxResp.result as { structuredContent: { consumedInfoIds: number[]; pendingRequestIds: number[] } }).structuredContent;
    expect(inboxData.consumedInfoIds).toEqual([info1.id, rep1.id]);
    expect(inboxData.pendingRequestIds).toEqual([req1.id]);

    // Unread list now contains ONLY the pending request (0 unconfirmed informational mail)
    const remainingUnread = store.list('HAND-PILOT-1', 0, 50);
    expect(remainingUnread.map((m) => m.id)).toEqual([req1.id]);

    // mail_ack records accepted receipt and clears unread
    const ackResp = handler.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'mail_ack', arguments: { messageId: req1.id, state: 'accepted' } },
    });
    expect(ackResp.error).toBeUndefined();
    expect(store.list('HAND-PILOT-1', 0, 50)).toEqual([]);

    // mail_reply posts reply strictly from HAND-PILOT-1 and marks original done
    const req2 = store.post({ from: 'TC', to: 'HAND-PILOT-1', kind: 'request', intent: 'request', body: 'send status update' });
    const replyResp = handler.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'mail_reply', arguments: { replyTo: req2.id, body: 'completed cleanly' } },
    });
    const replyData = (replyResp.result as { structuredContent: { postedId: number; to: string; seat: string } }).structuredContent;
    expect(replyData.seat).toBe('HAND-PILOT-1');
    expect(replyData.to).toBe('TC');
    expect(store.getMessage(replyData.postedId)?.from).toBe('HAND-PILOT-1');
    expect(store.list('HAND-PILOT-1', 0, 50)).toEqual([]);

    // mail_post sends strictly as verified seat
    const postResp = handler.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'mail_post', arguments: { to: 'DSP', kind: 'report', body: 'all tasks done' } },
    });
    const postData = (postResp.result as { structuredContent: { postedId: number; seat: string } }).structuredContent;
    expect(postData.seat).toBe('HAND-PILOT-1');
    expect(store.getMessage(postData.postedId)?.from).toBe('HAND-PILOT-1');

    // Forged token fails closed on every tool call
    const badHandler = createMailPluginMcpHandler({ store, seatToken: 'v1.OP.1000.forged', seatSecret: secret });
    const denied = badHandler.handleRequest({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'mail_inbox', arguments: {} } });
    expect(denied.error?.code).toBe(-32001);
  });

  test('MCP stdio transport handles line-delimited JSON-RPC calls cleanly', async () => {
    const { store, secret } = fixture();
    const token = mintSeatToken({ seat: 'HAND-STDIO', secret, issuedAt: 1_000 });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.on('data', (chunk) => lines.push(String(chunk)));
    const close = startMailPluginMcpStdio({ store, seatToken: token, seatSecret: secret }, { input, output });
    try {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
      await new Promise((r) => setTimeout(r, 10));
      expect(lines.length).toBe(1);
      const parsed = JSON.parse(lines[0]!) as { result?: { tools?: unknown[] } };
      expect(parsed.result?.tools?.length).toBe(4);
    } finally {
      close();
    }
  });

  test('hooks inject delta-only context for agy and Claude Code/codex, auto-consume info, and enforce Stop repeat guard', () => {
    const { dir, store, secret } = fixture();
    const seatA = 'HAND-AGY-PILOT';
    const seatB = 'HAND-CC-PILOT';
    const tokenA = mintSeatToken({ seat: seatA, secret, issuedAt: 1_000 });
    const tokenB = mintSeatToken({ seat: seatB, secret, issuedAt: 1_000 });

    const infoA = store.post({ from: 'DSP', to: seatA, kind: 'event', body: 'train departed' });
    const reqA = store.post({ from: 'TC', to: seatA, kind: 'request', intent: 'request', body: 'claim next cell' });

    // agy PreInvocation injects both, auto-consumes infoA, keeps reqA pending
    const hookA1 = runAgyPreInvocationHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret });
    expect(hookA1.authorized).toBe(true);
    expect(hookA1.injectedIds).toEqual([infoA.id, reqA.id]);
    expect(hookA1.consumedInfoIds).toEqual([infoA.id]);
    expect(hookA1.pendingRequestIds).toEqual([reqA.id]);
    expect(hookA1.output.injectSteps?.[0]?.systemMessage).toContain('REQUEST(ack-required)');
    expect(store.list(seatA, 0, 50).map((m) => m.id)).toEqual([reqA.id]);

    // Second PreInvocation with no new mail -> empty delta (no redundant injection)
    const hookA2 = runAgyPreInvocationHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret });
    expect(hookA2.injectedIds).toEqual([]);
    expect(hookA2.output).toEqual({});

    // Claude Code / codex SessionStart + UserPromptSubmit delta injection
    const reqB = store.post({ from: 'TC', to: seatB, kind: 'request', intent: 'request', body: 'fix conflict' });
    const cc1 = runPromptContextHook({ store, stateDir: dir, seatToken: tokenB, seatSecret: secret }, 'SessionStart');
    expect(cc1.output.hookSpecificOutput?.hookEventName).toBe('SessionStart');
    expect(cc1.output.hookSpecificOutput?.additionalContext).toContain(`#${reqB.id}`);
    const cc2 = runPromptContextHook({ store, stateDir: dir, seatToken: tokenB, seatSecret: secret }, 'UserPromptSubmit');
    expect(cc2.output).toEqual({});

    // Stop guard blocks while reqA is unacked, then releases once repeat guard cap is reached
    const stop1 = runStopGuardHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret, maxStopRetries: 2 }); // 출처: test repeat guard cap
    expect(stop1.decision).toBe('block');
    expect(stop1.continue).toBe(true);
    const stop2 = runStopGuardHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret, maxStopRetries: 2 }); // 출처: test repeat guard cap
    expect(stop2.decision).toBe('block');
    const stop3 = runStopGuardHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret, maxStopRetries: 2 }); // 출처: test repeat guard cap
    expect(stop3.decision).toBe('allow');
    expect(stop3.guardExhausted).toBe(true);

    // Once acked via MCP, Stop immediately allows
    const handlerA = createMailPluginMcpHandler({ store, seatToken: tokenA, seatSecret: secret });
    handlerA.handleRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'mail_ack', arguments: { messageId: reqA.id } } });
    const stopClear = runStopGuardHook({ store, stateDir: dir, seatToken: tokenA, seatSecret: secret });
    expect(stopClear.decision).toBe('allow');
    expect(stopClear.pendingRequestIds).toEqual([]);
  });

  test('plugin manifest and hooks.json declare all four MCP tools and shared CLI hooks', () => {
    const repoRoot = resolve(import.meta.dir, '../..');
    const manifest = JSON.parse(readFileSync(join(repoRoot, 'plugins/elanous-mail/plugin.json'), 'utf8')) as {
      id: string;
      contributes: { aiTools: Array<{ name: string }> };
      hooks: Record<string, unknown>;
    };
    expect(manifest.id).toBe('elanous-mail');
    expect(manifest.contributes.aiTools.map((t) => t.name)).toEqual(['mail_inbox', 'mail_ack', 'mail_reply', 'mail_post']);
    expect(Object.keys(manifest.hooks)).toEqual(['PreInvocation', 'SessionStart', 'UserPromptSubmit', 'Stop']);

    const hooksJson = JSON.parse(readFileSync(join(repoRoot, 'plugins/elanous-mail/hooks/hooks.json'), 'utf8')) as {
      plugin: string;
      hooks: Record<string, unknown[]>;
    };
    expect(hooksJson.plugin).toBe('elanous-mail');
    expect(Object.keys(hooksJson.hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop']);
  });
});
