// kit/homeostasis/gate — the promotion gate and the contract report (대표 08:31 «homeostasis 섹션 없는 루프 에이전트는 승격 불가 ·
// 기존 에이전트는 보고만»). `eln loop agent <id> level live` refuses an agent without a valid homeostasis block; agents already
// live are only listed here (never broken). The report also says: a duty without a recipe · a playbook that does not parse ·
// two deputies declared (E9 — the first holds the lease) · an agent and its deputy on the same brain family (대표 08:34 diversity) ·
// no wake trigger.
//
// 세 얼굴: 관측 = `eln loop homeostasis gate [<id>]` rows / 판단 근거 = spec.ts ⊕ playbook.ts parsers / 수복과 인계 = the row names
//          the fix (one YAML edit) · the level door refuses with the same line.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadAgentHomeostasis, readKitPolicyRaw, parseKitPolicy, homeostasisPolicyPath } from './spec.js';
import { parsePlaybook } from './playbook.js';

const REPO = resolve(import.meta.dir, '../../..');
export interface GateRow { readonly id: string; readonly adopted: boolean; readonly ok: boolean; readonly errors: readonly string[]; readonly warnings: readonly string[] }

export function gateRow(id: string, repo = REPO): GateRow {
  const r = loadAgentHomeostasis(id, { repo });
  if (!r.adopted) return { id, adopted: false, ok: false, errors: r.errors, warnings: ['no homeostasis: block — liveness only, no duty SLA (promotion to live is refused)'] };
  const errors = [...r.errors, ...(r.spec?.configErrors ?? [])];
  const warnings = [...r.warnings];
  const spec = r.spec;
  if (spec) {
    for (const d of spec.duties) {
      if (d.playbook) { const t = existsSync(join(repo, d.playbook)) ? readFileSync(join(repo, d.playbook), 'utf8') : null; const p = t === null ? null : parsePlaybook(t); if (!p?.pb) errors.push(`duty ${d.id}: playbook ${d.playbook} ${p ? p.errors[0] : 'missing'} (E8 — the deputy would fall back to the kit default)`); else if (p.pb.duty !== d.id) errors.push(`duty ${d.id}: playbook ${d.playbook} serves duty ${p.pb.duty}`); }
      if (d.recipe) { const kh = join(repo, 'graphs', 'loop-agents', id, 'knowhow.md'); if (!existsSync(kh) || !readFileSync(kh, 'utf8').includes(`## ${d.recipe}`)) warnings.push(`duty ${d.id}: recipe ${d.recipe} not in graphs/loop-agents/${id}/knowhow.md`); }
    }
    if (spec.deputy) {
      const dep = loadAgentHomeostasis(spec.deputy, { repo });
      let warnDiv = true; try { warnDiv = parseKitPolicy(readKitPolicyRaw(homeostasisPolicyPath(repo))).policy?.diversity.warnSharedBrainFamily ?? true; } catch { /* default on */ }
      if (!existsSync(join(repo, 'graphs', 'loop-agents', spec.deputy, 'agent.yaml'))) errors.push(`deputy ${spec.deputy}: no such loop agent`);
      else if (warnDiv && (!spec.brainFamily || !dep.spec?.brainFamily)) warnings.push(`brain diversity unknown — declare homeostasis.brain_family on ${id} and ${spec.deputy}`);
      else if (warnDiv && spec.brainFamily === dep.spec?.brainFamily) warnings.push(`${id} and its deputy ${spec.deputy} share brain family ${spec.brainFamily} — one provider outage takes both`);
    }
  }
  return { id, adopted: true, ok: !!spec && errors.length === 0, errors, warnings };
}

export function gateRows(repo = REPO): GateRow[] {
  const root = join(repo, 'graphs', 'loop-agents');
  return readdirSync(root).filter(n => /^[a-z]/u.test(n) && existsSync(join(root, n, 'agent.yaml'))).sort().map(id => gateRow(id, repo));
}

export function promotionGate(id: string, repo = REPO): { ok: boolean; why: string } {
  const g = gateRow(id, repo);
  if (!g.adopted) return { ok: false, why: 'homeostasis: 계약 없음 — duties(관측 사실 · max_lag_min) 를 agent.yaml 에 선언' };
  if (!g.ok) return { ok: false, why: `homeostasis 계약 오류 ${g.errors.length}: ${g.errors.slice(0, 2).join(' · ')}` };
  return { ok: true, why: 'homeostasis ok' };
}
