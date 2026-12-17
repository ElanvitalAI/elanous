// LOOP-AGENT v2 generic shell — proactive voice: one line when the KPI breaches / recovers, into the agent's own channel
// (`loop:<id>`) and the supervisors' room (`ws:supervisors`) — not mail to OP. Every line is also kept in the agent's
// outbox (<home>/speak.jsonl) so a line the els server did not take (server down · no voice registered) is not lost.
// A line the server refused (or could not be reached for) is recorded there too — `{"refused":<code>}` — never swallowed
// (ELS-ROOM-CHANNEL-NO-LIFETIME-CAP: 15 h of ws:supervisors «cap» refusals were invisible because of a bare .catch).
// The els door is `channel` action `loop-say` (host door / OP only · the loop must have a registered voice).
// AUD-VOICE-SELF-REGISTER (TRIGGER-STEWARD-MULTILANE 3차 · AUD 사건 12-17): a voice was registered only by the one-off
// `eln loop agent room` — every agent added after it (trigger-steward · memory-steward · review-loop · brd …) spoke into
// «no registered voice» on every line (speak.jsonl refusals). A refusal of that one kind now writes the agent's own voice
// declaration (the same one `room` writes) and says the line once more — no second retry, no other refusal touched.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome } from './memory.js';

export const SUPERVISORS_CHANNEL = 'ws:supervisors';
const pending = new Set<Promise<unknown>>();

export function outboxSpeaker(stateRoot: string, id: string, now: () => Date = () => new Date()): (line: string) => void {
  return (line: string) => {
    try {
      const dir = agentHome(stateRoot, id);
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'speak.jsonl'), `${JSON.stringify({ at: now().toISOString(), channel: `loop:${id}`, text: line.slice(0, 500) })}\n`);
    } catch { /* fail-soft: speaking never breaks a tick */ }
  };
}

export type ElsAsk = (request: Record<string, unknown>) => Promise<{ exitCode: number; message?: string }>;

/** The refusal code of a failed els answer: the channel's `{"refused":<code>}` verdict, else `error`. */
export function refusalCode(message: string | undefined): string {
  try { const v = JSON.parse(message ?? '') as { refused?: unknown }; if (typeof v.refused === 'string' && v.refused) return v.refused; } catch { /* not a verdict */ }
  return 'error';
}

/** One outbox line for a line the els server did not take (fail-soft like the outbox itself). */
export function recordRefusal(stateRoot: string, id: string, channel: string, refused: string, message: string, now: () => Date = () => new Date()): void {
  try {
    const dir = agentHome(stateRoot, id);
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'speak.jsonl'), `${JSON.stringify({ at: now().toISOString(), channel, refused, message })}\n`);
  } catch { /* fail-soft: speaking never breaks a tick */ }
}

/** The els refusal «this loop has no voice declaration» (src/els/channel-log.ts loop-say) — the one refusal a speaker heals itself. */
export const isNoVoiceRefusal = (message: string | undefined): boolean => /has no registered voice/u.test(message ?? '');

/** Outbox ⊕ els channel (both channels); `ask` is the els socket request (injected in tests). `registerVoice` writes this
 *  agent's voice declaration — called at most once per speaker, only on a «no registered voice» refusal, then the line is said once more. */
export function elsSpeaker(stateRoot: string, id: string, ask: ElsAsk, channels: readonly string[] = [`loop:${id}`, SUPERVISORS_CHANNEL], registerVoice?: () => void): (line: string) => void {
  const keep = outboxSpeaker(stateRoot, id);
  let registered: boolean | null = null; // null = not tried · true = written · false = the write failed (recorded once)
  const register = (): boolean => {
    if (registered !== null || !registerVoice) return registered === true;
    try { registerVoice(); registered = true; } catch (error) {
      registered = false;
      recordRefusal(stateRoot, id, `loop:${id}`, 'voice-register-failed', error instanceof Error ? error.message : String(error));
    }
    return registered;
  };
  return (line: string) => {
    keep(line);
    for (const channel of channels) {
      const say = () => ask({ op: 'channel', action: 'loop-say', channel, loop: id, body: line.slice(0, 2_000), refs: [`loop:${id}`] });
      const p = say().then(
        async (r) => {
          if (r.exitCode === 0) return;
          if (isNoVoiceRefusal(r.message) && register()) {
            const again = await say().catch((error: unknown) => ({ exitCode: 1, message: error instanceof Error ? error.message : String(error) }));
            if (again.exitCode === 0) return;
            recordRefusal(stateRoot, id, channel, refusalCode(again.message), again.message ?? '');
            return;
          }
          recordRefusal(stateRoot, id, channel, refusalCode(r.message), r.message ?? '');
        },
        (error: unknown) => recordRefusal(stateRoot, id, channel, 'unreachable', error instanceof Error ? error.message : String(error)),
      );
      pending.add(p); void p.finally(() => pending.delete(p));
    }
  };
}

/** Wait for the in-flight channel lines (the tick CLI calls this before it exits). */
export async function flushSpeakers(timeoutMs = 5_000): Promise<void> {
  if (!pending.size) return;
  await Promise.race([Promise.allSettled([...pending]), new Promise(r => setTimeout(r, timeoutMs))]);
}

/** The live speaker for `eln loop agent <id> tick` (`channels` default: loop:<id> ⊕ ws:supervisors). */
export function channelSpeaker(id: string, channels?: readonly string[]): (line: string) => void {
  const root = (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
  const ask: ElsAsk = async (request) => {
    const { requestEls } = require('../els/client.js') as typeof import('../els/client.js');
    const { elsSocketPath } = require('../els/protocol.js') as typeof import('../els/protocol.js');
    return requestEls(elsSocketPath(), request as unknown as Parameters<typeof requestEls>[1], 3_000);
  };
  const registerVoice = (): void => {
    const { writeLoopVoiceDecl } = require('../els/loop-voice.js') as typeof import('../els/loop-voice.js');
    const { elsSocketPath } = require('../els/protocol.js') as typeof import('../els/protocol.js');
    const { selfCommand } = require('../els/channel-cli.js') as typeof import('../els/channel-cli.js');
    const { dirname, join: joinPath } = require('node:path') as typeof import('node:path');
    // the same declaration `eln loop agent room` writes (src/loop-agent/room.ts) — the voice answers via `loop agent <id> voice`
    writeLoopVoiceDecl(joinPath(dirname(elsSocketPath()), 'loops'), id, [...selfCommand(), 'loop', 'agent', id, 'voice']);
  };
  return elsSpeaker(root, id, ask, channels ?? [`loop:${id}`, SUPERVISORS_CHANNEL], registerVoice);
}
