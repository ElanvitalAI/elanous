// SIM-WORLD supervisors · PRINCIPLES-DOOR (CEO 11-30 05:5x «합성 = green · live 완료조건 최소 — 어디에 넣으면 강제화되는지») — the
// cell door is the one principles checker on every cell write. Per seed (ctx.seed … ctx.seed+4) in its own test universe:
//   D1 a live-wait cell (dispatchKind measure · no E4) is added            → refused live-wait-done · nothing on the board
//   D2 the same cell with a synthetic E4 (universe test · command)          → stored, the proof read back as written
//   D3 a live-wait cell named by an EXPIRED exception row                  → refused, the refusal names the expiry
//   D4 the REAL dev-review pre-impl on the live board ports writes nothing (NO-AUTO-PAPER-CELLS #40918: an edge is counted on the
//      review ledger, never a cell) · a generator edge FU written straight at the store is refused by the door · no «-FU-» cell
//   D5 (OP 11-30 06:3x) a hand adds a new cell with no doneProof → refused done-proof-required · a hand changes the done-when of
//      an existing cell that has no proof → written, one warning (the shipped «기존 칸 이관» row) — after the row's date it refuses
// Engines: legacy = the store calls a generator makes (addItem · setItem) · graph = the hand's command path
// (`release checklist add|set` through Commander). Expectations are independent literals (rule 11).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createDevReviewHandlers, loadDevReviewPolicy } from '../../../kit/dev-review/index.js';
import { liveDevReviewPorts } from '../../../kit/dev-review/live.js';
import { lintPrinciples, loadPrinciplesPolicy } from '../../../kit/principles-lint/index.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const V = '9.9.9';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** One done-when change on the engine's path; the refusal text (or '') and the warning lines printed. */
async function setDone(engine: SimWorldEngine, id: string, done: string): Promise<{ refused: string; warned: string[] }> {
  const warned: string[] = [];
  const err = console.error; console.error = (...a: unknown[]) => { warned.push(a.map(String).join(' ')); };
  try {
    if (engine === 'graph') {
      const { registerReleaseCommands } = await import('../../../cli/release-cli.js');
      const cmd = new Command(); cmd.exitOverride(); registerReleaseCommands(cmd);
      const quiet = console.log; console.log = () => {};
      try { await cmd.parseAsync(['release', 'checklist', '--version', V, 'set', id, '--done', done], { from: 'user' }); } finally { console.log = quiet; }
    } else {
      setItem(V, id, { doneCriterion: done, origin: { by: 'hand', via: 'sim' } }, 'OP');
    }
    return { refused: '', warned };
  } catch (e) { return { refused: e instanceof Error ? e.message : String(e), warned }; }
  finally { console.error = err; }
}

