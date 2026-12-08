// S: department Elans exchange artifacts. C: template syntax alone cannot prove the shared life reaches its judge.
// Q: can each CLI-loaded template complete through fake organs and retain artifact evidence? A: exercise the real life offline.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../worker/fleet.js';
import { currentElanWorkdirFacts, elanWorkdirBody, loadElanWorkdirPolicy, resolveElanWorkdirContract, type ElanWorkdirContract } from '../../worker/workdir-contract.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanDryRun } from '../../loop-agent/v5/elan-cli.js';
import { parseElanPack, parseElanWorkflow } from '../../loop-agent/v5/elan-pack.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../loop-agent/v5/world.js';
import { artifactFact, parseArtifactEnvelope, readArtifactEnvelopes } from './artifact.js';

import * as XLSX from 'xlsx';
import { loadDeclaredPluginHandler } from '../../plugins/core/declared-handler.js';

const repo = resolve(import.meta.dir, '../../..');
const templates = [
  ['mice-analyst', 'brain-high', 'mice.requirements', 'doc'],
  ['booth-designer', 'claude-acp', 'design.booth-3d', '3d'],
  ['admin-sheet', 'brain-base', 'admin.budget', 'sheet'],
  ['promo-video', 'gemini-acp', 'promo.teaser', 'video'],
] as const;
const literal = '{"apiVersion":"elanous/elan-artifact@1","id":"mice.requirements","kind":"doc","title":"요구사항","path":"/tmp/requirements.md","producedBy":{"elan":"e1","template":"mice-analyst","role":"analyst"},"version":1,"facts":{"booth_area_m2":36,"approved":false,"note":"ok","a.b":5}}';

