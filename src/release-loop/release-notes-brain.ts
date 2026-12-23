// RELEASE-NOTES-BRAIN-DOOR — the release notes ask the central brain door (graphs/policies/brain-door.yaml roles.release-notes)
// instead of one fixed model: a brain whose window is full or that fails hands the turn to the next one the door allows.
// 12-22: the fixed `brain-base` model's window was full, so the hard notes step would have stopped the 0.4.24 release.
import type { BrainDoor } from '../kit/brain-door/live.js';

export const RELEASE_NOTES_ROLE = 'release-notes';

export interface NotesBrainDeps {
  door?: Pick<BrainDoor, 'ask' | 'report' | 'candidatesFor' | 'policy'>;
  execute?: (id: string, system: string, prompt: string, timeoutMs: number) => Promise<string>;
  /** Stops the agent processes this turn started. A live one keeps the CLI from exiting, and the release graph waits on that exit. */
  dispose?: () => Promise<void>;
}

async function liveExecute(id: string, system: string, prompt: string, timeoutMs: number): Promise<string> {
  const { catalogRoute } = await import('../kit/resource-facts/llm-catalog.js');
  const { liveRoleLlmDeps } = await import('../loop-agent/role-llm.js');
  const deps = liveRoleLlmDeps();
  const route = catalogRoute(id);
  const provider = deps.provider(route.provider, route.modelId);
  if (!provider) throw new Error(`${id}: provider unavailable`);
  return deps.stream([{ role: 'system', content: system }, { role: 'user', content: prompt }],
    { provider, model: route.modelId, timeoutMs, signal: AbortSignal.timeout(timeoutMs), usageRole: 'coordinator', usageSite: RELEASE_NOTES_ROLE });
}

/** One summary turn. Throws with every skipped brain and its reason (which window is full, until when) when none can answer. */
export async function releaseNotesTurn(prompt: string, timeoutMs: number, deps: NotesBrainDeps = {}): Promise<{ text: string; model: string; tried: string[] }> {
  const { BrainDoor, liveBrainDoor, liveDoorIo } = await import('../kit/brain-door/index.js');
  const { captainBrainTurn } = await import('../kit/elan-organ/captain-brain.js');
  const liveReadRoot = process.env.ELANOUS_RELEASE_LIVE_READ_ROOT?.trim();
  const door = deps.door ?? (liveReadRoot ? new BrainDoor(liveDoorIo(undefined, liveReadRoot)) : liveBrainDoor());
  const policy = door.policy();
  if (!policy.policy) throw new Error(`brain-door.yaml invalid: ${policy.errors.join(' · ')}`);
  const execute = deps.execute ?? liveExecute;
  const dispose = deps.dispose ?? (async () => { await (await import('../llm/acp-llm/route.js')).disposeAcpBrainPools(); });
  return captainBrainTurn(door, door.candidatesFor(RELEASE_NOTES_ROLE), RELEASE_NOTES_ROLE, async choice => ({
    text: await execute(choice.id, 'Write public release notes from the supplied changes.', prompt, timeoutMs), model: choice.id,
  }), RELEASE_NOTES_ROLE).finally(() => dispose().catch(() => { /* the summary stands */ }));
}
