// DESKTOP-ELAN-STAGE ⇄ Work (대표 12-04 06:37 «엘란 무대 중 오른쪽에 아티팩트 선반과 칸반도 같이») — the demo real4 run replayed
// into a test-universe daemon surface (the real work-canvas HTTP handler ⊕ organ event store ⊕ artifacts ledger) and watched by
// BOTH sides the way the pages watch it: the stage folds each events page with its reducer, the Work page re-reads the board
// and the shelf on the same wake. After every page the two must tell the same story:
// Done-when 1: every member tile working on a node has that node's card on the board, in the column its status means
//              (needs-you → Needs you · done → Done · running/rework → a working column, never Done).
// Done-when 2: the ask (seq 50) is «needs-you» on the tile and in «Needs you» on the board on the same wake; the captain's
//              send-back (seq 123) turns the Design tile to «rework» on its rework unit, whose card waits in «To do».
// Done-when 3: every artifact the stage flies to the shelf (shelf effect ids) is a card on the Work shelf (same organ ⊕ ref,
//              head or an earlier version) — the fly lands on the very card Work shows.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, initialStage, type StageLine, type StagePolicy, type StageState } from '../../../work-canvas/elan-stage.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import type { WorkBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

const REAL4 = join(import.meta.dir, '..', '..', '..', '..', 'test', 'fixtures', 'organ-events', 'kd-real4.jsonl');
const PROJECT = 'kd-event-prep';

type ShelfCard = { id: string; ref: string; organ: string | null; chain: { ref: string }[] };

/** The column a tile status means on the board (null = any working column, not Done). */
const columnFor = (status: string): string | null => (status === 'needs-you' ? 'needs' : status === 'done' ? 'done' : null);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ELAN-STAGE-WORK',
  title: 'The stage and the Work board tell the same story of one organ run, page by page, and the shelf fly lands on the Work shelf card',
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
    const post = async (events: unknown[], reset: boolean) => {
      const res = await handleWorkCanvas(new Request(`http://sim/v1/organs/${PROJECT}/events`, { method: 'POST', body: JSON.stringify({ events, project: PROJECT, reset }) }), deps);
      if (!res || res.status !== 200) throw new Error(`POST → ${res?.status ?? 'unhandled'}`);
    };

    const stagePolicy = (await get<{ policy: StagePolicy }>('/v1/work/stage-policy')).policy;
    const lines = readFileSync(REAL4, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as StageLine);
    // The runner appends line by line here (the finest wake both pages can get): a state that lasts one line — the ask at
    // seq 50 is answered at 51 — must still be the same on both sides while it lasts. The check sweeps stay one burst.
    const chunks: StageLine[][] = [];
    for (const l of lines) {
      const last = chunks[chunks.length - 1];
      if (last && l.type === 'consistency-check' && last[0]!.type === 'consistency-check' && last[0]!.at === l.at) last.push(l);
      else chunks.push([l]);
    }

    let stage: StageState = initialStage();
    let after = 0;
    const mismatches: { seq: number; tile: string; node: string; status: string; column: string | null }[] = [];
    let pairs = 0;
    let askPage: { seq: number; column: string | null } | null = null;
    let sendBackPage: { seq: number; status: string; column: string | null } | null = null;
    const flown = new Set<string>();
    await post(chunks[0]!, true);
    for (let i = 1; i <= chunks.length; i += 1) {
      // One wake, both readers: the stage's events page and the Work page's board.
      const page = await get<{ events: StageLine[]; lastSeq: number }>(`/v1/organs/${PROJECT}/events?after=${after}&waitMs=2000`);
      for (const line of page.events) {
        stage = foldStage([line], stagePolicy, stage);
        for (const e of stage.effects) if (e.kind === 'shelf' && e.ids?.[0]) flown.add(e.ids[0]);
      }
      after = page.lastSeq;
      const { board } = await get<{ board: WorkBoard }>(`/v1/organs/${PROJECT}/board`);
      const cards = board.columns.flatMap((c) => c.cards.map((card) => ({ card, column: c.id as string })));
      for (const id of stage.order) {
        const t = stage.tiles[id]!;
        if (t.captain || !t.node || t.status === 'idle' || t.status === 'joining') continue;
        // the unit's card (while it waits on the person, the card's owner is the person — the unit is the same)
        const hit = cards.find((x) => x.card.node === t.node);
        const want = columnFor(t.status);
        pairs += 1;
        const ok = hit && (want ? hit.column === want : hit.column !== 'done');
        if (!ok) mismatches.push({ seq: stage.lastSeq, tile: id, node: t.node, status: t.status, column: hit?.column ?? null });
        if (id === 'elan-design' && t.status === 'needs-you' && !askPage) askPage = { seq: stage.lastSeq, column: hit?.column ?? null };
        if (id === 'elan-design' && t.status === 'rework' && !sendBackPage) sendBackPage = { seq: stage.lastSeq, status: t.status, column: hit?.column ?? null };
      }
      if (i < chunks.length) await post(chunks[i]!, false);
    }
    ctx.recorder.event('sync', { pairs, mismatches: mismatches.slice(0, 8), askPage, sendBackPage });
    if (pairs < 20) return { ok: false, reason: 'the replay paired too few working tiles with cards', diff: JSON.stringify({ pairs }) };
    if (mismatches.length) return { ok: false, reason: 'a tile and its card disagree', diff: JSON.stringify(mismatches.slice(0, 8)) };
    if (!askPage || askPage.seq !== 50 || askPage.column !== 'needs') return { ok: false, reason: 'the ask was not «Needs you» on both sides', diff: JSON.stringify(askPage) };
    if (!sendBackPage || sendBackPage.seq !== 123 || sendBackPage.column !== 'todo') return { ok: false, reason: 'the send-back did not queue the Design rework card in To do', diff: JSON.stringify(sendBackPage) };

    const shelf = (await get<{ artifacts: ShelfCard[] }>(`/v1/artifacts?organ=${PROJECT}`)).artifacts;
    const landed = [...flown].map((ref) => ({ ref, card: shelf.find((a) => a.organ === PROJECT && (a.ref === ref || a.chain.some((c) => c.ref === ref)))?.id ?? null }));
    const lost = landed.filter((l) => !l.card);
    ctx.recorder.event('shelf', { flown: flown.size, cards: shelf.length, lost });
    if (flown.size !== 20 || lost.length) return { ok: false, reason: 'a flown artifact is not on the Work shelf', diff: JSON.stringify({ flown: flown.size, lost }) };
    return { ok: true };
  },
}];