test('artifact contract accepts and refuses literal cases and reports unreadable files', () => {
  const parsed = parseArtifactEnvelope(literal);
  if ('errors' in parsed) throw new Error(parsed.errors.join());
  expect(artifactFact([parsed.envelope], 'mice.requirements.booth_area_m2')).toBe(36);
  expect(artifactFact([parsed.envelope], 'mice.requirements.approved')).toBe(false);
  expect(artifactFact([parsed.envelope], 'mice.requirements.a.b')).toBe(5);
  expect(artifactFact([parsed.envelope], 'mice.proposal.booth_area_m2')).toBeUndefined();
  // a longer artifact id next to a dotted fact: both stay readable (Terra #43854)
  const nested = { ...parsed.envelope, id: 'mice.requirements.a', facts: { c: 7 } };
  expect(artifactFact([parsed.envelope, nested], 'mice.requirements.a.b')).toBe(5);
  expect(artifactFact([nested, parsed.envelope], 'mice.requirements.a.c')).toBe(7);
  expect(artifactFact([parsed.envelope, nested], 'mice.requirements.booth_area_m2')).toBe(36);
  // both own the key — ambiguous, never a silent pick
  expect(artifactFact([parsed.envelope, { ...nested, facts: { b: 9 } }], 'mice.requirements.a.b')).toBeUndefined();
  for (const text of ['{', 'null', literal.replace('elanous/elan-artifact@1', 'bad'), literal.replace('mice.requirements', 'bad..extra'), literal.replace('"kind":"doc"', '"kind":"other"'), literal.replace('"approved":false', '"approved":null'), literal.replace('"version":1', '"version":0'), literal.replace('"role":"analyst"', '"role":""')]) {
    expect('errors' in parseArtifactEnvelope(text)).toBe(true);
  }
  const dir = mkdtempSync(join(tmpdir(), 'artifact-contract-'));
  try {
    expect(readArtifactEnvelopes(join(dir, 'missing'))).toEqual({ envelopes: [], refused: [] });
    writeFileSync(join(dir, 'good.artifact.json'), literal);
    writeFileSync(join(dir, 'bad.artifact.json'), '{');
    mkdirSync(join(dir, 'unreadable.artifact.json'));
    writeFileSync(join(dir, 'ignore.json'), '{');
    const r = readArtifactEnvelopes(dir);
    expect(r.envelopes).toHaveLength(1);
    expect(r.refused.map(x => x.file)).toEqual([join(dir, 'bad.artifact.json'), join(dir, 'unreadable.artifact.json')]);
    expect(r.refused.every(x => x.errors.length !== 0)).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const [name, brain, id, kind] of templates) {
  test(`${name}: CLI loader, pack, workflow and fake-fleet life`, async () => {
    resetElanWorldCache();
    const dir = mkdtempSync(join(tmpdir(), 'dept-elan-'));
    let clock = Date.parse('2026-12-03T05:00:00.000Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(dir, 'registry.sqlite'), now);
    try {
      const t = lintAgentDir(join(repo, 'graphs/loop-agents/_templates', name), { triggersDir: join(repo, 'graphs/triggers') });
      expect(t.errors).toEqual([]);
      expect(t.compiled?.mode).toBe('task');
      expect(t.compiled?.brain).toBe(brain);
      expect(t.compiled?.task?.doneWhen).toEqual(['probe:artifact']);
      expect(parseElanPack(t.compiled?.domainPackText ?? '', name).errors).toEqual([]);
      expect(parseElanWorkflow(t.compiled?.workflowText ?? '').errors).toEqual([]);
      expect((await elanDryRun(name, { goal: '행사 준비', doneWhen: [], item: [] })).ok).toBe(true);
      const policy = loadElanWorkdirPolicy();
      let artifacts = '';
      const make = (driverId: string): FleetDriver => ({
        id: driverId,
        async spawn(input, _p, emit) {
          const body = elanWorkdirBody(input.params?.workdir as ElanWorkdirContract, driverId, { worktree: false });
          artifacts = body.body!.artifactsDir;
          mkdirSync(artifacts, { recursive: true });
          const file = join(artifacts, `${id}.artifact.json`);
          writeFileSync(file, JSON.stringify({ apiVersion: 'elanous/elan-artifact@1', id, kind, title: '산출물', path: '/tmp/output', producedBy: { elan: 'test-elan', template: name, role: 'department' }, version: 1, facts: { example: 36 } }));
          setTimeout(() => emit({ kind: 'result', ok: true, summary: `완료 elan-artifact@1 ${file}` }), 0);
          return { ref: `${driverId}-1`, registryId: `organ:${driverId}-1`, adopt: false };
        },
        async collect() { return {}; },
        async stop(ref) { return `stopped ${ref}`; },
      });
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'child-harness', 'hand'].map(make) });
      const deps: ElanDeps = {
        template: t.compiled!, fleet, worldGuide: null,
        // the host is a world boundary: a synthetic idle host, never this machine's load (loaded hosts refused: «cpu: 0 slots»)
        minimalWorld: () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: dir, universe: 'sim', envKeep: ['PATH'] }),
          host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } }),
        workdir: { policy, resolve: ({ id }) => {
          const facts = currentElanWorkdirFacts({ run: id, repo: dir, universe: 'sim' });
          return resolveElanWorkdirContract({ ...facts, stateRoot: dir, configDir: dir }, policy);
        } },
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'test',
      };
      const h = await startElan({ goal: '행사 준비', owner: 'test' }, deps);
      if ('refused' in h) throw new Error(h.refused);
      const result = await h.done;
      expect(result.verdict).toBe('done');
      expect(result.units[0]?.evidence).toBe(`artifact: envelopes ${id}`);
      expect(readArtifactEnvelopes(artifacts).envelopes[0]?.id).toBe(id);
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
}

