// Claude Code official-binary stream-json turn runner (HAND-CONTRACT §2 ① · HAND-ADAPTER-CLAUDE).
// Runs unmodified `claude -p --verbose --output-format stream-json` using the user's own login home
// (`CLAUDE_CONFIG_DIR`) with paid-API env keys scrubbed. No login relay, no token transfer.
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { FuelSample } from '../kit/claude-hands/index.js';
import { decideHandPermission, type HandEventSink } from './acp-hand-event-adapter.js';
import { ClaudeHandEventAdapter, type ClaudeRecordedEvent } from './claude-hand-event-adapter.js';

const SCRUBBED_API_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
] as const;

export interface ClaudeHandLaunchOptions {
  readonly prompt: string;
  readonly cwd: string;
  /** Account login home bound to CLAUDE_CONFIG_DIR (own login only; never relays tokens). */
  readonly configDir?: string;
  readonly account?: string;
  readonly model?: string;
  readonly resumeSessionId?: string;
  readonly maxTurns?: number;
  /** Use bidirectional stream-json stdin + stdio permission prompt control protocol. */
  readonly interactiveControl?: boolean;
  readonly binary?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly onEvent?: HandEventSink;
  readonly spawnImpl?: typeof spawn;
  readonly nowMs?: () => number;
}

export interface ClaudeHandTurnReceipt {
  readonly ok: boolean;
  readonly sessionId?: string;
  readonly agentText: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly events: readonly ClaudeRecordedEvent[];
  readonly terminal?: ClaudeRecordedEvent;
  readonly fuelSample?: FuelSample;
  readonly rawFrameCount: number;
}

/** Build child environment for an own-login Claude Code hand: binds CLAUDE_CONFIG_DIR and scrubs paid API env keys. */
export function buildClaudeHandEnv(baseEnv: NodeJS.ProcessEnv = process.env, configDir?: string): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of SCRUBBED_API_ENV_KEYS) delete next[key];
  if (configDir && configDir.trim()) {
    next.CLAUDE_CONFIG_DIR = configDir.trim();
  }
  return next;
}

/** Build official unmodified `claude` CLI arguments for stream-json execution. */
export function buildClaudeHandArgs(opts: Pick<ClaudeHandLaunchOptions, 'prompt' | 'model' | 'resumeSessionId' | 'maxTurns' | 'interactiveControl'>): string[] {
  const args = ['-p', '--verbose', '--output-format', 'stream-json', '--include-partial-messages'];
  if (opts.interactiveControl) {
    args.push('--input-format', 'stream-json', '--permission-prompt-tool', 'stdio');
  }
  if (opts.resumeSessionId) args.push('--resume', opts.resumeSessionId);
  if (opts.model) args.push('--model', opts.model);
  if (typeof opts.maxTurns === 'number' && Number.isSafeInteger(opts.maxTurns) && opts.maxTurns > 0) {
    args.push('--max-turns', String(opts.maxTurns));
  }
  if (!opts.interactiveControl) {
    args.push(opts.prompt);
  }
  return args;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Execute one Claude Code stream-json turn and return the §1d event sequence & terminal receipt. */
export async function runClaudeHandTurn(opts: ClaudeHandLaunchOptions): Promise<ClaudeHandTurnReceipt> {
  const binary = opts.binary ?? 'claude';
  const args = buildClaudeHandArgs(opts);
  const env = buildClaudeHandEnv(opts.env ?? process.env, opts.configDir);
  const events: ClaudeRecordedEvent[] = [];
  const adapter = new ClaudeHandEventAdapter(
    (kind, payload) => {
      events.push({ kind, payload });
      opts.onEvent?.(kind, payload);
    },
    { ...(opts.account ? { account: opts.account } : {}), ...(opts.nowMs ? { nowMs: opts.nowMs } : {}) },
  );

  const child: ChildProcess = (opts.spawnImpl ?? spawn)(binary, args, {
    cwd: opts.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let rawFrameCount = 0;
  const writeControl = (msg: unknown) => {
    if (child.stdin && child.stdin.writable) {
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    }
  };

  if (child.stdin) child.stdin.on('error', () => {});
  if (child.stderr) child.stderr.resume();

  if (opts.interactiveControl) {
    writeControl({
      type: 'user',
      session_id: opts.resumeSessionId ?? '',
      message: { role: 'user', content: opts.prompt },
      parent_tool_use_id: null,
    });
  } else {
    child.stdin?.end();
  }

  return await new Promise<ClaudeHandTurnReceipt>((resolvePromise) => {
    let settled = false;
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null, errDetail?: string) => {
      if (settled) return;
      settled = true;
      adapter.disconnected(errDetail ?? `process exited (code=${exitCode ?? 'null'}, signal=${signal ?? 'null'})`);
      const terminal = [...events].reverse().find((e) => e.kind === 'turn.terminal');
      const ok = terminal !== undefined && isRecord(terminal.payload) && terminal.payload.status === 'completed';
      resolvePromise({
        ok,
        ...(adapter.currentSessionId ? { sessionId: adapter.currentSessionId } : {}),
        agentText: adapter.agentText,
        exitCode,
        signal,
        events,
        ...(terminal ? { terminal } : {}),
        ...(adapter.fuelSample ? { fuelSample: adapter.fuelSample } : {}),
        rawFrameCount,
      });
    };

    if (child.stdout) {
      const rl = createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          return;
        }
        rawFrameCount += 1;
        adapter.frame(parsed);
        if (
          opts.interactiveControl
          && isRecord(parsed)
          && parsed.type === 'control_request'
          && isRecord(parsed.request)
          && parsed.request.subtype === 'can_use_tool'
          && typeof parsed.request_id === 'string'
        ) {
          const toolName = typeof parsed.request.tool_name === 'string' ? parsed.request.tool_name : 'tool';
          const decision = decideHandPermission({
            title: toolName,
            kind: /^(Bash|bash|Shell|shell)$/.test(toolName) ? 'execute' : 'other',
            rawInput: parsed.request.input,
          });
          writeControl({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: parsed.request_id,
              response: decision.decision === 'allow'
                ? { behavior: 'allow', updatedInput: parsed.request.input }
                : { behavior: 'deny', message: decision.reason },
            },
          });
          adapter.requestResolved(parsed.request_id, decision.decision, { reason: decision.reason });
        }
        if (isRecord(parsed) && parsed.type === 'result') {
          child.stdin?.end();
        }
      });
    }

    child.on('error', (error) => finish(null, null, `spawn error: ${error.message}`));
    child.on('close', (code, signal) => finish(code, signal));
  });
}
