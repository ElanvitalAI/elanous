// `eln mission run --agent agy` worker body — one agy ACP hand turn
// (src/acp/acp-hand-runner.ts) in the mission cwd (the cell worktree).
// Hand contract events go to the mission ledger next to the record
// (`agent-missions/<id>.hand-events.jsonl`) and to `elanous logs`
// (category agent-mission · hand-event); the final text becomes the mission
// output file, so status/reply/cancel stay exactly as for codex/claude.
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug, redactSecretText } from '../debug/log.js';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn, type AcpHandTurnOpts } from '../acp/acp-hand-runner.js';
import { catalogRouteModelId } from '../kit/resource-facts/llm-catalog.js';
import { missionChildEnv, type MissionOutRecord } from './mission-out.js';

export function handEventsPath(root: string, missionId: string): string {
  return join(root, 'agent-missions', `${missionId}.hand-events.jsonl`);
}

/** Ledger sink: every event except text deltas (those are folded into a count
 *  on the terminal row) — keeps the ledger small and the receipt complete. */
export function createHandEventLedger(root: string, missionId: string, now: () => Date = () => new Date()) {
  const path = handEventsPath(root, missionId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let seq = 0;
  let deltas = 0;
  return (kind: string, payload: unknown): void => {
    if (kind === 'message.delta') { deltas++; return; }
    seq++;
    const row = { seq, ts: now().toISOString(), missionId, kind, payload, ...(kind === 'turn.terminal' ? { messageDeltas: deltas } : {}) };
    try { appendFileSync(path, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 }); }
    catch (error) { debug.log('agent-mission', 'hand-event-write-failed', { missionId, error: redactSecretText(String(error)) }, { level: 'warn' }); }
    debug.log('agent-mission', 'hand-event', { missionId, hand: 'agy', kind, ...(kind === 'turn.terminal' || kind === 'usage.updated' ? { payload } : {}) });
  };
}

export async function runAgyAcpMission(
  root: string,
  record: MissionOutRecord,
  prompt: string,
  deps: { baseEnv?: Parameters<typeof missionChildEnv>[2]; runTurn?: (opts: AcpHandTurnOpts) => ReturnType<typeof runAcpHandTurn> } = {},
): Promise<{ code: number | null; stderr?: string; failureClass?: string; turns?: number }> {
  const env = missionChildEnv(root, record.missionId, deps.baseEnv, undefined, 'agy', record.prompt) as Record<string, string>;
  let turns = 0;
  const ledger = createHandEventLedger(root, record.missionId);
  const result = await (deps.runTurn ?? runAcpHandTurn)({
    spec: AGY_ACP_HAND_SPEC, cwd: record.cwd, prompt, env, requireTools: true, watchFiles: true, model: catalogRouteModelId('mission.agy'), emit: (kind, payload) => { if (kind === 'turn.provider_started' || kind === 'message.delta' || kind === 'tool.updated') turns = 1; ledger(kind, payload); },
  });
  if (!result.ok) {
    const reason = result.failure
      ? `${result.failure.class}${result.failure.pool ? ` pool=${result.failure.pool}` : ''}${result.failure.resetAt ? ` resetAt=${result.failure.resetAt}` : ''}: ${result.failure.message}`
      : `stopReason=${result.stopReason ?? 'unknown'}`;
    return { code: 1, stderr: redactSecretText(`agy acp ${reason}`).slice(0, 2000), failureClass: result.failure?.class, turns };
  }
  // agy may write the requested output file itself; otherwise the turn text is the answer.
  const written = existsSync(record.outputPath) && statSync(record.outputPath).size > 0;
  if (!written) {
    if (!result.text.trim()) return { code: 1, stderr: 'agy acp ended the turn without text' };
    writeFileSync(record.outputPath, result.text, { encoding: 'utf8', mode: 0o600 });
  }
  return { code: 0 };
}
