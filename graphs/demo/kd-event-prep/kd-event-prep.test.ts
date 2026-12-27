// KD-ELAN-DEMO-SCENARIO: the demo graph and organ parse; the shared organ engine forms on the RFP's department units,
// elects the captain and splits one Elan per department lane; the admin workbook keeps live formulas; the captain's
// cross-department checks catch a 3D footprint that disagrees with the RFP. Expectations are literals (no product constants).
import { expect, test } from 'bun:test';
import { oldFormText } from '../../../src/graph-v2/graph-document.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { decideGraphApproval, lastJsonObject, runGraph } from '../../../src/graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../src/self-implement/graph-yaml.js';
import { parseOrganSpec, organTick, emptyBoard } from '../../../src/kit/elan-organ/index.js';
import { createKdHandlers, RunLog, writeWorkbook, consistencyChecks, groundRequirements, type Bag, type Requirements } from '../../../scripts/demo-kd-event-prep/handlers.js';

import { bindKdVerbHandlers, kdVerbCodeHandlers } from '../../../scripts/demo-kd-event-prep/verb-handlers.js';

import { propHandlers } from '../../../scripts/demo-kd-event-prep/booth-prop.js';

const dir = resolve(import.meta.dir);
const graphText = oldFormText(readFileSync(join(dir, 'kd-event-prep.yaml'), 'utf8'), join(dir, 'kd-event-prep.yaml'));
const rfp = readFileSync(join(dir, 'fixtures', 'rfp-nurion-living-fair-2027.md'), 'utf8');
const req: Requirements = {
  client: '누리온 홈테크', clientEn: 'NURION HomeTech', event: '2027 스마트홈 리빙페어', eventEn: 'Smart Home Living Fair 2027', venue: '가람컨벤션센터 제2전시홀', boothNo: 'C-12',
  exhibition: { start: '2027-03-17', end: '2027-03-20' }, install: { start: '2027-03-15', end: '2027-03-16' }, proposalDue: '2027-01-22',
  budgetKrw: 120000000, vatIncluded: false, booth: { widthM: 9, depthM: 6, areaM2: 54, maxHeightM: 4.5, type: '독립부스' },
  zones: [{ name: 'AI 홈케어 체험존', minAreaM2: 18 }, { name: '상담실', sizeM: '3x3' }], brandColors: [{ name: 'Nurion Teal', hex: '#0FA3A3' }],
  keyMessage: '집이 먼저 알아채는 살림', goals: [], deliverables: [{ no: 4, name: '예산 산출 내역서(엑셀)' }], evaluation: [{ item: 'a', points: 60 }, { item: 'b', points: 40 }], constraints: [],
};

test('graph: every work node names its department need, lane and step kind; LLM · code · human · judge nodes; two fan-outs join', () => {
  const parsed = parseGraphTemplateYaml(graphText, 'kd-event-prep.yaml');
  expect(parsed.errors).toEqual([]);
  const doc = parseYaml(graphText) as { nodes: Array<{ node_id: string; kind: string; recipe: string; input?: { lane?: string; need?: string; step?: string } }> };
  const work = doc.nodes.filter((n) => n.input?.lane);
  expect(work.length).toBe(19);
  expect(work.every((n) => typeof n.input?.need === 'string' && n.input.need.length > 4)).toBe(true);
  expect([...new Set(work.map((n) => n.input!.lane))].sort()).toEqual(['admin', 'captain', 'design', 'mice', 'promo']);
  const steps = (s: string) => work.filter((n) => n.input!.step === s).map((n) => n.node_id);
  expect(steps('code')).toEqual(['watch-rfp', 'rfp-crosscheck', 'workbook-write', 'booth-3d-render', 'package-build', 'publish', 'remember-lessons']);
  expect(steps('code').every((id) => doc.nodes.some(n => n.node_id === id && (n.kind === 'subgraph' || n.recipe === `cmd:${id}`)))).toBe(true);
  expect(steps('human')).toEqual(['edit-request']);
  expect(doc.nodes.find((n) => n.node_id === 'edit-request')!.kind).toBe('hitl');
  expect(steps('judge')).toEqual(['consistency']);
  expect(doc.nodes.find((n) => n.node_id === 'consistency')!.kind).toBe('subgraph');
  const recipes = parseYaml(readFileSync(join(dir, 'recipes.yaml'), 'utf8')) as Record<string, { command?: string; approval?: string }>;
  for (const id of steps('code').filter(id => doc.nodes.some(n => n.node_id === id && n.kind === 'agent'))) {
    expect(recipes[id]!.command).toContain(`code-steps.ts" ${id}`);
  }
  expect(typeof recipes['edit-request']!.approval).toBe('string');
  const t = parsed.template!;
  expect(t.edges.find((e) => e.from === 'rfp-crosscheck')!.join).toBe('gather-1');
  expect(t.edges.find((e) => e.from === 'booth-image-edit')!.join).toBe('gather-2');
  expect(t.edges.find((e) => e.from === 'consistency')!.map).toEqual({ done: 'cover-note', rework: 'resolve-conflicts', 'needs-human': 'failed', failed: 'failed' });
});

