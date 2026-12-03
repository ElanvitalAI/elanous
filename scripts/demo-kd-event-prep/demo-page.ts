#!/usr/bin/env bun
// KD-ELAN-DEMO-SCENARIO — one static page for a finished run: what the organ did (timeline from events.jsonl), which node
// kinds and brains ran, and every artifact. Pure read of the run folder; writes <site>/index.html that links ./run/…
//   bun scripts/demo-kd-event-prep/demo-page.ts <runDir> <siteDir>      (copy the run folder to <siteDir>/run first)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [runDir, siteDir] = process.argv.slice(2);
if (!runDir || !siteDir) { console.error('usage: demo-page.ts <runDir> <siteDir>'); process.exit(2); }
type Ev = { seq: number; t: number; kind: string; elanName?: string; deptKo?: string; node?: string; note: string; artifact?: string; preview?: string };
const events = readFileSync(join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Ev);
const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<string, any>;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/gu, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const rel = (p?: string | null) => (p ? `run/${String(p).replace(`${runDir}/`, '')}` : '');
const has = (p?: string | null) => !!p && existsSync(String(p).startsWith('/') ? String(p) : join(runDir, String(p)));
const COLORS: Record<string, string> = { 'MICE Elan': '#5b5bd6', 'Design Elan': '#b4387a', 'Admin Elan': '#b8862b', 'Promo Elan': '#0fa3a3', 'Captain Elan': '#1d2751' };
const KEEP = new Set(['organ.formed', 'captain.elected', 'member.joined', 'captain.assign', 'node.started', 'node.finished', 'handoff', 'artifact.produced', 'human.needed', 'human.replied',
  'need', 'captain.conflict-detected', 'captain.conflict-resolved', 'verify', 'organ.dissolved', 'memory.saved', 'run.finished']);
const rows = events.filter((e) => KEEP.has(e.kind) || (e.kind === 'signal' && /thinking|brain .* failed|skip/u.test(e.note)));
const a = run.artifacts ?? {};
const k = run.nodeKinds ?? {};
const badge = (o: Record<string, number> = {}) => Object.entries(o).map(([n, c]) => `<span class="b">${esc(n)} ×${c}</span>`).join(' ');
const card = (title: string, body: string) => `<section class="card"><h3>${esc(title)}</h3>${body}</section>`;
const img = (p?: string | null) => (has(p) ? `<a href="${esc(rel(p))}"><img src="${esc(rel(p))}" alt=""></a>` : '<p class="na">not produced</p>');
const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Elan organ demo — Event prep in one go</title>
<style>body{margin:0;font:15px/1.55 system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;background:#fbfbfd;color:#1d2751}header{padding:26px 32px;background:#1d2751;color:#fff}header h1{margin:0 0 6px;font-size:24px}header p{margin:2px 0;opacity:.9}
main{padding:20px 32px;display:grid;gap:18px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(380px,1fr));gap:16px}.card{background:#fff;border:1px solid #e3e6ee;border-radius:10px;padding:14px 16px}.card h3{margin:0 0 8px;font-size:16px}
.card img,.card video{width:100%;border-radius:8px}.b{display:inline-block;background:#eef0f6;border-radius:6px;padding:2px 8px;margin:2px;font-size:13px}.na{color:#8a90a0}
table{border-collapse:collapse;width:100%;font-size:13px}td{border-bottom:1px solid #eef0f4;padding:4px 6px;vertical-align:top}td.t{color:#8a90a0;white-space:nowrap}td.w{white-space:nowrap;font-weight:600}.k{font-family:ui-monospace,monospace;font-size:12px;color:#555}</style></head><body>
<header><h1>Elan organ demo — «Event prep in one go»</h1>
<p>경동기획 AI 수업(2027-01-04) 강사 시연 · 가상 RFP(누리온 홈테크 · 2027 스마트홈 리빙페어) · 실제 런 ${esc(run.graphRunId)} · ${esc(run.status)} · ${esc(run.seconds)}초 · Higgsfield ${esc(run.credits)} credits</p>
<p>캡틴 엘란이 부서마다 엘란 하나(마이스 · 디자인 · 행정 · 홍보)에게 일을 나누고, 결과를 «제안 패키지»로 묶어 RFP 와 대조한 뒤 공유하고 해산합니다.</p></header>
<main>
<div class="grid">
${card('Node kinds (graph runner v2)', `<p>${badge(k.steps)}</p><p class="k">runner kinds ${badge(k.runnerKinds)}<br>recipes ${badge(k.recipes)}<br>fan-out ${k.fanOuts ?? 0} · join ${k.joins ?? 0}</p>`)}
${card('Brains each Elan actually used (Elanous brain layer · ACP)', `<table>${Object.entries(run.brainsUsed ?? {}).map(([e, v]) => `<tr><td class="w">${esc(e)}</td><td class="k">${(v as string[]).map(esc).join('<br>')}</td></tr>`).join('')}</table>`)}
${card('What is not real yet (hints[] · cells)', `<ul>${(run.hints ?? []).map((h: string) => `<li>${esc(h)}</li>`).join('')}</ul>${(run.needs ?? []).length ? `<p><b>needs</b></p><ul>${run.needs.map((n: string) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`)}
</div>
<div class="grid">
${card('Promo video (Higgsfield · HyperFrames · Epidemic)', has(a.promo) ? `<video src="${esc(rel(a.promo))}" controls></video>${has(a.promoVertical) ? `<p><a href="${esc(rel(a.promoVertical))}">9:16 cut</a></p>` : ''}` : '<p class="na">not produced</p>')}
${card('Booth concept (디자인 · gpt_image_2)', img(a.boothV1))}
${card('Partial edit after the person\'s request (디자인)', img(a.boothV2))}
${card('3D mock-up (디자인 · three.js)', `${img(a.shot3d)}${has(a.app3d) ? `<p><a href="${esc(rel(a.app3d))}">Open the 3D app</a></p>` : ''}`)}
${card('Requirements · proposal (마이스)', `<p><a href="${esc(rel(a.requirements))}">requirements.md</a> · <a href="${esc(rel(a.proposal))}">proposal-draft.md</a> · <a href="run/mice/grounding.json">RFP number cross-check</a></p>`)}
${card('Budget & schedule (행정 · Excel formulas)', has(a.workbook) ? `<p><a href="${esc(rel(a.workbook))}">budget-schedule.xlsx</a> · <a href="${esc(rel(a.workbookPreview))}">formula preview</a></p>` : '<p class="na">not produced</p>')}
${card('Proposal package (캡틴)', `<p><a href="run/package/index.html">package/index.html</a> · <a href="${esc(rel(a.checks))}">checks.json</a> · <a href="run/package/cover-note.txt">cover note</a> · <a href="run/package/lessons.md">lessons</a></p>`)}
${card('Event logs', '<p><a href="run/events.jsonl">events.jsonl</a> (kd-event-prep.events/1) · <a href="run/organ-events.jsonl">organ-events.jsonl</a> (elanous/organ-event@1) · <a href="run/run.json">run.json</a></p>')}
</div>
${card(`Timeline (${rows.length} of ${events.length} events)`, `<table>${rows.map((e) => `<tr><td class="t">${e.t.toFixed(1)}s</td><td class="w" style="color:${COLORS[e.elanName ?? ''] ?? '#333'}">${esc(e.elanName ?? '')}</td><td class="k">${esc(e.kind)}</td><td>${esc(e.node ?? '')}</td><td>${esc(e.note)}</td></tr>`).join('')}</table>`)}
</main></body></html>`;
writeFileSync(join(siteDir, 'index.html'), html);
console.log(join(siteDir, 'index.html'));
