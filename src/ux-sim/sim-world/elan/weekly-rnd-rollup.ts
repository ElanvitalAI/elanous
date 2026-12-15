import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import { runArtifacts } from '../../../kit/elan-organ/live-wiring.js';
import { liveGraphBody } from '../../../loop-agent/v5/elan-cli.js';
import type { ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { ElanWorld } from '../../../loop-agent/v5/world.js';
import { driveLiveOrgan, type LiveOrganDeps, type LiveUnit } from '../../../kit/elan-organ/live.js';
import { missionEmit } from '../../../kit/elan-organ/mission-folder.js';
import { installedOrganPacks } from '../../../kit/elan-organ/organ-packs.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const expectedDate = '2026-12-09';
const decisionDueAt = '2026-12-08T12:00+09:00';
const repo = resolve(import.meta.dir, '../../../..');
const pack = join(repo, 'plugins/weekly-rnd-rollup');

// Installed Bookforge whose engine fails QC G7 on every render (the real plugin · skill tool · render_manuscript.py path; only the
// engine scripts are swapped through render_manuscript's NODE_ENV=test ⊕ BOOKFORGE_ENGINE_DIR door, set by a python3 shim on PATH)
const G7_ENGINE = `
import json, sys
from pathlib import Path
step = Path(sys.argv[0]).stem
book = Path(sys.argv[1])
if step == "build":
    (book / "draft").mkdir(exist_ok=True)
    (book / "draft" / "book.pdf").write_bytes(b"%PDF-draft")
elif step == "qc_gate":
    chapters = len(json.loads((book / "outline.json").read_text())["chapters"])
    with open(Path(sys.argv[0]).parent.parent / "qc.log", "a") as log:
        print(chapters, file=log)
    (book / "gate-report.json").write_text(json.dumps({"pass": False, "fails": ["G7-MID: p3 reach 0.5 < 0.75 (HARD)"],
        "gates": {"G7-MID": {"ok": False}}}))
    sys.exit(1)
`;

function scene(edge: boolean, ko = false, g7 = false): SimWorldScenario {
  return {
    id: g7 ? 'ROLLUP-KO-BOOK-G7' : ko ? (edge ? 'ROLLUP-KO-BOOK-MISSING' : 'ROLLUP-KO-BOOK')
      : (edge ? 'weekly-rnd-rollup-edge' : 'weekly-rnd-rollup'),
    title: edge ? 'Missing division and pending PDF' : 'Weekly R&D package and count repair',
    async run(ctx) {
      const root = ctx.universeRoot;
      const cli = await simCli(['--config-dir', root, 'plugin', 'add', pack, '--yes'], { cwd: repo, stateRoot: root, mode: 'spawn', allowPaths: [['plugin', 'add']] });
      ctx.recorder.event('plugin.install', { exit: cli.exitCode, output: cli.stdout.trim(), stderr: cli.stderr.trim() });
      if (!edge) {
        const bookforge = await simCli(['--config-dir', root, 'plugin', 'add', join(repo, 'plugins/bookforge'), '--yes'],
          { cwd: repo, stateRoot: root, mode: 'spawn', allowPaths: [['plugin', 'add']] });
        if (bookforge.exitCode) return { ok: false, diff: 'Bookforge installation failed: ' + bookforge.stderr };
      }
      const spec = loadOrgans(repo, undefined, installedOrganPacks(root)).find(organ => organ.name === 'weekly-rnd-rollup')?.spec;
      if (cli.exitCode || !spec?.package) return { ok: false, diff: 'Pack installation or loading failed: ' + cli.stderr };
      const units: LiveUnit[] = JSON.parse(readFileSync(join(pack, 'examples/units.json'), 'utf8'));
      const project = join(root, 'project');
      const source = join(project, 'context', 'rnd');
      mkdirSync(source, { recursive: true });
      const gov = join(project, 'context', 'gov');
      mkdirSync(gov);
      writeFileSync(join(gov, 'national-project-sim.md'), [
        '| ID | 마일스톤 | 기한 | 연계 과제 | 판정 기준 |',
        '| --- | --- | --- | --- | --- |',
        '| GOV-SIM | Fictional milestone | 2026-12-15 | AI-A | Complete |',
      ].join('\n'));
      for (const [role, id, status, budget, predecessor] of [
        ['physical-ai', 'PA-A', '정상', 10, 'RB-B'],
        ['ai', 'AI-A', '주의', 20, 'PA-A'],
        ['robotics', 'RB-B', '지연', 30, ''],
      ] as const) {
        if (edge && !ko && role === 'robotics') continue;
        const book = XLSX.utils.book_new();
        const rows = [
          ['과제ID', '과제명', '사업부', '상태', '예산(백만원)', '집행(백만원)', '계획종료일', '예상종료일', '선행과제ID', '이번주 이슈', '결정필요', '결정사항', '결정기한', '추천안'],
          [id, '가상', role, status, budget, 5, '2026-12-07', expectedDate, predecessor, '가상 지연',
            role === 'physical-ai' ? 'N' : 'Y', role === 'robotics' ? 'Replace encoder (2 weeks) vs Wait for shipment' : 'Revise schedule',
            role === 'robotics' ? decisionDueAt : '', role === 'robotics' ? 'Replace encoder' : ''],
        ];
        if (ko) {
          rows.splice(1, 1, ...['지연', '주의', '정상', '정상'].map((state, index) => [
            id + '-' + index, '가상 기술 검증', role, state, [300, 400, 350, 250][index]!, 100,
            '2026-12-07', expectedDate, index === 1 ? 'RB-B-0' : '',
            '공급 일정이 조정되어 검증 장비의 입고와 후속 시험 일정을 다시 확인해야 합니다.',
            index === 0 ? 'Y' : 'N', '대체 장비 도입 vs 기존 장비 입고 대기', decisionDueAt, '대체 장비 도입',
          ]));
        }
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), '과제');
          XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['기준일', '2026-12-10']]), '안내');
        XLSX.writeFile(book, join(source, `${role}-rnd-tasks.xlsx`));
      }
      const bin = join(root, 'typst-bin');
      if (edge && !ko) {
        mkdirSync(bin);
        writeFileSync(join(bin, 'typst'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      }
      const engine = join(root, 'g7-engine');
      if (g7) {
        const python = Bun.which('python3');
        if (!python) return { ok: false, diff: 'python3 is required for the installed Bookforge path' };
        mkdirSync(join(engine, 'scripts'), { recursive: true });
        for (const step of ['scaffold', 'build', 'qc_gate', 'refit']) writeFileSync(join(engine, 'scripts', step + '.py'), G7_ENGINE);
        mkdirSync(bin);
        writeFileSync(join(bin, 'python3'), `#!/bin/sh\nNODE_ENV=test BOOKFORGE_ENGINE_DIR='${engine}' exec '${python}' "$@"\n`, { mode: 0o755 });
      }
      const out = join(root, 'mission');
      const ledger = join(root, 'organ-events.jsonl');
      const mission = missionEmit(line => appendFileSync(ledger, JSON.stringify(line) + '\n'), {
        folder: out, checks: [], runCheck: async check => ({ check: check.id, ok: false, detail: 'unexpected check' }),
      });
      let state: OrganState | null = null;
      let board = emptyBoard();
      let clock = Date.parse('2026-12-07T00:00:00Z');
      let rollups = 0;
      let ownerCards = 0;
      let envelopeTaskCount: unknown;
      const deps: LiveOrganDeps = {
        door: { async open(_need, _brain, start) {
          const result = await start();
          return 'refused' in result ? result : { body: result.elan, handle: result };
        }, release() {} },
        brainOf: () => ({ declared: null, grade: null, route: 'sim', family: 'sim', channel: 'native', model: 'sim', skipped: [] }),
        async tick(facts, now, ports) {
          const tick = await organTick(spec, state, facts, board, now, ports);
          state = tick.state;
          board = tick.board;
          return tick;
        },
        // Substitute the fleet and clock. The installed spec and bundled graph run their normal handlers.
        async start(req) {
          const runDir = join(root, req.lease);
          const body = liveGraphBody(root, project, req.template, req, 'weekly-rnd-rollup');
          const done = body({ elan: req.lease, unit: req.units[0]!.id, ask: req.goal, graph: 'plugin:weekly-rnd-package',
            world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld,
            workdir: { runDir } as ElanWorkdirContract, attempt: 1 }).then(result => {
            const artifacts = runArtifacts(runDir);
            if (req.role === 'rollup' && ++rollups === 1 && !edge && !ko) {
              // corrupt the delivered workbook's Totals cell and keep the envelope intact — the captain must read the cell
              const artifact = artifacts.find(a => a.id === 'rnd.rollup')!;
              const book = XLSX.readFile(artifact.path);
              const sheet = book.Sheets['과제']!;
              const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
              rows[rows.length - 1]!['Task count'] = 4;
              book.Sheets['과제'] = XLSX.utils.json_to_sheet(rows);
              XLSX.writeFile(book, artifact.path);
              envelopeTaskCount = artifact.facts.task_count;
            }
            return { verdict: result.ok ? 'done' as const : 'failed' as const, reason: result.summary, artifacts };
          });
          return { elan: req.lease, done };
        },
        emit: mission.emit,
        now: () => new Date(clock += 1_000),
        sleep: async () => { await Bun.sleep(10); },
        aggregate: options => runAggregate({ ...options, root }),
        human: { ask: q => { ownerCards++; return { id: 'owner-card', options: q.choices }; },
          answer: () => ({ choice: edge || g7 ? 'stop' : 'approve', by: 'sim-owner' }) },
      };
      const path = process.env.PATH;
      const shimmed = (edge && !ko) || g7;
      if (shimmed) process.env.PATH = [bin, path].join(':');
      const result = await driveLiveOrgan({ spec, units, maxTicks: 2400, tickEveryMs: 5 }, deps).finally(() => {
        if (!shimmed) return;
        if (path === undefined) delete process.env.PATH;
        else process.env.PATH = path;
      });
      await mission.settle();
      const outcomes = result.aggregates.map(a => a.outcome);
      const parts = result.aggregates.at(-1)?.package.parts ?? [];
      if (ko) {
        const latest = result.aggregates.at(-1);
        const check = latest?.checks.find(item => item.id === 'ko-pdf-qc');
        const pdf = parts.find(item => item.id === 'rnd.report.ko.pdf');
        const pdfPath = join(out, 'rnd.report.ko.pdf');
        const published = existsSync(pdfPath);
        let text = '';
        let pages = 0;
        if (published) {
          const { PDFParse } = await import('pdf-parse');
          const parser = new PDFParse({ data: new Uint8Array(readFileSync(pdfPath)) });
          try { ({ text, total: pages } = await parser.getText()); }
          finally { await parser.destroy(); }
        }
        const checks = [
          /전체\s*12개\s*과제/u, /지연\s*3건/u, /주의\s*3건/u,
          /대표\s*결정\s*3건/u, /총예산은\s*3900백만/u,
        ].map(pattern => pattern.test(text));
        // CUSTOMER-A 예행 3 D12 — no empty cover field: «기관 · · REPORT 01» (a byline with a missing date)
        checks.push(!/·\s*·/u.test(text));
        const report = parts.find(item => item.id === 'rnd.report');
        const qcRuns = existsSync(join(engine, 'qc.log')) ? readFileSync(join(engine, 'qc.log'), 'utf8').trim().split('\n') : [];
        const retainedDraft = !!report && existsSync(join(dirname(report.path), 'ko-book-merged', 'draft', 'book.pdf'));
        const evidence = { outcomes, published, pdfPath, pages, checks, captain: check, facts: pdf?.facts, qcRuns, retainedDraft };
        if (g7) {
          // each attempt renders the four chapters, then the one merged chapter (each render = check · refit · check)
          const attempt = ['4', '4', '1', '1'];
          const ok = !published && !pdf && !result.delivered && retainedDraft && check?.ok === false && check.detail.includes('G7-MID')
            && qcRuns.length > 0 && qcRuns.length % 4 === 0 && qcRuns.every((run, index) => run === attempt[index % 4]);
          return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ ...evidence, elans: result.elans }) };
        }
        ctx.recorder.event('weekly-rnd.ko-book', evidence);
        const ok = edge
          ? !published && !pdf && !result.delivered && check?.ok === false && check.detail.includes('Bookforge 플러그인 미설치')
          : published && result.delivered && latest?.checks.length === 5 && check?.ok === true
            && pdf?.facts.qc_pass === 1 && pdf.facts.pages === pages && checks.every(Boolean);
        return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ ...evidence, text, elans: result.elans }) };
      }
      const files = ['rnd.rollup.xlsx', 'rnd.delays', 'rnd.decisions', 'rnd.report.md'];
      const report = parts.find(a => a.id === 'rnd.report');
      const pdf = parts.find(a => a.id === 'rnd.pdf');
      const pdfPath = join(out, 'rnd.report.pdf');
      const observed = { envelopeTaskCount, outcomes, dissolved: result.dissolved, delivered: result.delivered, rollups, ownerCards,
        missing: result.aggregates.at(-1)?.missing, pdf: report?.facts.pdf_status, pdfError: report?.facts.pdf_error, pdfFacts: pdf?.facts,
        files: files.filter(file => existsSync(join(out, file))), dissolveEvent: readFileSync(ledger, 'utf8').includes('"type":"organ.dissolved"') };
      ctx.recorder.event('weekly-rnd.package', observed);
      const delays = observed.files.includes('rnd.delays') ? JSON.parse(readFileSync(join(out, 'rnd.delays'), 'utf8')) : [];
      const decisions = observed.files.includes('rnd.decisions') ? JSON.parse(readFileSync(join(out, 'rnd.decisions'), 'utf8')) : [];
      const deferred = delays.find((item: { id: string }) => item.id === 'RB-B');
      const separated = parts.find(a => a.id === 'rnd.delays')?.facts;
      const robotics = decisions.find((item: { id: string }) => item.id === 'RB-B');
      const ai = decisions.find((item: { id: string }) => item.id === 'AI-A');
      const markdown = observed.files.includes('rnd.report.md') ? readFileSync(join(out, 'rnd.report.md'), 'utf8') : '';
      // a short report (one task per division) is a few pages whose last body page is short — the gate reads that page as the
      // book's natural tail (12-08 rehearsal 2 D2: the unbranded colophon hid the last body page → G7-MID) and the PDF ships
      const koQc = result.aggregates.at(-1)?.checks.find(item => item.id === 'ko-pdf-qc');
      const cellRead = result.aggregates[0]?.checks.find(c => c.id === 'task_count')?.detail.includes('= 4 eq') === true;
      const core = envelopeTaskCount === 3 && cellRead && outcomes.join(',') === 'reassign,package-ok' && result.delivered && rollups === 2 && ownerCards === 1
        && koQc?.ok === true && existsSync(join(out, 'rnd.report.ko.pdf'))
        && deferred?.slipDays === 3 && deferred?.asOf === '2026-12-10' && deferred?.overdue === true
        && deferred?.downstream?.join(',') === 'PA-A'
        && separated?.delayed_count === 1 && separated?.at_risk_count === 1
        && parts.find(a => a.id === 'rnd.rollup')?.facts.at_risk_count === 1
        && markdown.includes('## Delayed (1)') && markdown.includes('## At risk (1)')
        && robotics?.background.split('\n').length <= 3 && robotics?.deadline === decisionDueAt
        && robotics?.options.join('|') === 'Replace encoder (2 weeks)|Wait for shipment'
        && robotics?.recommendation === 'Replace encoder (2 weeks)' && robotics?.source.endsWith('robotics-rnd-tasks.xlsx#과제!2')
        && markdown.includes('| Total | 3 | 1 | 60 |') && markdown.includes('| robotics | 1 | 1 | 30 |')
        && markdown.includes('→ affects: PA-A · Government milestones: GOV-SIM (2026-12-15, context/gov/national-project-sim.md)');
      const fallback = ai?.deadline === expectedDate && ai?.recommendation === null && ai?.options.join('|') === 'Approve: Revise schedule|Hold one week';
      const gap = outcomes.join(',') === 'missing' && observed.missing?.includes('robotics') && !result.delivered
        && markdown.includes('| robotics | — | — | — |');
      const pdfOk = edge
        ? observed.pdf === 'pending' && observed.pdfError === 'Typst could not list fonts' && markdown.includes(observed.pdfError) && !pdf && !existsSync(pdfPath)
        : observed.pdf === 'present' && pdf?.facts.pages === 1 && pdf.facts.$filename === 'rnd.report.pdf'
          && existsSync(pdfPath) && readFileSync(pdfPath).subarray(0, 5).toString() === '%PDF-';
      return (edge ? gap : core) && fallback && pdfOk && observed.dissolveEvent && observed.files.length === files.length
        ? { ok: true } : { ok: false, diff: JSON.stringify({ ...observed, elans: result.elans, delays, decisions, markdown }) };
    },
  };
}

export const simWorldScenarios = [scene(false), scene(true), scene(false, true), scene(true, true), scene(false, true, true)];