test('organ: forms on the RFP units, captain = convener, one Elan per department lane', async () => {
  const { spec, errors } = parseOrganSpec(readFileSync(join(dir, 'organ.yaml'), 'utf8'));
  expect(errors).toEqual([]);
  const since = new Date().toISOString();
  const lanes: Record<string, string> = { 'rfp-analyze': 'mice', 'proposal-draft': 'mice', 'booth-image': 'design', 'booth-image-edit': 'design', 'booth-3d': 'design', 'budget-sheet': 'admin', 'promo-video': 'promo' }; // department units only (the captain lane is a fifth slot in a run)
  const pending = Object.entries(lanes).map(([id, lane]) => ({ id, since, files: [`lane:${lane}`] }));
  const r = await organTick(spec!, null, { pending, members: { convener: 'up' }, hands: null }, emptyBoard(), new Date());
  expect(r.moves.map((m) => m.kind).slice(0, 3)).toEqual(['convene', 'open-channel', 'elect']);
  expect(r.state.captain).toEqual({ role: 'convener', key: 'convener' });
  const splits = r.moves.filter((m) => m.kind === 'split');
  expect(splits.map((m) => [...(m.units ?? [])].sort().join(','))).toEqual(['proposal-draft,rfp-analyze', 'booth-3d,booth-image,booth-image-edit', 'budget-sheet', 'promo-video']);
  expect(r.moves.every((m) => m.shadow === false)).toBe(true);
  // all units done → the organ dissolves with a memory note
  const end = await organTick(spec!, r.state, { pending: [], members: { convener: 'up' }, hands: null }, r.board, new Date());
  expect(end.moves.some((m) => m.kind === 'dissolve')).toBe(true);
  expect(end.note?.unitsDone.length).toBe(7);
});

test('RFP grounding: the fixture carries the numbers the requirements table claims', () => {
  expect(groundRequirements(req, rfp).filter((g) => !g.found)).toEqual([]);
});

