// LOOP-VOICE-CLAUDE-PROVIDER (0.4.3 P1 · #41273 follow-up):
// Enables the shared loop-agent voice executor (`src/loop-agent/role-llm.ts`) to invoke Claude ACP
// (`claude-agent-acp`, e.g. model `opus`) as a text-only, read-only subscription ACP turn via the
// shared `runAcpHandTurn` runner. Never touches Anthropic API billing (AcpAgent scrubs billing env),
// runs in a fresh isolated temp cwd, denies all write/command permission requests, and fails closed
// when the binary is absent or the session does not offer the requested model.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { AcpHandTurnOpts, AcpHandTurnResult } from '../acp/acp-hand-runner.js';
import type { AcpBackendSpec } from '../acp/backend-registry.js';
import { debug } from '../debug/log.js';
import { authoringPermission } from '../kit/authoring-llm/index.js';

export const CLAUDE_ACP_VOICE_PROVIDER_KIND = 'claude-acp-voice' as const;

export interface ClaudeAcpVoiceProvider {
  readonly kind: typeof CLAUDE_ACP_VOICE_PROVIDER_KIND;
  readonly name: 'claude-acp';
  readonly model: string;
  available(): boolean;
}

export interface ClaudeAcpVoiceDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly binaryExists?: (command: string, env: NodeJS.ProcessEnv) => boolean;
  readonly spec?: () => Promise<AcpBackendSpec>;
  readonly runTurn?: (opts: AcpHandTurnOpts) => Promise<AcpHandTurnResult>;
  readonly tempDir?: () => string;
}

export interface ClaudeAcpVoiceTurnOpts {
  readonly model: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly site?: string;
  readonly noTools?: boolean;
  readonly onAnswer?: (provider: string, model: string, sessionId: string) => void;
}

const VOICE_TEXT_ONLY_PREAMBLE = [
  'You are answering a single loop-agent voice turn. Reply with the requested text in this message only.',
  'Do not create, edit, or delete files and do not run shell commands — any non-read tool request is refused.',
  '',
].join('\n');

/** True when a route/config provider name targets the Claude subscription ACP voice lane (`claude` or `claude-acp`). */
export function isClaudeAcpVoiceProviderName(name: string): boolean {
  const norm = name.trim().toLowerCase();
  return norm === 'claude' || norm === 'claude-acp';
}

/** Type guard for the sentinel provider object handed from `liveRoleLlmDeps().provider` to `.stream`. */
export function isClaudeAcpVoiceProvider(provider: unknown): provider is ClaudeAcpVoiceProvider {
  if (!provider || typeof provider !== 'object') return false;
  return (provider as { kind?: unknown }).kind === CLAUDE_ACP_VOICE_PROVIDER_KIND;
}

/** Extra install paths checked alongside PATH so non-interactive cron/launchd shells still locate `claude-agent-acp`. */
export function claudeAcpExtraBinCandidates(command: string, home = homedir(), cwd = process.cwd()): string[] {
  return [
    join(home, '.local', 'bin', command),
    `/opt/homebrew/bin/${command}`,
    `/usr/local/bin/${command}`,
    join(cwd, 'node_modules', '.bin', command),
  ];
}

/** Probe whether `command` is present on PATH or in standard local bin locations (sync, fail-closed). */
export function hasClaudeAcpBinary(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const pathDirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    if (existsSync(join(dir, command))) return true;
  }
  for (const candidate of claudeAcpExtraBinCandidates(command)) {
    if (existsSync(candidate)) return true;
  }
  return false;
}

/** Resolve the `claude` ACP backend spec augmented with local bin candidates. */
export async function resolveClaudeAcpVoiceSpec(): Promise<AcpBackendSpec> {
  const { getAcpBackend } = await import('../acp/backend-registry.js');
  const base = getAcpBackend('claude');
  if ((base.transport ?? 'acp') !== 'acp') {
    throw new Error(`loop-voice: backend ${base.id} is not an ACP-transport backend`);
  }
  const extra = new Set([...(base.extraBinCandidates ?? []), ...claudeAcpExtraBinCandidates(base.command)]);
  return { ...base, extraBinCandidates: [...extra] };
}