test('verify rejects workbook totals that disagree with the envelope or with the independent division collectors', async () => {
  const runWeeklyPackage = await loadDeclaredPluginHandler<(
    args: { input: unknown; nodeId: string; outputs: Record<string, unknown> },
  ) => Promise<{ outcome: string }>>(join(repo, 'plugins'), 'weekly-rnd-package');
  if (!runWeeklyPackage) throw new Error('Weekly R&D package handler is undeclared');
  const runDir = mkdtempSync(join(tmpdir(), 'rollup-verify-'));
  try {
    const dir = join(runDir, 'bodies', 'package-1', 'artifacts');
    mkdirSync(dir, { recursive: true });
    const path = 'rnd.rollup.xlsx';
    const envelope = 'rnd.rollup.artifact.json';
    const claim = (facts: Record<string, number>) => writeFileSync(join(dir, envelope), JSON.stringify({ id: 'rnd.rollup', path, facts }));
    // the division collectors read their own source workbooks: 3 tasks · 1 delayed · budget 60 · spent 15
    const upstream = [
      { id: 'rnd.division.physical-ai', path: '/dev/null', facts: { task_count: 1, delayed_count: 0, at_risk_count: 0, budget_total: 10, spent_total: 5 } },
      { id: 'rnd.division.ai', path: '/dev/null', facts: { task_count: 1, delayed_count: 0, at_risk_count: 1, budget_total: 20, spent_total: 5 } },
      { id: 'rnd.division.robotics', path: '/dev/null', facts: { task_count: 1, delayed_count: 1, at_risk_count: 0, budget_total: 30, spent_total: 5 } },
    ];
    const verify = () => runWeeklyPackage({
      input: { context: { part: { role: 'rollup', upstream }, workdir: { runDir }, attempt: 1 } },
      nodeId: 'verify', outputs: { compute: { result: { files: [envelope] } } },
    });
    const columns = ['Totals', 3, 1, 1, 60, 15];
    const facts = (row: (string | number)[]) => ({ task_count: Number(row[1]), delayed_count: Number(row[2]), at_risk_count: Number(row[3]), budget_total: Number(row[4]), spent_total: Number(row[5]) });
    const publish = (row: (string | number)[]) => {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['과제ID', 'Task count', 'Delayed', 'At risk', '예산(백만원)', '집행(백만원)'], ['PA-A'], ['AI-A'], ['RB-B'], row,
      ]), '과제');
      XLSX.writeFile(book, join(dir, path));
    };
    claim(facts(columns));
    publish(columns);
    expect((await verify()).outcome).toBe('ok');
    // amounts summed in another order (0.1 · 0.2 + 0.3) stay within the tolerance (Terra #43854)
    const fractional = upstream.map((part, index) => ({ ...part, facts: { ...part.facts, budget_total: [0.1, 0.2, 0.3][index]! } }));
    upstream.splice(0, 3, ...fractional);
    const fractionalRow = ['Totals', 3, 1, 1, 0.1 + (0.2 + 0.3), 15];
    claim(facts(fractionalRow));
    publish(fractionalRow);
    expect(0.1 + (0.2 + 0.3)).not.toBe(0.1 + 0.2 + 0.3);
    expect((await verify()).outcome).toBe('ok');
    upstream.splice(0, 3, ...fractional.map((part, index) => ({ ...part, facts: { ...part.facts, budget_total: [10, 20, 30][index]! } })));
    claim(facts(columns));
    publish(columns);
    for (let column = 1; column < columns.length; column++) {
      const mismatched = [...columns];
      mismatched[column] = 99;
      publish(mismatched);
      claim(facts(columns));
      expect((await verify()).outcome).toBe('fail');
      // the envelope agrees with the corrupt cell — the division collectors still refuse it
      claim(facts(mismatched));
      expect((await verify()).outcome).toBe('fail');
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('the real rollup path (division compute → rollup compute → verify) accepts fractional budgets summed in another order', async () => {
  const runWeeklyPackage = await loadDeclaredPluginHandler<(
    args: { input: unknown; nodeId: string; outputs: Record<string, unknown> },
  ) => Promise<{ outcome: string; result?: { files?: string[] } }>>(join(repo, 'plugins'), 'weekly-rnd-package');
  if (!runWeeklyPackage) throw new Error('Weekly R&D package handler is undeclared');
  const root = mkdtempSync(join(tmpdir(), 'rollup-fractional-'));
  try {
    const source = join(root, 'project', 'context', 'rnd');
    mkdirSync(source, { recursive: true });
    const header = ['과제ID', '과제명', '상태', '예산(백만원)', '집행(백만원)'];
    for (const [role, rows] of [
      ['physical-ai', [['PA-A', '가상', '정상', 0.1, 0.1]]],
      ['ai', [['AI-A', '가상', '정상', 0.2, 0.1], ['AI-B', '가상', '지연', 0.3, 0.1]]],
      ['robotics', [['RB-A', '가상', '정상', 0.7, 0.1]]],
    ] as const) {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows.map(row => [...row])]), '과제');
      XLSX.writeFile(book, join(source, `${role}-rnd-tasks.xlsx`));
    }
    const step = async (role: string, nodeId: string, upstream: unknown[] = [], outputs: Record<string, unknown> = {}) => runWeeklyPackage({
      input: { context: { part: { role, upstream }, projectRoot: join(root, 'project'), workdir: { runDir: join(root, role) },
        elan: role, template: 'weekly-rnd-rollup', attempt: 1 } },
      nodeId, outputs,
    });
    const upstream = [];
    for (const role of ['physical-ai', 'ai', 'robotics']) {
      expect((await step(role, 'compute')).outcome).toBe('ok');
      upstream.push(...readArtifactEnvelopes(join(root, role, 'bodies', 'package-1', 'artifacts')).envelopes);
    }
    const compute = await step('rollup', 'compute', upstream);
    expect(compute.outcome).toBe('ok');
    const rollup = readArtifactEnvelopes(join(root, 'rollup', 'bodies', 'package-1', 'artifacts')).envelopes.find(e => e.id === 'rnd.rollup')!;
    const divisions = upstream.reduce((total, e) => total + Number(e.facts.budget_total), 0);
    expect(rollup.facts.budget_total).not.toBe(divisions);
    expect(Math.abs(Number(rollup.facts.budget_total) - divisions)).toBeLessThan(1e-6);
    expect((await step('rollup', 'verify', upstream, { compute })).outcome).toBe('ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('delay-judge recommends only an exactly identified recorded option', async () => {
  const runWeeklyPackage = await loadDeclaredPluginHandler<(
    args: { input: unknown; nodeId: string; outputs: Record<string, unknown> },
  ) => Promise<{ outcome: string; result?: unknown }>>(join(repo, 'plugins'), 'weekly-rnd-package');
  if (!runWeeklyPackage) throw new Error('Weekly R&D package handler is undeclared');
  const root = mkdtempSync(join(tmpdir(), 'rollup-recommend-'));
  try {
    const source = join(root, 'project', 'context', 'rnd');
    mkdirSync(source, { recursive: true });
    const header = ['과제ID', '과제명', '상태', '예산(백만원)', '집행(백만원)', '계획종료일', '예상종료일', '결정필요', '결정사항', '추천안'];
    const rows = [
      ['RB-A', '가상', '지연', 1, 1, '2026-12-01', '2026-12-09', 'Y', 'Replace A (2 weeks) vs Replace A (4 weeks)', 'Replace A'],
      ['RB-B', '가상', '지연', 1, 1, '2026-12-01', '2026-12-09', 'Y', 'Replace encoder (2 weeks) vs Wait for shipment', 'Replace encoder'],
      ['RB-C', '가상', '지연', 1, 1, '2026-12-01', '2026-12-09', 'Y', 'Buy X vs Buy X now', 'Buy X'],
    ];
    for (const role of ['physical-ai', 'ai', 'robotics']) {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...(role === 'robotics' ? rows : [])]), '과제');
      XLSX.writeFile(book, join(source, `${role}-rnd-tasks.xlsx`));
    }
    const step = (role: string, upstream: unknown[] = []) => runWeeklyPackage({
      input: { context: { part: { role, upstream }, projectRoot: join(root, 'project'), workdir: { runDir: join(root, role) },
        elan: role, template: 'weekly-rnd-rollup', attempt: 1 } },
      nodeId: 'compute', outputs: {},
    });
    const upstream = [];
    for (const role of ['physical-ai', 'ai', 'robotics']) {
      await step(role);
      upstream.push(...readArtifactEnvelopes(join(root, role, 'bodies', 'package-1', 'artifacts')).envelopes);
    }
    const judged = await step('delay-judge', upstream);
    expect(judged.outcome).toBe('ok');
    const decisions = JSON.parse(readFileSync(join(root, 'delay-judge', 'bodies', 'package-1', 'artifacts', 'rnd.decisions'), 'utf8')) as { id: string; recommendation: string | null }[];
    expect(Object.fromEntries(decisions.map(d => [d.id, d.recommendation]))).toEqual({
      'RB-A': null, 'RB-B': 'Replace encoder (2 weeks)', 'RB-C': 'Buy X',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('delay-judge recommends only an option the recorded recommendation identifies exactly or uniquely', async () => {
  const runWeeklyPackage = await loadDeclaredPluginHandler<(
    args: { input: unknown; nodeId: string; outputs: Record<string, unknown> },
  ) => Promise<{ outcome: string }>>(join(repo, 'plugins'), 'weekly-rnd-package');
  if (!runWeeklyPackage) throw new Error('Weekly R&D package handler is undeclared');
  const root = mkdtempSync(join(tmpdir(), 'rollup-recommend-'));
  try {
    const task = (id: string, proposed: string, recommended: string) => ({ source: `ai.xlsx#과제!${id}`, cells: {
      과제ID: id, 과제명: '가상', 상태: '지연', '예산(백만원)': 1, '집행(백만원)': 1, 계획종료일: '2026-12-01', 예상종료일: '2026-12-09',
      결정필요: 'Y', 결정사항: proposed, 추천안: recommended } });
    const tasks = [task('AI-A', 'Alpha plan A vs Alpha plan B', 'Alpha plan'), task('AI-B', 'Swap vendor (2 weeks) vs Wait', 'Swap vendor')];
    mkdirSync(join(root, 'project'), { recursive: true });
    writeFileSync(join(root, 'ai.json'), JSON.stringify(tasks));
    const result = await runWeeklyPackage({
      input: { context: { part: { role: 'delay-judge', upstream: [{ id: 'rnd.division.ai', path: join(root, 'ai.json'), facts: {} }] },
        projectRoot: join(root, 'project'), workdir: { runDir: root }, elan: 'delay-judge', template: 'weekly-rnd-rollup', attempt: 1 } },
      nodeId: 'compute', outputs: {},
    });
    expect(result.outcome).toBe('ok');
    const decisions = JSON.parse(readFileSync(join(root, 'bodies', 'package-1', 'artifacts', 'rnd.decisions'), 'utf8')) as { id: string; recommendation: string | null }[];
    expect(decisions.find(d => d.id === 'AI-A')?.recommendation).toBeNull();
    expect(decisions.find(d => d.id === 'AI-B')?.recommendation).toBe('Swap vendor (2 weeks)');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ko-book: a G7 failure retries once as one merged chapter · a second G7 failure withholds the Korean PDF with the reason', async () => {
  const runWeeklyPackage = await loadDeclaredPluginHandler<(
    args: { input: unknown; nodeId: string; outputs: Record<string, unknown>; renderBookforge?: (book: string) => Promise<unknown> },
  ) => Promise<{ outcome: string }>>(join(repo, 'plugins'), 'weekly-rnd-package');
  if (!runWeeklyPackage) throw new Error('Weekly R&D package handler is undeclared');
  const runDir = mkdtempSync(join(tmpdir(), 'rollup-ko-g7-'));
  try {
    const dir = join(runDir, 'bodies', 'package-1', 'artifacts');
    mkdirSync(dir, { recursive: true });
    const file = (name: string, body: unknown) => { writeFileSync(join(dir, name), JSON.stringify(body)); return join(dir, name); };
    file('rnd.report.artifact.json', { id: 'rnd.report', path: 'rnd.report.md', facts: { pdf_status: 'present' } });
    const upstream = [
      { id: 'rnd.rollup', path: join(dir, 'rnd.rollup.xlsx'), facts: { task_count: 1, delayed_count: 1, at_risk_count: 0, budget_total: 1, spent_total: 1 } },
      { id: 'rnd.delays', path: file('rnd.delays', []), facts: {} },
      { id: 'rnd.decisions', path: file('rnd.decisions', []), facts: {} },
    ];
    const renders: string[] = [];
    const renderBookforge = async (book: string) => {
      renders.push(book);
      const report = join(book, 'gate-report.json');
      writeFileSync(report, JSON.stringify({ pass: false, fails: ['G7-MID: p3 reach 0.5 < 0.75 (HARD)'], gates: { 'G7-MID': { ok: false } } }));
      return { ok: false, pdf: null, pages: 0, qc_pass: false, gate_report: report, why: 'Bookforge QC failed. Failing gates: G7-MID' };
    };
    const result = await runWeeklyPackage({
      input: { context: { part: { role: 'report-writer', upstream }, projectRoot: runDir, workdir: { runDir }, elan: 'w', template: 'weekly-rnd-rollup', attempt: 1 } },
      nodeId: 'ko-book', outputs: {}, renderBookforge,
    });
    expect(result.outcome).toBe('ok');
    expect(renders.map(book => book.split('/').at(-1))).toEqual(['ko-book', 'ko-book-merged']);
    const envelope = JSON.parse(readFileSync(join(dir, 'rnd.report.artifact.json'), 'utf8'));
    expect(envelope.facts.ko_pdf_qc).toBe('Bookforge QC failed. Failing gates: G7-MID');
    expect(readArtifactEnvelopes(dir).envelopes.some(e => e.id === 'rnd.report.ko.pdf')).toBe(false);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
