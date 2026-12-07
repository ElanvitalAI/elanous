#!/usr/bin/env bun
// KD-ELAN-DEMO-SCENARIO — the CODE nodes of graphs/demo/kd-event-prep/kd-event-prep.yaml (`cmd:` recipes · deterministic, no model).
//   bun scripts/demo-kd-event-prep/code-steps.ts <step>     (the graph runner runs it with ELANOUS_GRAPH_CONTEXT = this visit's context)
// Steps: rfp-crosscheck · workbook-write · booth-3d-render · package-build · publish.
// Each step reads and writes files in the run folder (context.input.out) — the same truth the Elans (LLM nodes) read — appends
// what it produced to <out>/code-events.jsonl (the door turns those lines into artifact events) and prints one JSON outcome line.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Check, Layout, LineItem, Milestone, Requirements } from './handlers.js';

type CodeInput = { out?: string; fixtures?: boolean; replay?: string; rfp?: string; publish?: string; slug?: string };

export async function runKdCodeStep(step: string, input: CodeInput = {}) {
  const out = input.out;
  if (!out) return { outcome: 'fail', reason: 'Missing run folder (input.out)' };
  const H = await import('./handlers.js');
  const note = (e: { kind: 'artifact' | 'signal' | 'need'; artifact?: string; preview?: string; note: string }) =>
    appendFileSync(join(out, 'code-events.jsonl'), `${JSON.stringify({ node: step, at: new Date().toISOString(), ...e })}\n`);
  const J = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
  const done = (outcome: string, extra: Record<string, unknown> = {}) => ({ ...extra, outcome });

  if (step === 'rfp-crosscheck') {
    // every number the MICE Elan's table claims must appear in the RFP text
    const req = J<Requirements>(join(out, 'mice', 'requirements.json'));
    const rfp = readFileSync(input.rfp ?? H.DEFAULT_RFP, 'utf8');
    const g = H.groundRequirements(req, rfp);
    writeFileSync(join(out, 'mice', 'grounding.json'), `${JSON.stringify(g, null, 2)}\n`);
    const miss = g.filter((x) => !x.found);
    note({ kind: 'artifact', artifact: join(out, 'mice', 'grounding.json'), note: `RFP number cross-check ${g.length - miss.length}/${g.length}${miss.length ? ` — not in the RFP text: ${miss.map((m) => m.field).join(', ')}` : ''}` });
    return done(miss.length ? 'fail' : 'ok', { found: g.length - miss.length, of: g.length, missing: miss.map((m) => m.field) });
  }
  if (step === 'workbook-write') {
    const req = J<Requirements>(join(out, 'mice', 'requirements.json'));
    const plan = J<{ items: LineItem[]; milestones: Milestone[]; contingencyPct: number }>(join(out, 'admin', 'budget-plan.json'));
    const sheet = await H.writeWorkbook(join(out, 'admin', 'budget-schedule.xlsx'), req, plan.items, plan.milestones, plan.contingencyPct);
    writeFileSync(join(out, 'admin', 'sheet.json'), `${JSON.stringify(sheet, null, 2)}\n`);
    note({ kind: 'artifact', artifact: sheet.file, preview: sheet.preview, note: `workbook · ${plan.items.length} lines · ${sheet.formulas} formulas (XLOOKUP · SUMIFS · WORKDAY · IF) · total ${sheet.total.toLocaleString('en-US')} KRW ${sheet.withinBudget ? '≤' : '>'} budget` });
    return done('ok', { total: sheet.total, withinBudget: sheet.withinBudget, formulas: sheet.formulas });
  }
  if (step === 'booth-3d-render') {
    const req = J<Requirements>(join(out, 'mice', 'requirements.json'));
    const d = join(out, 'design', 'booth-3d'); mkdirSync(d, { recursive: true });
    const { layout } = J<{ layout: Layout }>(join(d, 'layout.json'));
    const wall = [join(out, 'design', 'booth-v2.png'), join(out, 'design', 'booth-v1.png')].find((p) => existsSync(p)) ?? null;
    if (wall) copyFileSync(wall, join(d, 'wall.png'));
    writeFileSync(join(d, 'index.html'), H.boothHtml(layout, req, wall ? 'wall.png' : null));
    note({ kind: 'artifact', artifact: join(d, 'index.html'), note: `three.js booth app · ${layout.widthM}×${layout.depthM} m · ${layout.zones.length} zones` });
    const recorded = input.fixtures && input.replay ? join(input.replay, 'design', 'booth-3d', 'booth-3d.png') : '';
    const err = recorded && existsSync(recorded) ? (copyFileSync(recorded, join(d, 'booth-3d.png')), null) : await H.screenshot(join(d, 'index.html'), join(d, 'booth-3d.png'));
    if (err) { note({ kind: 'need', note: err }); return done('ok', { screenshot: null, need: err }); }
    note({ kind: 'artifact', artifact: join(d, 'booth-3d.png'), note: '3D mock-up screenshot' });
    return done('ok', { app: join(d, 'index.html'), screenshot: join(d, 'booth-3d.png') });
  }
  if (step === 'package-build') {
    const bag = H.loadBag({ input: { out }, outDir: out, log: undefined as never, rfpText: '', rfpPath: '', credits: 0, needs: [], hints: [], laneOf: () => 'captain', brainsUsed: {} });
    const doc = J<{ checks: Check[]; resolutions: Array<{ check: string; choice: string; why: string }> }>(join(out, 'package', 'checks.json'));
    const cover = existsSync(join(out, 'package', 'cover-note.txt')) ? readFileSync(join(out, 'package', 'cover-note.txt'), 'utf8').trim() : '';
    writeFileSync(join(out, 'package', 'index.html'), H.packageIndex(bag, doc.checks, cover));
    note({ kind: 'artifact', artifact: join(out, 'package', 'index.html'), note: 'proposal package (index.html) — requirements · proposal · booth images · 3D · workbook · promo · RFP check table' });
    return done('ok', { package: join(out, 'package', 'index.html') });
  }
  if (step === 'remember-lessons') {
    const bag = H.loadBag({ input: { out }, outDir: out, log: undefined as never, rfpText: '', rfpPath: '', credits: 0, needs: [], hints: [], laneOf: () => 'captain', brainsUsed: {} });
    const doc = J<{ checks: Check[]; resolutions: Array<{ check: string; choice: string; why: string }> }>(join(out, 'package', 'checks.json'));
    const lessons = [`# Lessons — ${bag.req?.event ?? ''} (${new Date().toISOString().slice(0, 10)})`, '',
      `- Checks: ${doc.checks.filter((c) => c.ok === true).length} pass · ${doc.checks.filter((c) => c.ok === false).length} fail`,
      ...doc.checks.filter((c) => c.ok === false).map((c) => `- Fix next time: ${c.area} — ${c.observed} vs ${c.expected}`),
      ...doc.resolutions.map((r) => `- Captain decided ${r.check} → ${r.choice}: ${r.why}`), ''].join('\n');
    writeFileSync(join(out, 'package', 'lessons.md'), lessons);
    const path = join(out, 'package', 'lessons.md');
    note({ kind: 'artifact', artifact: path, note: 'Saved the package checks and lessons' });
    return done('ok', { lessons: path });
  }
  if (step === 'publish') {
    const target = input.publish;
    if (!target?.startsWith('ssh:') || input.fixtures) { note({ kind: 'need', note: target ? 'replay: publish skipped' : 'no share target (--publish ssh:<host>) — package kept locally' }); return done('ok', { shared: null }); }
    const host = target!.slice(4); const slug = input.slug ?? 'kd-elan-demo-run'; const remote = `elanous-hq/tmp/${slug}`;
    const sync = await H.run('rsync', ['-a', '--delete', '--exclude', '.chrome-profile', '--exclude', 'promo/work', `${out}/`, `${host}:${remote}/`], { timeoutMs: 300_000 });
    const pub = sync.code === 0 ? await H.run('ssh', [host, `bash -lc 'pub add ~/${remote} --slug ${slug} --copy'`], { timeoutMs: 120_000 }) : sync;
    const url = /https:\/\/\S+/u.exec(pub.stdout)?.[0];
    if (pub.code !== 0 || !url) { note({ kind: 'need', note: `publish via ${host} failed (${pub.code}): ${(pub.stderr || pub.stdout).trim().split('\n').at(-1)?.slice(0, 160) ?? ''}` }); return done('fail'); }
    const shared = `${url!.replace(/\/?$/u, '/')}package/`;
    writeFileSync(join(out, 'package', 'shared.json'), `${JSON.stringify({ url: shared, at: new Date().toISOString() }, null, 2)}\n`);
    note({ kind: 'artifact', artifact: shared, note: `shared: ${shared}` });
    return done('ok', { shared, rel: relative(out, join(out, 'package')) });
  }
  return done('fail', { reason: `unknown step ${step}` });
}

if (import.meta.main) {
  const ctx = JSON.parse(readFileSync(process.env.ELANOUS_GRAPH_CONTEXT ?? '', 'utf8')) as { input?: CodeInput };
  console.log(JSON.stringify(await runKdCodeStep(process.argv[2] ?? '', ctx.input)));
}