/** Build a Claude ACP voice provider handle if the ACP adapter binary is available, else null (fail-closed). */
export function createClaudeAcpVoiceProvider(model: string, deps: ClaudeAcpVoiceDeps = {}): ClaudeAcpVoiceProvider | null {
  const trimmedModel = model.trim();
  if (!trimmedModel) return null;
  const env = deps.env ?? process.env;
  const check = deps.binaryExists ?? hasClaudeAcpBinary;
  try {
    const { ACP_BACKENDS } = require('../acp/backend-registry.js') as typeof import('../acp/backend-registry.js');
    const command = ACP_BACKENDS.claude?.command ?? 'claude-agent-acp';
    if (!check(command, env)) return null;
  } catch {
    return null;
  }
  return {
    kind: CLAUDE_ACP_VOICE_PROVIDER_KIND,
    name: 'claude-acp',
    model: trimmedModel,
    available: () => true,
  };
}

/** Fold role-llm system + user messages into a single text-only ACP prompt. */
export function formatVoiceAcpPrompt(messages: ReadonlyArray<{ readonly role: string; readonly content: string }>): string {
  const body = messages.map((m) => (m.role === 'user' ? m.content : `[${m.role}]\n${m.content}`)).join('\n\n');
  return `${VOICE_TEXT_ONLY_PREAMBLE}${body}`;
}

/** Execute one text-only, read-only Claude ACP turn for a loop agent voice candidate. */
export async function runClaudeAcpVoiceTurn(
  messages: ReadonlyArray<{ readonly role: string; readonly content: string }>,
  opts: ClaudeAcpVoiceTurnOpts,
  deps: ClaudeAcpVoiceDeps = {},
): Promise<string> {
  if (opts.signal?.aborted) {
    throw new Error(`loop-voice claude-acp/${opts.model}: aborted before start`);
  }
  const cwd = (deps.tempDir ?? (() => mkdtempSync(join(tmpdir(), 'eln-loop-voice-acp-'))))();
  const startedAt = Date.now();
  const site = opts.site ?? 'loop-agent:voice';
  debug.log('loop-voice.claude-acp', 'start', { model: opts.model, site, messages: messages.length });
  try {
    const spec = await (deps.spec ?? resolveClaudeAcpVoiceSpec)();
    const runTurn = deps.runTurn ?? (await import('../acp/acp-hand-runner.js')).runAcpHandTurn;
    let denied = 0;
    const result = await runTurn({
      spec,
      cwd,
      prompt: (opts.noTools ? 'Do not use any tools, read files, search, or browse. Answer only from the text below.\n\n' : '') + formatVoiceAcpPrompt(messages),
      model: opts.model,
      ...(typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? { timeoutMs: opts.timeoutMs }
        : {}),
      permission: (req) => {
        const decision = opts.noTools ? { decision: 'deny' as const, reason: 'this turn has no tools' } : authoringPermission(req);
        if (decision.decision === 'deny') denied += 1;
        return decision;
      },
      emit: (kind, payload) => {
        if (kind === 'turn.terminal' || kind === 'usage.updated') {
          debug.log('loop-voice.claude-acp', 'event', { model: opts.model, site, kind, payload });
        }
      },
    });
    if (result.pickedModel === null) {
      throw new Error(`loop-voice claude-acp: session offers no model ${opts.model}`);
    }
    if (!result.ok) {
      const detail = result.failure
        ? `${result.failure.class}: ${result.failure.message}`
        : `stopReason=${result.stopReason ?? 'unknown'}`;
      throw new Error(`loop-voice claude-acp/${opts.model}: ${detail}`);
    }
    if (!result.text.trim()) {
      throw new Error(`loop-voice claude-acp/${opts.model}: empty response`);
    }
    if (result.pickedModel && result.sessionId) opts.onAnswer?.('claude', result.pickedModel, result.sessionId);
    debug.log('loop-voice.claude-acp', 'done', {
      model: opts.model,
      pickedModel: result.pickedModel ?? null,
      site,
      chars: result.text.length,
      denied,
      durationMs: Date.now() - startedAt,
    });
    return result.text;
  } catch (error) {
    debug.log('loop-voice.claude-acp', 'failed', {
      model: opts.model,
      site,
      message: String((error as Error)?.message ?? error).slice(0, 400),
      durationMs: Date.now() - startedAt,
    }, { level: 'warn' });
    throw error;
  } finally {
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* isolated temp cwd */ }
  }
}
