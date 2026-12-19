// ORGAN-MEMBERS-FROM-LIAISON (대표 12-19 08:3x «기관 멤버도 liaison-map 에서 생성하게 지금» · «중복된 원장은 제거 · 신호가 엇갈리게
// 만드는 것을 빼라»). No shadow mode.
// 핵심 행동: OP·TC organ 의 소속 멤버는 liaison-map `up:` 에서 생성된다 — organ.yaml 손 목록 없음 · 한 줄 바꾸면 organ 멤버·생존 집계·
//   화면이 따라감 · liaison-map 을 못 읽으면 마지막 정상 스냅숏 유지(멤버 0 아님).
// Synthetic events on a copy of the shipped ledgers (agent.yaml files · organ.yaml files · liaison-map) through the REAL loader
// (loadOrgans · parseOrganSpec) and the REAL OP organ view (collectOrganView):
//   SHIPPED    TC members = the 8 liaison children of TC (slots fill supply · board · review · gate · landing · judge · doctor · gauge)
//              · OP members = its liaison children (org-sensor = fed-auditor) · MK/UX BORROW dsp · run-doctor (not members)
//   ONE-LINE   liaison-map DSP up: TC → OP → TC loses dsp (slot supply unfilled · dropped from captain.order) · OP gains dsp · the OP
//              organ view shows a DSP chip and counts it · TC organ view (lint) agrees
//   SNAPSHOT   a good load writes the snapshot · liaison-map with actors {} → the TC members stay (source snapshot) · a read that
//              THROWS (EACCES port) → the same · no snapshot → source none ⊕ a stderr reason (never a silent 0)
//   ISOLATION  the OP view on a copied tree writes its snapshot into its own state root · the default (operator) snapshot is unchanged
//   REPAIR-OFF each repair switched off in the loader is RED here (members_from ignored → SHIPPED · snapshot read off → SNAPSHOT ·
//              unfilled-slot drop off → ONE-LINE) — mutation runs in the PR evidence log
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { repoLiaisonSource } from '../../../kit/elan-organ/liaison-members.js';
import { lintOrganRnr, shippedOrganRnrInput } from '../../../kit/elan-organ/organ-rnr-lint.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { copyTree, fail, REPO, residents, TC_CHILDREN } from './organ-members-scene-kit.js';
import { oneLine } from './organ-members-one-line.js';

function shipped(): SimWorldScenarioOutcome | null {
  const src = repoLiaisonSource(REPO, null);
  const tc = residents(REPO, 'tc', src);
  if (JSON.stringify(tc.members) !== JSON.stringify(TC_CHILDREN)) return fail('SHIPPED: TC members = its liaison children', tc.members);
  const slot = (role: string) => tc.o?.spec?.members.find(m => m.role === role)?.agent;
  if (slot('supply') !== 'dsp' || slot('gauge') !== 'bottleneck-doctor' || slot('doctor') !== 'run-doctor') return fail('SHIPPED: TC slots fill', tc.o?.spec?.members);
  if (tc.o?.spec?.members.some(m => m.kind === 'resident' && m.role !== 'convener' && !m.fromLiaison)) return fail('SHIPPED: no hand-written TC member', tc.o?.spec?.members);
  const op = residents(REPO, 'op', src);
  if (op.members.some(a => TC_CHILDREN.includes(a)) || !op.members.includes('fed-auditor')) return fail('SHIPPED: OP members = its liaison children', op.members);
  for (const id of ['mk', 'ux']) {
    const o = loadOrgans(REPO, undefined, [], src).find(x => x.name === id)!;
    const b = o.spec?.members.filter(m => m.borrowed).map(m => m.agent).sort();
    if (JSON.stringify(b) !== JSON.stringify(['dsp', 'run-doctor'])) return fail(`SHIPPED: ${id} borrows dsp · run-doctor`, o.spec?.members ?? o.errors);
  }
  const lint = lintOrganRnr(shippedOrganRnrInput(REPO));
  if (lint.length) return fail('SHIPPED: the R&R lint agrees', lint);
  return null;
}

function snapshot(ctx: SimWorldScenarioContext): SimWorldScenarioOutcome | null {
  const root = copyTree(join(ctx.universeRoot, 'snapshot'));
  const snap = join(ctx.universeRoot, 'snap-state');
  const good = residents(root, 'tc', repoLiaisonSource(root, snap));
  writeFileSync(join(root, 'graphs', 'policies', 'liaison-map.yaml'), 'actors: {}\n');
  const errs: string[] = []; const write = process.stderr.write.bind(process.stderr);
  (process.stderr as { write: unknown }).write = (c: unknown) => { errs.push(String(c)); return true; };
  let kept: ReturnType<typeof residents>; let bare: ReturnType<typeof residents>;
  let thrown: ReturnType<typeof residents>;
  try {
    kept = residents(root, 'tc', repoLiaisonSource(root, snap));
    bare = residents(root, 'tc', repoLiaisonSource(root, null));
    // r1 A: the file boundary THROWS (permission · deleted mid-read · a directory) — the snapshot still answers
    thrown = residents(root, 'tc', repoLiaisonSource(root, snap, () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); }));
  } finally { (process.stderr as { write: unknown }).write = write; }
  if (JSON.stringify(thrown.members) !== JSON.stringify(good.members) || thrown.o?.spec?.liaison?.source !== 'snapshot') return fail('SNAPSHOT: a throwing read keeps the last good members', { good: good.members, thrown: thrown.members, src: thrown.o?.spec?.liaison });
  ctx.recorder.event('snapshot', { good: good.members, kept: kept.members, keptSource: kept.o?.spec?.liaison?.source, bare: bare.members, bareSource: bare.o?.spec?.liaison?.source, errs });
  if (JSON.stringify(kept.members) !== JSON.stringify(good.members) || kept.o?.spec?.liaison?.source !== 'snapshot') return fail('SNAPSHOT: an unreadable liaison-map keeps the last good members', { good: good.members, kept: kept.members, src: kept.o?.spec?.liaison });
  if (bare.o?.spec?.liaison?.source !== 'none' || !errs.some(e => e.includes('no snapshot'))) return fail('SNAPSHOT: no snapshot = source none with a reason', { src: bare.o?.spec?.liaison, errs });
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ORGAN-MEMBERS-FROM-LIAISON',
  title: 'OP · TC organ members are generated from liaison-map up — one line moves a member, its chip and its count · an unreadable map keeps the last good snapshot',
  async run(ctx) {
    for (const step of [() => shipped(), () => oneLine(ctx), () => snapshot(ctx)]) {
      const r = step();
      if (r) return r;
    }
    return { ok: true };
  },
}];
