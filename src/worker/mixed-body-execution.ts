// Mixed-body execution: one job may fan out its parts over the lightest capable
// body, while keeping handoff and blocked work in the same checked record.
// The scheduler owns policy; body devices own the real work and report failures.
import { BodyRoomLedger, pickLightestBody, type BodyOffer, type PartBodyNeeds } from '../kit/body-pick/index.js';

export type MixedBodyKind = 'subagent' | 'child-harness' | 'mission' | 'hand-tab' | 'ta-pod';
export type MixedPartStatus = 'done' | 'stuck' | 'failed';

export interface MixedBodyPart {
  readonly id: string;
  readonly requiredTools: readonly string[];
  readonly input?: unknown;
  /** Resource admission is per part, before its first attempt. */
  readonly memoryMb?: number;
  readonly seats?: number;
}

export interface MixedBodyRunContext { readonly jobId: string; readonly part: MixedBodyPart; readonly savedWork: unknown | null; }
export interface MixedBodyRunResult {
  readonly ok: boolean; readonly output: string; readonly savedWork?: unknown;
  readonly missingTool?: string; readonly error?: string;
}
export interface MixedBodyDevice {
  readonly kind: MixedBodyKind;
  /** Lower values are lighter. Ties are resolved by the fixed kind order. */
  readonly weight: number;
  readonly tools: readonly string[];
  readonly available: boolean;
  readonly memoryMb?: number;
  readonly seats?: number;
  run(context: MixedBodyRunContext): Promise<MixedBodyRunResult>;
}
export interface MixedBodyHandoff { readonly from: MixedBodyKind; readonly to: MixedBodyKind; readonly reason: string; readonly savedWork: unknown; }
export interface MixedBodyPartRecord {
  readonly id: string; readonly status: MixedPartStatus; readonly body: MixedBodyKind | null;
  readonly output: string | null; readonly attempts: readonly MixedBodyKind[];
  readonly handoffs: readonly MixedBodyHandoff[]; readonly reason?: string;
  /** A promotion is only valid when its reason is recorded beside the part. */
  readonly promotions?: readonly { body: MixedBodyKind; reason: string }[];
}
export interface MixedBodyJobRecord {
  readonly schema: 'mixed-body-job@1'; readonly jobId: string; readonly checked: boolean;
  readonly complete: boolean; readonly parts: readonly MixedBodyPartRecord[];
}
export interface MixedBodyJournal { load(jobId: string): MixedBodyJobRecord | undefined; save(record: MixedBodyJobRecord): void; }

export class MemoryMixedBodyJournal implements MixedBodyJournal {
  private readonly records = new Map<string, MixedBodyJobRecord>();
  private readonly running = new Map<string, Promise<MixedBodyJobRecord>>();
  load(jobId: string): MixedBodyJobRecord | undefined { return this.records.get(jobId); }
  save(record: MixedBodyJobRecord): void { this.records.set(record.jobId, record); }
  async runOnce(jobId: string, work: () => Promise<MixedBodyJobRecord>): Promise<MixedBodyJobRecord> {
    const existing = this.load(jobId); if (existing) return existing;
    const inFlight = this.running.get(jobId); if (inFlight) return inFlight;
    const promise = work().then(record => { this.save(record); this.running.delete(jobId); return record; }, error => { this.running.delete(jobId); throw error; });
    this.running.set(jobId, promise); return promise;
  }
}

const ORDER: readonly MixedBodyKind[] = ['subagent', 'child-harness', 'mission', 'hand-tab', 'ta-pod'];
const needsFor = (part: MixedBodyPart): PartBodyNeeds => ({ memoryMb: part.memoryMb ?? 1, seats: part.seats ?? 1 });
const offerFor = (body: MixedBodyDevice): BodyOffer => ({ kind: body.kind, rank: body.weight, tools: body.tools, available: body.available, memoryMb: body.memoryMb ?? 1, seats: body.seats ?? 1 });
const hasTools = (body: MixedBodyDevice, part: MixedBodyPart): boolean => part.requiredTools.every(tool => body.tools.includes(tool));

