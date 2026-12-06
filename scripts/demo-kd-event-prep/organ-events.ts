// KD-ELAN-DEMO-SCENARIO — the run log (events.jsonl · kd-event-prep.events/1) as `elanous/organ-event@1` lines, the contract the
// swarm visual replays (seat-state plan «elan-swarm-visual» §2: { v:1, seq, at, organ, gen, type, say? } ⊕ per-type fields).
// Pure: the whole list in → the whole list out (the door rewrites organ-events.jsonl after every event, so a live viewer and a
// recording read the same file). `say` is a rule sentence built from event values only (numbers never come from a model).
import type { KdEvent } from './handlers.js';

export const ORGAN_EVENT_API = 'elanous/organ-event@1';
export interface OrganEventLine { v: 1; seq: number; at: string; organ: string; gen: number; type: string; say?: string; [k: string]: unknown }

export const DEPTS: Readonly<Record<string, { label: string; color: string; elan: string; name: string }>> = {
  captain: { label: '총괄 (캡틴)', color: '#1d2751', elan: 'elan-captain', name: 'Captain Elan' },
  mice: { label: '마이스사업본부', color: '#5b5bd6', elan: 'elan-mice', name: 'MICE Elan' },
  design: { label: '디자인사업본부', color: '#b4387a', elan: 'elan-design', name: 'Design Elan' },
  admin: { label: '행정', color: '#b8862b', elan: 'elan-admin', name: 'Admin Elan' },
  promo: { label: '홍보 (공통)', color: '#0fa3a3', elan: 'elan-promo', name: 'Promo Elan' },
};
const deptOfElan = (elan?: string): string | undefined => Object.entries(DEPTS).find(([, d]) => d.elan === elan)?.[0];
const KIND_OF = (path: string): string => (/\.mp4$/iu.test(path) ? 'video' : /\.(png|jpe?g|webp)$/iu.test(path) ? 'image' : /\.xlsx$/iu.test(path) ? 'sheet'
  : /index\.html$/iu.test(path) && /booth-3d/u.test(path) ? '3d' : /\.html$/iu.test(path) ? 'page' : /\.mp3$/iu.test(path) ? 'audio' : 'doc');

/** tool = the step class badge (llm · llm+tool · code · human · judge · llm-decision) · kind = the runner node kind · verb = TA verb. */
export interface GraphNodeMeta { id: string; label: string; dept: string; tool?: string; kind?: string; verb?: string; deps: string[] }

