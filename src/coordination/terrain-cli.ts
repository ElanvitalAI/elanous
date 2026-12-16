// `eln fed terrain` — the pipeline terrain map ⊕ the stage pressure (COORD-COUNCIL-TERRAIN-SIM C1 · C2). Read only · --write keeps
// one snapshot at <stateRoot>/cos/council/terrain.json (the council and the sim scenes read the same shape).
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { buildTerrain, loadTerrainInputs, livePressure, readLiveRows, REPO, writeTerrain } from './terrain-live.js';

export async function runFedTerrainCli(opts: { json?: boolean; write?: boolean; static?: boolean }): Promise<number> {
  const stateRoot = elanousStateRoot();
  const now = new Date();
  const live = opts.static ? null : readLiveRows(stateRoot);
  const inp = loadTerrainInputs(REPO, live);
  const terrain = buildTerrain(inp, now);
  let pressure = null;
  if (live) {
    const { liveActive, standingTargets } = await import('../kit/op-phase/live.js');
    const standing = standingTargets();
    // read only: never write the expiry row (write: false) · a phase value only when a desired row is in force (else null → standing)
    let phase: number | null = null;
    try { const { active } = liveActive(stateRoot, now.getTime(), { write: false }); phase = active.desiredId && !active.toExpire ? active.targets.landsPerHour : null; } catch { phase = null; }
    pressure = livePressure(terrain, inp, live, { phase, standing: standing.landsPerHour }, now);
  }
  const doc = { ...terrain, pressure };
  if (opts.write) process.stderr.write(`terrain → ${writeTerrain(stateRoot, doc)}\n`);
  if (opts.json) { process.stdout.write(`${JSON.stringify(doc, null, 1)}\n`); return 0; }
  const c = terrain.counts;
  const out = [`지형도 · 단계 ${c.stages} · 빨강 ${c.redStages} (측정 불가 ${c.unmeasuredStages} · 주인 없음 ${c.noOwnerStages} · 문 없음 ${c.noDoorStages}) · 고아 신호 ${c.orphanSignals}`, terrain.line];
  for (const s of terrain.stages) for (const r of s.reds) out.push(`  🔴 ${s.id} ${r.kind} — ${r.why}`);
  for (const o of terrain.orphans) out.push(`  ◌ ${o.signal} — ${o.why}`);
  if (pressure) {
    out.push(`압력 · 목표 ${pressure.target.landsPerHour}/h (${pressure.target.source})`);
    for (const r of pressure.rows) out.push(`  ${r.state === 'short' ? '🔴' : r.state === 'blind' ? '⚪' : '🟢'} ${r.stage}→${r.owner ?? '?'} · need ${r.needPerH}/h · ${r.why}`);
    out.push(pressure.first ? `첫 부족 = ${pressure.first.stage} → ${pressure.first.owner} · 문 ${pressure.first.door ?? '-'}${pressure.first.supplier ? ` · 공급 ${pressure.first.supplier}` : ''} · 기한 ${pressure.first.due}` : '첫 부족 없음');
  }
  process.stdout.write(`${out.join('\n')}\n`);
  return 0;
}
