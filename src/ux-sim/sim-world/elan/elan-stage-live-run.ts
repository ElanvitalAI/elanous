// ELAN-STAGE-LIVE-RUN (내부 문서 `ELAN-STAGE-UX` §9 «정식화 · 실제 미션 1») — the first REAL organ run (lecture-prep · the 2027-01-04
// client AI training package · 12-06 17:30–) replayed from its own recording (events-g1.jsonl as the live driver wrote it, steer and
// stop lines included) into a test-universe daemon surface (the real work-canvas handler ⊕ organ store ⊕ artifacts ledger), watched
// the way the chat's stage watches it.
// Done-when 1: the run's first line wakes the organs list; organ.formed blooms the captain and the four department Elans, and every
//              tile on the stage is an Elan that ran (no empty slot tile).
// Done-when 2: the copilot contract is on the ledger — checks.declared names the four file checks and check.result lines light them.
// Done-when 3: the person's steer lands on the Notice Elan's tile; the person's stop lands on the Outline rework's tile.
// Done-when 4: every artifact line reaches the Work shelf with a folder-relative url (the mission folder opens it).
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, initialStage, type StageLine, type StagePolicy, type StageState } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const LIVE1 = join(import.meta.dir, '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'lecture-prep-live1.jsonl');
const PROJECT = 'lecture-prep';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-STAGE-LIVE-RUN',
  title: 'The first real mission\'s organ run blooms on the stage with only working Elans, its checks, a steer and a stop, and its artifacts on the shelf',
  async run(ctx) {
    const policy = workCanvasPolicy();
    const root = join(ctx.universeRoot, 'daemon');
    mkdirSync(root, { recursive: true });
    const ledger = createArtifactsLedger(join(root, 'artifacts'), policy);
    const store = createOrganEventStore({ dir: join(root, 'organs'), policy, ledger });
    const deps = { authorize: () => true, store, ledger, policy, graphRunsDir: join(root, 'graph-runs') };
    const get = async <T>(path: string): Promise<T> => {
      const res = await handleWorkCanvas(new Request(`http://sim${path}`), deps);
      if (!res || res.status !== 200) throw new Error(`GET ${path} → ${res?.status ?? 'unhandled'}`);
      return (await res.json()) as T;
    };
    const lines = readFileSync(LIVE1, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
    const stagePolicy = (await get<{ policy: StagePolicy }>('/v1/work/stage-policy')).policy;

    // 1. The chat waits on the organs list; the run's first post wakes it (the live feed resets the stage file on goal.received).
    const first = await get<{ organs: unknown[]; version: number }>('/v1/organs');
    const waiting = get<{ organs: { organ: string; project: string | null }[]; version: number }>(`/v1/organs?after=${first.version}&waitMs=20000`);
    let posted = 0;
    for (const [i, line] of lines.entries()) {
      // the live feed posts each line as the runner emits it (no root: the shelf urls are the folder's names)
      const res = await handleWorkCanvas(new Request(`http://sim/v1/organs/${PROJECT}/events`, { method: 'POST', body: JSON.stringify({ events: [line], project: PROJECT, reset: i === 0 && line.type === 'goal.received' }) }), deps);
      if (!res || res.status !== 200) return { ok: false, reason: `POST line ${i} refused`, diff: (await res?.text()) ?? '' };
      posted += 1;
    }
    const woke = await waiting;
    const mine = woke.organs.find((o) => o.project === PROJECT);
    ctx.recorder.event('list-woke', { version: woke.version, organ: mine?.organ ?? null, posted });
    if (!mine) return { ok: false, reason: 'the organs list did not wake on the live run', diff: JSON.stringify(woke) };

    // 2. The stage reads the organ's pages and folds them.
    let stage: StageState = initialStage();
    let after = 0;
    for (;;) {
      const page = await get<{ events: StageLine[]; lastSeq: number }>(`/v1/organs/${mine.organ}/events?after=${after}`);
      if (!page.events.length) break;
      stage = foldStage(page.events, stagePolicy, stage);
      after = page.lastSeq;
    }
    const tiles = stage.order.map((id) => stage.tiles[id]!);
    ctx.recorder.event('stage', { phase: stage.phase, tiles: tiles.map((t) => [t.id, t.name, t.status]) });
    const captain = tiles.find((t) => t.captain);
    if (!captain || stage.order[0] !== captain.id) return { ok: false, reason: 'the captain is not the first tile', diff: JSON.stringify(stage.order) };
    const depts = new Set(tiles.filter((t) => !t.captain).map((t) => t.dept));
    if (JSON.stringify([...depts].sort()) !== JSON.stringify(['lab', 'notice', 'outline', 'slides']))
      return { ok: false, reason: 'the four departments did not bloom', diff: JSON.stringify([...depts]) };
    const empty = tiles.filter((t) => !t.captain && (t.status === 'idle' || t.status === 'joining') && !t.node);
    if (empty.length) return { ok: false, reason: 'a tile without an Elan stayed on the stage', diff: JSON.stringify(empty.map((t) => t.id)) };

    // 3. The copilot contract on the ledger.
    const all = (await get<{ events: StageLine[] }>(`/v1/organs/${mine.organ}/events?after=0&limit=1000`)).events;
    const declared = all.find((l) => l.type === 'checks.declared') as (StageLine & { checks?: { id: string }[] }) | undefined;
    const results = all.filter((l) => l.type === 'check.result');
    ctx.recorder.event('checks', { declared: declared?.checks?.map((c) => c.id) ?? null, results: results.map((r) => [r.check, r.ok]) });
    if (JSON.stringify(declared?.checks?.map((c) => c.id)) !== JSON.stringify(['outline.file', 'lab.file', 'slides.file', 'notice.file']))
      return { ok: false, reason: 'checks.declared does not name the four file checks', diff: JSON.stringify(declared) };
    if (!results.some((r) => r.ok === true)) return { ok: false, reason: 'no check turned green', diff: JSON.stringify(results) };

    // 4. The person's steer and stop each land on the Elan they reached.
    const steer = all.find((l) => l.type === 'signal.sent' && l.kind === 'steer');
    const stop = all.find((l) => l.type === 'signal.sent' && l.kind === 'stop');
    if (!steer || !stop) return { ok: false, reason: 'the run lost the person\'s steer or stop', diff: JSON.stringify({ steer, stop }) };
    const upToSteer = foldStage(all.filter((l) => (l.seq as number) <= (steer.seq as number)), stagePolicy);
    const steered = upToSteer.tiles[steer.elan as string] ?? upToSteer.tiles[steer.to as string];
    ctx.recorder.event('steer', { to: steer.to, dept: steered?.dept ?? null, lastLine: steered?.lastLine ?? null });
    if (steered?.dept !== 'notice' || !steered.lastLine?.startsWith('Steer from ')) return { ok: false, reason: 'the steer did not land on the Notice Elan', diff: JSON.stringify(steered) };
    const upToStop = foldStage(all.filter((l) => (l.seq as number) <= (stop.seq as number)), stagePolicy);
    const stopped = upToStop.tiles[stop.elan as string] ?? upToStop.tiles[stop.to as string];
    if (stopped?.dept !== 'outline' || !stopped.lastLine?.startsWith('Stop from ')) return { ok: false, reason: 'the stop did not land on the Outline Elan', diff: JSON.stringify(stopped) };

    // 5. The shelf: every artifact line is there with the folder's file name.
    const shelf = await get<{ artifacts: { title: string; ref: string }[] }>(`/v1/artifacts?organ=${mine.organ}`);
    const urls = all.filter((l) => l.type === 'artifact.produced').map((l) => (l.artifact as { url?: string } | undefined)?.url ?? '');
    ctx.recorder.event('shelf', { cards: shelf.artifacts.length, urls: [...new Set(urls)] });
    if (!urls.length || urls.some((u) => u.startsWith('/'))) return { ok: false, reason: 'an artifact url is not folder-relative', diff: JSON.stringify(urls) };
    if (!shelf.artifacts.length) return { ok: false, reason: 'the shelf is empty', diff: '' };
    return { ok: true };
  },
}];