export function toOrganEvents(events: readonly KdEvent[], meta: { organ: string; gen: number; goal: string; project: string; title: string; nodes: readonly GraphNodeMeta[] }): OrganEventLine[] {
  const out: OrganEventLine[] = [];
  const push = (e: KdEvent, type: string, fields: Record<string, unknown>, say?: string) =>
    out.push({ v: 1, seq: out.length + 1, at: e.at, organ: meta.organ, gen: meta.gen, type, ...(say ? { say } : {}), ...fields });
  const artifactIds = new Map<string, number>();
  let artifacts = 0;
  let showcased = false;
  // Nodes finished ok so far — a wait is only written for what is still to come (ELAN-STAGE-UX §8a).
  const finished = new Set<string>();
  const deptOfNode = (node: string): string | undefined => meta.nodes.find((n) => n.id === node)?.dept;
  for (const e of events) {
    const dept = deptOfElan(e.elan);
    const d = e.data as Record<string, unknown> | undefined;
    switch (e.kind) {
      case 'run.started':
        push(e, 'goal.received', { goal: meta.goal, project: meta.project, by: 'instructor', files: e.artifact ? [e.artifact.split('/').pop()] : [] }, '제안요청서(RFP)가 들어왔습니다.');
        break;
      case 'organ.formed':
        push(e, 'organ.formed', { title: meta.title, depts: Object.fromEntries(Object.entries(DEPTS).map(([id, x]) => [id, { label: x.label, color: x.color, elan: x.elan }])), nodes: meta.nodes },
          `부서마다 엘란 하나씩, 그리고 총괄 엘란이 모여 «기관»이 됩니다 (${meta.nodes.length}개 작업).`);
        break;
      case 'captain.elected':
        push(e, 'member.joined', { member: { id: 'elan-captain', name: 'Captain Elan', role: 'captain' } });
        push(e, 'captain.elected', { member: 'elan-captain', why: e.note }, '가운데 총괄 엘란이 캡틴입니다.');
        break;
      case 'member.joined':
        push(e, 'member.joined', { member: { id: e.elan, name: e.elanName, role: 'dept', dept } }, `${e.deptKo} 엘란이 합류했습니다.`);
        break;
      case 'captain.assign': {
        const units = (d?.units as string[] | undefined) ?? [];
        const to = e.to?.elan ?? 'elan-captain';
        push(e, 'assign', { from: 'elan-captain', to, tasks: units, text: e.note }, to === 'elan-captain' ? undefined : `캡틴이 ${DEPTS[deptOfElan(to) ?? 'captain']!.label}에 일을 나눕니다: ${units.join(', ')}`);
        // The Elan's units that need another Elan's node first: one wait line per Elan waited on (from = the waiting Elan ·
        // to = the Elan it waits on · on = those nodes) — the stage draws it dashed until they are done or handed over.
        const waits = new Map<string, { on: string[]; nodes: string[] }>();
        for (const u of units) {
          for (const dep of meta.nodes.find((n) => n.id === u)?.deps ?? []) {
            const other = DEPTS[deptOfNode(dep) ?? '']?.elan;
            if (!other || other === to || finished.has(dep)) continue;
            const w = waits.get(other) ?? { on: [], nodes: [] };
            if (!w.on.includes(dep)) w.on.push(dep);
            if (!w.nodes.includes(u)) w.nodes.push(u);
            waits.set(other, w);
          }
        }
        for (const [other, w] of waits) {
          push(e, 'signal.sent', { from: to, to: other, kind: 'wait', nodes: w.nodes, on: w.on, text: `${w.nodes.join(', ')} waits on ${w.on.join(', ')}` },
            `${DEPTS[deptOfElan(to) ?? 'captain']!.label}은(는) ${DEPTS[deptOfElan(other) ?? 'captain']!.label}의 ${w.on.join(', ')}을(를) 기다립니다.`);
        }
        break;
      }
      case 'node.started':
        push(e, 'node.started', { node: e.node, dept, note: e.need }, e.need ? `${e.elanName} — ${e.need}` : undefined);
        break;
      case 'node.finished':
        if (d?.outcome === 'ok' && e.node) finished.add(e.node);
        push(e, (d?.outcome === 'ok' ? 'node.done' : 'node.failed'), { node: e.node, dept, note: e.note });
        break;
      case 'signal':
        if (/thinking/u.test(e.note) || /^\[\d+s\]/u.test(e.note)) push(e, 'node.progress', { node: e.node, dept, note: e.note.replace(/^\[\d+s\]\s*/u, '') });
        else push(e, 'signal.sent', { from: e.elan, to: 'organ', text: e.note });
        break;
      case 'handoff':
        // fromNode = the sender's node the item comes out of (the stage clears exactly that dependency of a wait · §8a).
        push(e, 'handoff', { from: e.from?.elan, to: e.to?.elan, text: e.note, ...(e.artifact ? { artifact: e.artifact } : {}), node: e.to?.node, ...(e.from?.node ? { fromNode: e.from.node } : {}) }, `${DEPTS[deptOfElan(e.from?.elan) ?? 'captain']!.label} → ${DEPTS[deptOfElan(e.to?.elan) ?? 'captain']!.label}: ${e.note}`);
        break;
      case 'artifact.produced': {
        const path = e.artifact ?? '';
        if (!path || /^https?:/u.test(path)) break;
        const v = (artifactIds.get(e.node ?? path) ?? 0) + 1; artifactIds.set(e.node ?? path, v); artifacts++;
        const kind = KIND_OF(path);
        const showcase = !showcased && kind === 'video' && /16x9/u.test(path);
        if (showcase) showcased = true;
        push(e, 'artifact.produced', { node: e.node, dept, artifact: { id: path, kind, title: e.note.split(' — ')[0]!.split(' · ')[0]!, sub: e.note, ...(e.node === 'booth-image-edit' ? { version: 2 } : {}),
          ...(e.preview ? { thumb: e.preview } : {}), url: path }, ...(showcase ? { showcase: true } : {}) },
        showcase ? '홍보 엘란이 만든 홍보 영상입니다.' : undefined);
        break;
      }
      case 'need':
        push(e, 'signal.sent', { from: e.elan, to: 'elan-captain', kind: 'need', text: e.note }, `${e.elanName}: 사람이나 도구가 필요합니다 — ${e.note}`);
        break;
      case 'human.needed':
        push(e, 'human.needed', { node: e.node, dept, ask: e.note, who: 'instructor', ...(e.preview ? { thumb: e.preview } : {}) }, '여기서 사람이 들어옵니다 — 어느 부분을 고칠까요?');
        break;
      case 'human.replied':
        push(e, 'human.replied', { node: e.node, dept, text: e.note, who: (d as { by?: string } | undefined)?.by ?? 'instructor' }, `사람의 요청: ${e.note}`);
        break;
      case 'credits':
        push(e, 'node.progress', { node: e.node, dept, note: e.note });
        break;
      case 'captain.aggregate': {
        const parts = Object.values((d ?? {}) as Record<string, string[]>).flat();
        push(e, 'aggregate', { into: { id: 'package/index.html', title: '제안 패키지', sub: '요구사항 · 기획서 · 부스 이미지 · 3D · 예산·일정 · 홍보 영상 · 검증표' }, parts }, '캡틴이 결과물을 하나의 «제안 패키지»로 묶습니다.');
        break;
      }
      case 'captain.consistency-check': {
        const c = d as { id: string; area: string; ok: boolean | null; expected: string; observed: string };
        push(e, 'consistency-check', { checks: [{ id: c.id, label: c.area, ok: c.ok, detail: `${c.expected} · ${c.observed}` }] });
        break;
      }
      case 'captain.conflict-detected':
        push(e, 'signal.sent', { from: 'elan-captain', to: 'organ', kind: 'fix', text: e.note }, `불일치: ${e.note}`);
        break;
      case 'captain.conflict-resolved': {
        const r = d as { check: string; choice: string; why: string };
        push(e, 'conflict-resolved', { check: r.check, text: `${r.choice} — ${r.why}` }, `캡틴 결정: ${r.why}`);
        break;
      }
      case 'verify':
        push(e, 'node.progress', { node: 'aggregate', dept: 'captain', note: e.note }, `확인 끝 — ${e.note.replace('package checked: ', '')}`);
        break;
      case 'organ.dissolved':
        push(e, 'organ.dissolved', { reason: e.note }, '일이 끝나면 팀은 흩어집니다.');
        break;
      case 'memory.saved': {
        const n = d as { taskElans?: number; resplits?: number; reelections?: number } | undefined;
        push(e, 'memory.saved', { lesson: e.note, stats: { elans: (n?.taskElans ?? 0) + 1, artifacts, humanTouches: 0, selfFixes: (n?.resplits ?? 0) + (n?.reelections ?? 0) } }, '흩어져도 배운 것은 남습니다.');
        break;
      }
      default: break;
    }
    // Shared out: from = the Elan that shared (only when the event names it — never a guessed sharer) · to = the whole organ
    // (the stage draws radial lines from it · §8a).
    const sharer = e.elan ? { from: e.elan, to: 'organ' } : {};
    if (e.kind === 'artifact.produced' && e.artifact && /^https?:/u.test(e.artifact)) push(e, 'shared', { ...sharer, target: e.artifact, text: e.note }, '제안 패키지를 공유했습니다.');
    if (e.kind === 'artifact.produced' && e.node === 'share-remember' && typeof (e.data as { url?: string } | undefined)?.url === 'string') push(e, 'shared', { ...sharer, target: (e.data as { url: string }).url, text: e.note }, '제안 패키지를 사내 공간에 올렸습니다.');
  }
  return out;
}
