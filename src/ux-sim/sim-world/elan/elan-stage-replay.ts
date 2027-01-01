// DESKTOP-ELAN-STAGE (내부 문서 `ELAN-STAGE-UX` §7 끝 조건) — the demo real4 organ run (170 organ-event@1 lines) replayed into a
// test-universe daemon surface (the real work-canvas HTTP handler ⊕ organ event store ⊕ artifacts ledger), watched the way the
// chat's stage watches it: one long-poll on the organs list until an organ of the chat's project appears, then one long-poll per
// page of its events, each page folded by the stage reducer the page itself runs.
// Done-when 1: no organ → the chat stays a chat; the list long-poll wakes on the first append (event-driven, no polling loop).
// Done-when 2: organ.formed blooms 5 tiles (captain first) with the run's department colours; ask · send-back · aggregate draw.
// Done-when 3: 20 checks in one second are one sweep; the failed one ripples red back to the Design Elan (the maker).
// Done-when 4: organ.dissolved collapses the stage; the run's 20 artifacts are on the Work shelf (GET /v1/artifacts · 19 cards,
//              booth v2 carries v1 in its version chain).
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, initialStage, type StageLine, type StagePolicy, type StageState } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const REAL4 = join(import.meta.dir, '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl');
const PROJECT = 'kd-event-prep';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELAN-STAGE',
  title: 'A chat blooms into Elan tiles from a real organ run and collapses back with its artifacts on the shelf',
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
    const post = async (organ: string, events: unknown[], reset: boolean) => {
      const res = await handleWorkCanvas(new Request(`http://sim/v1/organs/${organ}/events`, { method: 'POST', body: JSON.stringify({ events, project: PROJECT, reset }) }), deps);
      if (!res || res.status !== 200) throw new Error(`POST → ${res?.status ?? 'unhandled'}`);
    };

    const stagePolicy = (await get<{ policy: StagePolicy }>('/v1/work/stage-policy')).policy;
    const lines = readFileSync(REAL4, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);

    // 1. The chat waits on the organs list; nothing is there yet.
    const first = await get<{ organs: unknown[]; version: number }>('/v1/organs');
    ctx.recorder.event('before', { organs: first.organs.length, version: first.version });
    if (first.organs.length !== 0 || first.version !== 0) return { ok: false, reason: 'the universe already had an organ', diff: JSON.stringify(first) };
    const waiting = get<{ organs: { organ: string; project: string | null }[]; version: number }>(`/v1/organs?after=${first.version}&waitMs=20000`);
    const t0 = Date.now();
    // The runner writes the run in the chunks the live driver wrote it (one POST per second of the run's own clock).
    const chunks: StageLine[][] = [];
    for (const l of lines) {
      const last = chunks[chunks.length - 1];
      if (last && (last[0]!.at as string).slice(0, 19) === (l.at as string).slice(0, 19)) last.push(l);
      else chunks.push([l]);
    }
    await post(PROJECT, chunks[0]!, true);
    const woke = await waiting;
    const wokeMs = Date.now() - t0;
    const mine = woke.organs.find((o) => o.project === PROJECT);
    ctx.recorder.event('list-woke', { version: woke.version, wokeMs, organ: mine?.organ ?? null });
    if (!mine || woke.version !== 1 || wokeMs > 5000) return { ok: false, reason: 'the organs list long-poll did not wake on the append', diff: JSON.stringify({ woke, wokeMs }) };

    // 2. The stage subscribes to the organ's events (one long-poll at a time) while the runner keeps appending.
    let stage: StageState = initialStage();
    let after = 0;
    const seen: { seq: number; phase: string; tiles: number }[] = [];
    let bloomedAt: { seq: number; order: string[]; colors: string[] } | null = null;
    // What a renderer draws: every effect once, by id (the state keeps only the last `effects.keep`).
    const drawn = new Map<number, StageState['effects'][number]>();
    for (let i = 1; i <= chunks.length; i += 1) {
      const page = await get<{ events: StageLine[]; done: boolean; lastSeq: number }>(`/v1/organs/${mine.organ}/events?after=${after}&waitMs=2000`);
      for (const line of page.events) {
        stage = foldStage([line], stagePolicy, stage);
        for (const e of stage.effects) drawn.set(e.id, e);
        if (!bloomedAt && stage.phase === 'bloomed') bloomedAt = { seq: stage.lastSeq, order: [...stage.order], colors: stage.order.map((id) => stage.tiles[id]!.color) };
      }
      after = page.lastSeq;
      seen.push({ seq: stage.lastSeq, phase: stage.phase, tiles: stage.order.length });
      if (i < chunks.length) await post(PROJECT, chunks[i]!, false);
    }
    ctx.recorder.event('bloom', bloomedAt ?? undefined);
    if (!bloomedAt || bloomedAt.seq !== 2 || JSON.stringify(bloomedAt.order) !== JSON.stringify(['elan-captain', 'elan-mice', 'elan-design', 'elan-admin', 'elan-promo'])
      || JSON.stringify(bloomedAt.colors) !== JSON.stringify(['#1d2751', '#5b5bd6', '#b4387a', '#b8862b', '#0fa3a3']))
      return { ok: false, reason: 'organ.formed did not bloom the five department tiles', diff: JSON.stringify(bloomedAt) };

    // 3. What the stage drew over the run.
    const all = [...drawn.values()].sort((a, b) => a.id - b.id);
    const kinds = new Set(all.map((e) => e.kind));
    const sweeps = all.filter((e) => e.kind === 'checks').map((e) => ({ items: e.items?.length ?? 0, failed: (e.items ?? []).filter((c) => !c.ok).map((c) => c.label) }));
    // The send-back: the red return arrow from the reviewer (captain) to the maker (ELAN-STAGE-UX §8a).
    const sendBack = all.find((e) => e.kind === 'reject' && e.red === true);
    const beams = all.filter((e) => e.kind === 'beam').map((e) => e.ids?.length ?? 0);
    ctx.recorder.event('effects', { kinds: [...kinds].sort(), sweeps, sendBack, beams, total: stage.nextEffect - 1 });
    for (const k of ['goal', 'bloom', 'join', 'crown', 'fly', 'handoff', 'reject', 'signal', 'ask', 'reply', 'checks', 'ripple', 'beam', 'shelf', 'done', 'collapse'])
      if (!kinds.has(k as never)) return { ok: false, reason: `the run never drew a ${k}`, diff: JSON.stringify([...kinds]) };
    if (JSON.stringify(sweeps) !== JSON.stringify([{ items: 20, failed: ['Zone: has led'] }, { items: 20, failed: [] }]))
      return { ok: false, reason: 'the checks did not fold into two sweeps of 20', diff: JSON.stringify(sweeps) };
    if (!sendBack || sendBack.from !== 'elan-captain' || sendBack.to !== 'elan-design')
      return { ok: false, reason: 'the failed check did not go back to the Design Elan', diff: JSON.stringify(sendBack) };
    if (JSON.stringify(beams) !== JSON.stringify([4, 4])) return { ok: false, reason: 'aggregate beams did not come from the four members', diff: JSON.stringify(beams) };

    // 4. Collapse and the shelf.
    const shelf = await get<{ artifacts: { ref: string; chain: unknown[] }[] }>(`/v1/artifacts?organ=${mine.organ}`);
    // One shelf card per version chain (booth v2 carries v1): 19 cards hold the run's 20 artifacts.
    const held = shelf.artifacts.reduce((n, a) => n + 1 + a.chain.length, 0);
    ctx.recorder.event('collapse', { phase: stage.phase, summary: stage.summary, stageArtifacts: stage.artifacts.length, shelfCards: shelf.artifacts.length, held, pages: seen.length });
    if (stage.phase !== 'dissolved' || stage.summary !== 'kd-event-prep dissolved — goal met — every unit done')
      return { ok: false, reason: 'organ.dissolved did not collapse the stage', diff: JSON.stringify({ phase: stage.phase, summary: stage.summary }) };
    if (stage.artifacts.length !== 20 || shelf.artifacts.length !== 19 || held !== 20)
      return { ok: false, reason: 'the shelf does not hold the run\'s 20 artifacts', diff: JSON.stringify({ stage: stage.artifacts.length, shelf: shelf.artifacts.length, held }) };
    return { ok: true };
  },
}];