type Selection = { body: MixedBodyDevice; reason: string } | { wait: true; reason: string };
function chooseBody(part: MixedBodyPart, bodies: readonly MixedBodyDevice[], disallowed: ReadonlySet<MixedBodyKind>, room: { memoryMb: number; seats: number }, exclude: ReadonlySet<MixedBodyKind> = new Set()): Selection | null {
  const offers = bodies.filter(body => !disallowed.has(body.kind) && !exclude.has(body.kind) && hasTools(body, part)).map(offerFor);
  const picked = pickLightestBody(offers, needsFor(part), room, 'the lighter body stopped or cannot perform this part');
  if (picked.status === 'wait') return { wait: true, reason: picked.reason };
  if (picked.status !== 'picked' || !picked.body) return null;
  return { body: bodies.find(body => body.kind === picked.body!.kind)!, reason: picked.reason };
}

async function executePart(jobId: string, part: MixedBodyPart, bodies: readonly MixedBodyDevice[], disallowed: ReadonlySet<MixedBodyKind>, room: BodyRoomLedger): Promise<MixedBodyPartRecord> {
  const attempts: MixedBodyKind[] = [], handoffs: MixedBodyHandoff[] = [], promotions: { body: MixedBodyKind; reason: string }[] = [];
  const tried = new Set<MixedBodyKind>(); let savedWork: unknown | null = null; let held = false;
  const needs = needsFor(part);
  try {
    while (true) {
      const availableRoom = held ? { memoryMb: room.room.memoryMb + needs.memoryMb, seats: room.room.seats + needs.seats } : room.room;
      const selected = chooseBody(part, bodies, disallowed, availableRoom, tried);
      if (!selected) {
        const reason = attempts.length ? 'no available capable body remains after handoff' : disallowed.size === ORDER.length ? 'all execution body kinds are globally disallowed' : 'no available body has the required tools';
        return { id: part.id, status: 'stuck', body: attempts.at(-1) ?? null, output: null, attempts, handoffs, reason };
      }
      if ('wait' in selected) {
        if (!await room.waitForRoom(needs)) return { id: part.id, status: 'stuck', body: null, output: null, attempts, handoffs, reason: selected.reason };
        held = true; continue;
      }
      if (!held) { if (!room.reserve(needs)) continue; held = true; }
      const body = selected.body; tried.add(body.kind); attempts.push(body.kind);
      if (selected.reason.startsWith('promoted to ')) promotions.push({ body: body.kind, reason: selected.reason });
      const result = await body.run({ jobId, part, savedWork });
      if (result.ok) return { id: part.id, status: 'done', body: body.kind, output: result.output, attempts, handoffs, ...(promotions.length ? { promotions } : {}) };
      if (!result.missingTool) return { id: part.id, status: 'failed', body: body.kind, output: null, attempts, handoffs, reason: result.error ?? 'body failed' };
      savedWork = result.savedWork ?? null;
      const next = chooseBody(part, bodies, disallowed, availableRoom, tried);
      if (!next || 'wait' in next) return { id: part.id, status: 'stuck', body: body.kind, output: null, attempts, handoffs, reason: `missing tool ${result.missingTool}; no capable handoff body available` };
      if (savedWork === null) return { id: part.id, status: 'failed', body: body.kind, output: null, attempts, handoffs, reason: 'missing-tool response did not include saved work' };
      handoffs.push({ from: body.kind, to: next.body.kind, reason: `missing tool: ${result.missingTool}`, savedWork });
    }
  } finally { if (held) room.release(needs); }
}

/** Run every part concurrently and persist one checked aggregate record. */
export async function runMixedBodyJob(input: {
  readonly jobId: string; readonly parts: readonly MixedBodyPart[]; readonly bodies: readonly MixedBodyDevice[];
  readonly disallowedBodies?: readonly MixedBodyKind[]; readonly journal?: MixedBodyJournal;
  /** Total memory and seats available to this job; every part reserves before start. */
  readonly room?: { memoryMb: number; seats: number };
}): Promise<MixedBodyJobRecord> {
  const journal = input.journal;
  const run = async (): Promise<MixedBodyJobRecord> => {
    const disallowed = new Set(input.disallowedBodies ?? []);
    const room = new BodyRoomLedger(input.room ?? { memoryMb: Number.MAX_SAFE_INTEGER, seats: input.parts.length || 1 });
    const parts = await Promise.all(input.parts.map(part => executePart(input.jobId, part, input.bodies, disallowed, room)));
    const complete = parts.every(part => part.status === 'done' || part.status === 'stuck');
    return { schema: 'mixed-body-job@1', jobId: input.jobId, checked: complete, complete, parts };
  };
  if (journal instanceof MemoryMixedBodyJournal) return journal.runOnce(input.jobId, run);
  const existing = journal?.load(input.jobId); if (existing) return existing;
  const record = await run(); journal?.save(record); return record;
}
