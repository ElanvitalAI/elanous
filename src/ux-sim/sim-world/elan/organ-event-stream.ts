// ELAN-ORGAN-EVENT-STREAM: synthetic producer lines, real recording and Watch feed.
import { join } from 'node:path';
import type { OrganEventLine } from '../../../kit/elan-organ/events.js';
import { stageFeed } from '../../../kit/elan-organ/mission-folder.js';
import { appendOrganEvent, readOrganEvents } from '../../../kit/elan-organ/store.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, type StagePolicy } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import type { WorkBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const ORGAN = 'event-prep-sim';
const NODE = 'schedule';
const ARTIFACT = 'schedule-v1';
const LESSON = 'Collect venue constraints before drafting the schedule.';

const events = [
  { type: 'organ.formed', title: 'Prepare an event', depts: { planning: { label: 'Planning' } }, nodes: [{ id: NODE, dept: 'planning' }] },
  { type: 'member.joined', member: { id: 'captain', name: 'Captain Elan', role: 'captain' } },
  { type: 'captain.elected', member: 'captain' },
  { type: 'member.joined', member: { id: 'planner', name: 'Planning Elan', role: 'dept', dept: 'planning' } },
  { type: 'node.started', node: NODE, dept: 'planning', elan: 'planner' },
  { type: 'signal.sent', from: 'captain', to: 'planner', node: NODE, text: 'Confirm the venue hours.' },
  { type: 'artifact.produced', node: NODE, dept: 'planning', elan: 'planner', artifact: { id: ARTIFACT, title: 'Event schedule', url: 'schedule.md' } },
  { type: 'handoff', from: 'planner', to: 'captain', node: NODE, artifact: ARTIFACT, text: 'Review the schedule.' },
  { type: 'aggregate', into: { title: 'Event package' } },
  { type: 'consistency-check', checks: [{ id: 'venue-hours', label: 'Venue hours', ok: false }], maker: 'planner' },
  { type: 'conflict-resolved', text: 'Use the earlier opening time.' },
  { type: 'human.needed', node: NODE, elan: 'planner', decision: 'approve-hours', ask: 'Approve the earlier opening time?' },
  { type: 'human.answered', node: NODE, elan: 'planner', decision: 'approve-hours', choice: 'approve', by: 'organizer' },
  { type: 'consistency-check', checks: [{ id: 'venue-hours', label: 'Venue hours', ok: true }] },
  { type: 'node.done', node: NODE, dept: 'planning', elan: 'planner' },
  { type: 'organ.dissolved', reason: 'Schedule approved' },
  { type: 'memory.saved', lesson: LESSON },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-EVENT-STREAM',
  title: 'An event-prep organ streams its lifecycle to the demonstration and desktop Watch',
  async run(ctx) {
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(ctx.universeRoot, 'artifacts'), policy);
    const store = createOrganEventStore({ dir: join(ctx.universeRoot, 'organs'), policy, ledger });
    const deps = { authorize: () => true, store, ledger, policy, graphRunsDir: join(ctx.universeRoot, 'graphs') };
    const request = (path: string, init?: RequestInit) => handleWorkCanvas(new Request(`http://sim${path}`, init), deps);
    const get = async <T>(path: string): Promise<T> => {
      const res = await request(path);
      if (!res?.ok) throw new Error(`GET ${path} returned ${res?.status ?? 'no response'}`);
      return await res.json() as T;
    };
    const path = `/v1/organs/${ORGAN}`;
    const feed = stageFeed(ORGAN, { project: ORGAN }, {
      post: async (_organ, body) => (await request(`${path}/events`, {
        method: 'POST', body: JSON.stringify(body),
      }))?.ok === true,
    });
    const lines: OrganEventLine[] = events.map((event, i) => ({
      ...event, v: 1, organ: ORGAN, gen: 1, seq: i + 1, at: new Date(Date.UTC(2026, 11, 7, 0, 0, i)).toISOString(),
    }));
    const publish = async (batch: readonly OrganEventLine[]) => {
      for (const line of batch) {
        appendOrganEvent(ctx.universeRoot, line);
        feed.push(line);
      }
      return feed.flush();
    };

    const first = await publish(lines.slice(0, 1));
    if (first.posted !== 1) return { ok: false, reason: 'The formation never reached Watch', diff: JSON.stringify(first) };
    const pending = get<{ events: OrganEventLine[]; done: boolean }>(`${path}/events?after=1&waitMs=2000`);
    await publish(lines.slice(1, 12));
    const woke = await pending;
    if (woke.events[0]?.seq !== 2 || woke.done) {
      return { ok: false, reason: 'Watch did not receive new events after formation', diff: JSON.stringify(woke) };
    }

    const { board: waiting } = await get<{ board: WorkBoard }>(`${path}/board`);
    if (!waiting.columns.some(column => column.cards.some(card =>
      card.node === NODE && card.status === 'needs-you' && card.decision?.id === 'approve-hours'))) {
      return { ok: false, reason: 'Watch did not expose the human turn', diff: JSON.stringify(waiting) };
    }

    const flushed = await publish(lines.slice(12));
    const recording = readOrganEvents(ctx.universeRoot, ORGAN, 1);
    const watch = await get<{ events: OrganEventLine[]; done: boolean; lastSeq: number }>(`${path}/events?after=1`);
    const expected = lines.slice(1).map(line => [line.seq, line.type === 'human.answered' ? 'human.replied' : line.type]);
    const delivered = watch.events.map(line => [line.seq, line.type]);
    if (JSON.stringify(recording) !== JSON.stringify(lines) || JSON.stringify(delivered) !== JSON.stringify(expected)
      || !watch.done || watch.lastSeq !== lines.length || flushed.backlog !== 0) {
      return { ok: false, reason: 'The recording or Watch stream missed ordered lifecycle lines', diff: JSON.stringify({ recording, watch, flushed }) };
    }

    const { policy: stagePolicy } = await get<{ policy: StagePolicy }>('/v1/work/stage-policy');
    let stage = foldStage([], stagePolicy);
    const effects = new Set<string>();
    for (const line of recording) {
      stage = foldStage([line], stagePolicy, stage);
      for (const effect of stage.effects) effects.add(effect.kind);
    }
    const visual = { effects: [...effects], phase: stage.phase, lesson: stage.lesson };
    ctx.recorder.event('demonstration', visual);
    if (stage.phase !== 'dissolved' || stage.lesson !== LESSON ||
      !['bloom', 'crown', 'join', 'pulse', 'handoff', 'shelf', 'beam', 'checks', 'decision', 'ask', 'collapse'].every(kind => effects.has(kind))) {
      return { ok: false, reason: 'The recording did not animate the demonstration lifecycle', diff: JSON.stringify(visual) };
    }

    const { board } = await get<{ board: WorkBoard }>(`${path}/board`);
    ctx.recorder.event('watch', { delivered, progress: board.progress, checks: board.checks, dissolved: board.dissolved });
    const card = board.columns.flatMap(column => column.cards).find(item => item.node === NODE);
    if (!board.dissolved || board.captain !== 'Captain Elan' || card?.status !== 'done' || card.decision !== null ||
      !card.artifacts.includes(ARTIFACT) || !board.checks.some(check => check.id === 'venue-hours' && check.ok === true)) {
      return { ok: false, reason: 'Watch did not show the approved schedule and completed organ', diff: JSON.stringify(board) };
    }
    return { ok: true };
  },
}];