test('admin workbook: formulas kept (XLOOKUP · SUMIFS · WORKDAY · IF) and area from the RFP', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kd-wb-'));
  try {
    const sheet = await writeWorkbook(join(root, 'b.xlsx'), req, [
      { category: '디자인·시공', item: '목공 부스 시공', qty: 'area', unit: '㎡', unitPriceKrw: 900000, basis: 'x' },
      { category: '운영 인력', item: '안내 인력', qty: 8, unit: '명·일', unitPriceKrw: 250000, basis: 'x' }],
    [{ task: '제안서 작성', owner: '마이스', workdays: 5, before: 'proposal' }], 5);
    expect(sheet.areaM2).toBe(54);
    expect(sheet.subtotal).toBe(54 * 900000 + 8 * 250000);
    expect(sheet.withinBudget).toBe(true);
    const XLSX = await import('xlsx');
    const wb = XLSX.readFile(join(root, 'b.xlsx'));
    expect(wb.SheetNames).toEqual(['Estimate', 'Summary', 'Schedule', 'Rates', 'Requirements']);
    expect(wb.Sheets.Estimate!.F2!.f).toBe('XLOOKUP(C2,Rates!B:B,Rates!D:D,0)'); // written as _xlfn.XLOOKUP; the reader drops the prefix
    expect(wb.Sheets.Estimate!.D2!.f).toBe('Requirements!B4');
    expect(wb.Sheets.Summary!.B2!.f).toBe('SUMIFS(Estimate!G:G,Estimate!B:B,A2)');
    expect(wb.Sheets.Schedule!.E2!.f).toBe('WORKDAY(D2,-C2)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('captain consistency: a 3D footprint that disagrees with the RFP fails, matching ones pass', () => {
  const bag = { req, outDir: '/nonexistent', layout: { widthM: 9, depthM: 5, maxHeightM: 4.5, zones: [{ name: 'LED', kind: 'led', x: 0, z: 0, w: 4, d: 0.3, h: 4 }] },
    sheet: { areaM2: 54, total: 100000000, withinBudget: true, exhibitionStart: '2027-03-17', exhibitionEnd: '2027-03-20' } } as unknown as Bag;
  const checks = consistencyChecks(bag);
  expect(checks.find((c) => c.id === 'area-3d')!.ok).toBe(false);
  expect(checks.find((c) => c.id === 'area-excel')!.ok).toBe(true);
  expect(checks.find((c) => c.id === 'budget')!.ok).toBe(true);
  expect(checks.find((c) => c.id === 'dates-excel')!.ok).toBe(true);
});

function runBag(out: string): Bag {
  return {
    input: { out }, outDir: out, log: new RunLog(out, Date.now(), true),
    rfpText: rfp, rfpPath: join(dir, 'fixtures', 'rfp-nurion-living-fair-2027.md'), req,
    credits: 0, needs: [], hints: [], laneOf: () => 'design', brainsUsed: {},
  };
}

function handlerContext(bag: Bag, nodeId: string) {
  return { graphId: 'kd-event-prep', runId: 'test', nodeId, input: bag.input, outputs: {} };
}

test('admin uses the Codex tier model first when signed in without KD_CODEX_MODEL', async () => {
  const out = mkdtempSync(join(tmpdir(), 'kd-codex-'));
  const override = process.env.KD_CODEX_MODEL;
  delete process.env.KD_CODEX_MODEL;
  try {
    const bag = runBag(out);
    const models: Array<string | undefined> = [];
    bag.llm = {
      codexOAuthAvailable: () => true,
      streamLLM: async (_messages, _onChunk, opts) => {
        models.push(opts?.model);
        return '{"items":[],"milestones":[],"contingencyPct":5}';
      },
    };
    const result = await createKdHandlers(bag)['budget-plan']!(handlerContext(bag, 'budget-plan'));
    expect(result.outcome).toBe('ok');
    expect(models).toEqual(['gpt-6.1-terra']);
    expect(bag.brainsUsed['elan-admin']).toEqual(['budget-plan=gpt-6.1-terra']);
  } finally {
    if (override === undefined) delete process.env.KD_CODEX_MODEL;
    else process.env.KD_CODEX_MODEL = override;
    rmSync(out, { recursive: true, force: true });
  }
});

test('the graph finishes the 3D layout and packages a failed concept image as no image', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kd-no-image-'));
  try {
    const out = join(root, 'out');
    const replay = join(root, 'replay');
    mkdirSync(out);
    const bag = runBag(out);
    bag.input = { rfp: bag.rfpPath, out, fixtures: true, replay };
    const record = (file: string, answer: string | object) => {
      const path = join(replay, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof answer === 'string' ? answer : JSON.stringify(answer));
    };

    record('elans/elan-mice/rfp-analyze.out', req);
    record('elans/elan-mice/proposal-draft.out', req.keyMessage);
    record('elans/elan-admin/budget-plan.out', { items: [], milestones: [], contingencyPct: 5 });
    record('elans/elan-design/booth-image-prompt.out', { prompt: 'booth concept', why: 'RFP' });
    // The Higgsfield replay adapter reports a provider failure when booth-v1.png is absent.
    record('elans/elan-design/booth-3d-layout.out', {
      widthM: 9, depthM: 6, maxHeightM: 4.5,
      zones: [
        { name: 'Experience', kind: 'experience', x: 0, z: 0, w: 6, d: 3, h: 1 },
        { name: 'Meeting', kind: 'meeting', x: 6, z: 0, w: 3, d: 3, h: 3 },
        { name: 'Desk', kind: 'desk', x: 0, z: 3, w: 1, d: 1, h: 1 },
        { name: 'Display', kind: 'display', x: 1, z: 3, w: 1, d: 1, h: 1 },
        { name: 'Storage', kind: 'storage', x: 2, z: 3, w: 1, d: 1, h: 1 },
        { name: 'LED', kind: 'led', x: 3, z: 5, w: 4, d: 0.3, h: 4 },
      ],
    });
    record('elans/elan-captain/cover-note.out', 'Proposal package with a 3D layout.');
    // The renderer copies the recorded screenshot without launching a browser.
    record('design/booth-3d/booth-3d.png', 'recorded screenshot placeholder');

    const graphPath = join(dir, 'kd-event-prep.yaml');
    const options = { input: bag.input, quiet: true, deps: { root, inProcessHandlers: bindKdVerbHandlers({ ...createKdHandlers(bag), ...kdVerbCodeHandlers(bag), ...propHandlers() }) } };
    const waiting = await runGraph(graphPath, options);
    const branch = (state: typeof waiting, node: string) =>
      Object.values(state.fanOuts ?? {}).find((fanOut) => node in fanOut.branches)?.branches[node];
    expect(branch(waiting, 'booth-image')?.status).toBe('failed');
    expect(bag.needs).toContain('booth-image: replay: no recorded design/booth-v1.png');
    expect(waiting.status).toBe('awaiting-approval');
    expect(waiting.pending?.nodeId).toBe('edit-request');
    decideGraphApproval('kd-event-prep', waiting.runId, 'rejected', 'no concept image', root);

    const finished = await runGraph(graphPath, { ...options, resumeRunId: waiting.runId });
    expect(finished.status).toBe('done');
    expect(branch(finished, 'booth-3d-layout')?.status).toBe('done');
    const packaged = finished.nodes.find((node) => node.nodeId === 'package-build');
    expect(packaged).toMatchObject({ executed: true, ok: true });
    const packagePath = join(out, 'package', 'index.html');
    expect(lastJsonObject(packaged?.output)?.package).toBe(packagePath);
    const html = readFileSync(packagePath, 'utf8');
    expect(html).toContain(req.event);
    expect(html).toContain('«no image»');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('KD-DEMO-VERB-UNITS: the instructor graph calls each catalog verb', () => {
  const graph = parseGraphTemplateYaml(graphText, 'kd-event-prep.yaml').template!;
  const calls = new Set(graph.nodes.filter(node => node.kind === 'subgraph').map(node => node.call));
  expect([...calls].sort()).toEqual([
    'verb-decide@1', 'verb-execute@1', 'verb-make@1', 'verb-remember@1',
    'verb-research@1', 'verb-verify@1', 'verb-watch@1',
  ]);
});