/** One write on the engine's path; the refusal text, or '' when it passed. */
async function write(engine: SimWorldEngine, input: { id: string; title: string; dispatchKind?: 'measure'; proof?: { universe: string; command: string } }): Promise<string> {
  try {
    if (engine === 'graph') {
      const { registerReleaseCommands } = await import('../../../cli/release-cli.js');
      const cmd = new Command(); cmd.exitOverride(); registerReleaseCommands(cmd);
      const quiet = console.log; console.log = () => {};
      try {
        await cmd.parseAsync(['release', 'checklist', '--version', V, 'add', input.id, input.title, ...(input.dispatchKind ? ['--kind', input.dispatchKind] : []),
          ...(input.proof ? ['--proof-universe', input.proof.universe, '--proof-command', input.proof.command] : [])], { from: 'user' });
      } finally { console.log = quiet; }
    } else {
      addItem(V, { origin: { by: 'hand', via: 'sim' }, id: input.id, title: input.title, ...(input.dispatchKind ? { dispatchKind: input.dispatchKind } : {}), ...(input.proof ? { doneProof: input.proof } : {}) });
    }
    return '';
  } catch (e) { return e instanceof Error ? e.message : String(e); }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Array<Record<string, unknown>> = [];
  const prev = getElanousConfigDirOverride();
  const review = loadDevReviewPolicy();
  if (review.source !== 'yaml') return fail('dev-review-policy', review.error ?? 'unreadable');
  try {
    for (let k = 0; k < 5; k++) {
      const seed = (ctx.seed + k) >>> 0;
      const dir = join(ctx.universeRoot, `principles-${ctx.engine}-${seed}`); mkdirSync(dir, { recursive: true });
      setElanousConfigDir(dir, 'programmatic');
      const tag = `PD${seed.toString(36).toUpperCase()}`;
      // D1
      const d1 = await write(ctx.engine, { id: `${tag}-LIVE`, title: `${tag} measure after publish`, dispatchKind: 'measure' });
      if (!d1.includes('principles-lint live-wait-done @cell-door')) return fail('d1-not-refused', `seed ${seed} ${ctx.engine}: «${d1}»`);
      if (listChecklist(V).items.length !== 0) return fail('d1-written', `seed ${seed} ${ctx.engine}`);
      // D2
      const command = `bun test src/sim/${tag.toLowerCase()}.test.ts`;
      const d2 = await write(ctx.engine, { id: `${tag}-E4`, title: `${tag} measure in the test universe`, dispatchKind: 'measure', proof: { universe: 'test', command } });
      if (d2) return fail('d2-refused', `seed ${seed} ${ctx.engine}: «${d2}»`);
      const stored = listChecklist(V).items.find((i) => i.id === `${tag}-E4`)?.doneProof;
      if (stored?.universe !== 'test' || stored.command !== command) return fail('d2-proof', `seed ${seed} ${ctx.engine}: ${JSON.stringify(stored)}`);
      // D3 — the shipped policy plus one expired row for this seed's cell (the same checker the door calls)
      const shipped = loadPrinciplesPolicy();
      const now = new Date(); const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
      const expired = { ...shipped, exceptions: [...shipped.exceptions, { rule: 'live-wait-done', subject: `${tag}-OLD`, reason: 'sim expired', expires: yesterday }] };
      const d3 = lintPrinciples('cell-door', { subject: 'cell', id: `${tag}-OLD`, dispatchKind: 'measure' }, expired, { now });
      if (d3.length !== 1 || d3[0]!.level !== 'refuse' || !d3[0]!.message.includes(`예외 만료 ${yesterday}`)) return fail('d3-expired', `seed ${seed} ${ctx.engine}: ${JSON.stringify(d3)}`);
      // D4 — the real pre-impl handlers on the live board ports
      const parent = `${tag}-PARENT`;
      addItem(V, { id: parent, title: `${tag} parent`, doneCriterion: 'focused exit 0' });
      const h = createDevReviewHandlers({ ports: liveDevReviewPorts(V, { write: true, policy: review.policy }), policy: review.policy });
      const edge = `엣지(FU): ${tag} 화면 문구`;
      const split = await h['dev-review-split']!({ input: { cell: parent, requirements: [{ id: 'R1', text: `${parent} must`, classification: 'must' }, { id: 'E1', text: edge, classification: 'edge' }] }, outputs: {} } as never);
      await h['dev-review-record-split']!({ input: {}, outputs: { 'core-edge': { result: (split as { result: unknown }).result } } } as never);
      // a generator that still tried an edge FU cell meets the door (origin edge-fu → no-edge-fu refuses)
      let door = '';
      try { addItem(V, { id: `${parent}-FU-0A1B2C3D`, title: `${parent} — ${edge}`, origin: { by: 'generator', generator: 'dev-review', purpose: 'edge-fu' } }); } catch (e) { door = e instanceof Error ? e.message : String(e); }
      if (!door.includes('principles-lint no-edge-fu')) return fail('d4-door', `seed ${seed} ${ctx.engine}: «${door}»`);
      const board = listChecklist(V).items;
      const fus = board.filter((i) => i.id.startsWith(`${parent}-FU`)).map((i) => i.id);
      if (fus.length) return fail('d4-fu-cell', `seed ${seed} ${ctx.engine}: ${fus.join(',')}`);
      const lines = (board.find((i) => i.id === parent)?.evidence ?? '').split('\n').filter((l) => l.includes(edge));
      if (lines.length !== 0) return fail('d4-edge-line', `seed ${seed} ${ctx.engine}: ${JSON.stringify(board.find((i) => i.id === parent)?.evidence)} (want none — pre-impl writes nothing)`);
      // D5 — new cell without proof refused · existing cell (written before the door: no writer declared) set → warning
      const d5add = await write(ctx.engine, { id: `${tag}-NOPROOF`, title: `${tag} no proof` });
      if (!d5add.includes('principles-lint done-proof-required @cell-add')) return fail('d5-add-not-refused', `seed ${seed} ${ctx.engine}: «${d5add}»`);
      const legacy = `${tag}-LEGACY`;
      addItem(V, { id: legacy, title: `${tag} legacy cell` });
      const row = shipped.exceptions.find((e) => e.rule === 'done-proof-required' && e.subject === '*' && e.stage === 'cell-set');
      if (!row) return fail('d5-row-missing', 'principles-lint.yaml has no «기존 칸 doneProof 이관» row');
      const inWindow = row.expires >= now.toISOString().slice(0, 10);
      const d5set = await setDone(ctx.engine, legacy, `focused exit 0 · ${tag}`);
      const warnedLine = d5set.warned.some((l) => l.includes('principles-lint done-proof-required @cell-set'));
      if (inWindow ? (d5set.refused !== '' || !warnedLine) : !d5set.refused.includes('done-proof-required')) return fail('d5-set', `seed ${seed} ${ctx.engine}: in-window ${inWindow} refused «${d5set.refused}» warned ${warnedLine}`);
      if (inWindow && listChecklist(V).items.find((i) => i.id === legacy)?.doneCriterion !== `focused exit 0 · ${tag}`) return fail('d5-set-not-written', `seed ${seed} ${ctx.engine}`);
      rows.push({ seed, engine: ctx.engine, d1: 'refused', d2: stored.universe, d3: d3[0]!.level, d4: { fuCells: 0, edgeLines: lines.length, doorRefused: 1 }, d5: { add: 'refused', set: inWindow ? 'warned' : 'refused' } });
      resetElanousConfigDir();
    }
  } finally { resetElanousConfigDir(); if (prev) setElanousConfigDir(prev, 'programmatic'); }
  ctx.recorder.event('principles-door', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRINCIPLES-DOOR',
  title: 'cell door = one principles checker: live-wait add refused · synthetic E4 add stored · expired exception refused · a generator edge FU refused at the door · pre-impl writes no cell and no line · a new cell without doneProof refused · an existing cell set warns (time-boxed row)',
  run,
}];
