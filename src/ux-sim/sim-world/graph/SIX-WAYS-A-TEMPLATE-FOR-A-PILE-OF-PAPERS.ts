import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { executeManualTriggerNode } from '../../../workflow-runtime/nodes/triggers.js';
import type { ManualTriggerNode, WorkflowDeps } from '../../../workflow-runtime/types.js';
import { parseUnionSpec, loadUnionPolicy } from '../../../kit/union-spec/schema.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { loadBodyPickPolicy, type BodyManifestRow } from '../../../worker/body-picker.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import type { SimWorldScenario } from '../types.js';

interface OfferPaper {
  readonly id: string;
  readonly filename: string;
  readonly content: string;
  readonly fields: Readonly<Record<string, { readonly value: string; readonly location: string } | null>>;
  readonly urgent: boolean;
  readonly unreadable?: boolean;
}

interface TableRow {
  readonly paper: string;
  readonly urgent: boolean;
  readonly unreadable: boolean;
  readonly status?: string;
  readonly columns: Readonly<Record<string, { readonly value: string; readonly location: string }>>;
}

const REQUESTED_COLUMNS = ['vendor', 'amount', 'deadline', 'warranty'] as const;

const PAPERS: readonly OfferPaper[] = [
  { id: 'offer-01', filename: 'offer-01.txt', content: 'Vendor: Alpha Co | Amount: 1200 | Deadline: 2027-01-05', fields: { vendor: { value: 'Alpha Co', location: 'offer-01.txt §1' }, amount: { value: '1200', location: 'offer-01.txt §2' }, deadline: { value: '2027-01-05', location: 'offer-01.txt §3' }, warranty: null }, urgent: true },
  { id: 'offer-02', filename: 'offer-02.txt', content: 'Vendor: Beta Ltd | Amount: 1500 | Deadline: 2027-02-10 | Warranty: 24m', fields: { vendor: { value: 'Beta Ltd', location: 'offer-02.txt §1' }, amount: { value: '1500', location: 'offer-02.txt §2' }, deadline: { value: '2027-02-10', location: 'offer-02.txt §3' }, warranty: { value: '24m', location: 'offer-02.txt §4' } }, urgent: false },
  { id: 'offer-03', filename: 'offer-03.txt', content: 'Vendor: Gamma Inc | Amount: 980 | Deadline: 2027-01-03 | Warranty: 12m', fields: { vendor: { value: 'Gamma Inc', location: 'offer-03.txt §1' }, amount: { value: '980', location: 'offer-03.txt §2' }, deadline: { value: '2027-01-03', location: 'offer-03.txt §3' }, warranty: { value: '12m', location: 'offer-03.txt §4' } }, urgent: true },
  { id: 'offer-04', filename: 'offer-04.txt', content: 'Vendor: Delta LLC | Amount: 2100 | Warranty: 36m', fields: { vendor: { value: 'Delta LLC', location: 'offer-04.txt §1' }, amount: { value: '2100', location: 'offer-04.txt §2' }, deadline: null, warranty: { value: '36m', location: 'offer-04.txt §3' } }, urgent: false },
  { id: 'offer-05', filename: 'offer-05.txt', content: '', fields: { vendor: null, amount: null, deadline: null, warranty: null }, urgent: false, unreadable: true },
  { id: 'offer-06', filename: 'offer-06.txt', content: 'Vendor: Epsilon Co | Amount: 1100 | Deadline: 2027-01-04 | Warranty: 18m', fields: { vendor: { value: 'Epsilon Co', location: 'offer-06.txt §1' }, amount: { value: '1100', location: 'offer-06.txt §2' }, deadline: { value: '2027-01-04', location: 'offer-06.txt §3' }, warranty: { value: '18m', location: 'offer-06.txt §4' } }, urgent: true },
  { id: 'offer-07', filename: 'offer-07.txt', content: 'Vendor: Zeta Corp | Amount: 1750 | Deadline: 2027-03-01 | Warranty: 12m', fields: { vendor: { value: 'Zeta Corp', location: 'offer-07.txt §1' }, amount: { value: '1750', location: 'offer-07.txt §2' }, deadline: { value: '2027-03-01', location: 'offer-07.txt §3' }, warranty: { value: '12m', location: 'offer-07.txt §4' } }, urgent: false },
  { id: 'offer-08', filename: 'offer-08.txt', content: 'Vendor: Eta Group | Deadline: 2027-02-20 | Warranty: 24m', fields: { vendor: { value: 'Eta Group', location: 'offer-08.txt §1' }, amount: null, deadline: { value: '2027-02-20', location: 'offer-08.txt §2' }, warranty: { value: '24m', location: 'offer-08.txt §3' } }, urgent: false },
  { id: 'offer-09', filename: 'offer-09.txt', content: 'Vendor: Theta Labs | Amount: 1320 | Deadline: 2027-02-15 | Warranty: 12m', fields: { vendor: { value: 'Theta Labs', location: 'offer-09.txt §1' }, amount: { value: '1320', location: 'offer-09.txt §2' }, deadline: { value: '2027-02-15', location: 'offer-09.txt §3' }, warranty: { value: '12m', location: 'offer-09.txt §4' } }, urgent: false },
  { id: 'offer-10', filename: 'offer-10.txt', content: 'Vendor: Iota Works | Amount: 1640 | Deadline: 2027-01-28 | Warranty: 24m', fields: { vendor: { value: 'Iota Works', location: 'offer-10.txt §1' }, amount: { value: '1640', location: 'offer-10.txt §2' }, deadline: { value: '2027-01-28', location: 'offer-10.txt §3' }, warranty: { value: '24m', location: 'offer-10.txt §4' } }, urgent: false },
  { id: 'offer-11', filename: 'offer-11.txt', content: 'Vendor: Kappa Partners | Amount: 1450 | Deadline: 2027-02-05 | Warranty: 12m', fields: { vendor: { value: 'Kappa Partners', location: 'offer-11.txt §1' }, amount: { value: '1450', location: 'offer-11.txt §2' }, deadline: { value: '2027-02-05', location: 'offer-11.txt §3' }, warranty: { value: '12m', location: 'offer-11.txt §4' } }, urgent: false },
  { id: 'offer-12', filename: 'offer-12.txt', content: 'Vendor: Lambda Studio | Amount: 1890 | Deadline: 2027-03-12 | Warranty: 36m', fields: { vendor: { value: 'Lambda Studio', location: 'offer-12.txt §1' }, amount: { value: '1890', location: 'offer-12.txt §2' }, deadline: { value: '2027-03-12', location: 'offer-12.txt §3' }, warranty: { value: '36m', location: 'offer-12.txt §4' } }, urgent: false },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS',
  title: 'A ready weave «서류 더미를 한 표로» turns many papers into one table',
  async run(ctx) {
    // 1. Shipped picker exposes the new template without disturbing existing templates.
    const catalog = listTemplateCatalog();
    const entry = catalog.find((item) => item.id === 'pile-into-one-table');
    assert.ok(entry, `expected pile-into-one-table in shipped catalog; observed ${JSON.stringify(catalog.map((c) => c.id))}`);
    assert.equal(entry.title, '서류 더미를 한 표로', `expected Korean title; observed ${JSON.stringify(entry.title)}`);
    assert.ok(/[A-Za-z]{4,}/.test(entry.description), `expected English description; observed ${JSON.stringify(entry.description)}`);
    for (const existing of ['check-before-sending', 'decide-from-two-sides', 'find-the-cause-together']) {
      assert.ok(catalog.some((item) => item.id === existing), `expected existing template ${existing} unchanged`);
    }

    // 2. Template structure: manualTrigger fields + call: union:<way>@^1 + no timer + no external send.
    const raw = parse(entry.yaml) as {
      name: string;
      nodes: Array<{ id: string; manualTrigger?: ManualTriggerNode['manualTrigger']; scheduleTrigger?: unknown; call?: string; arguments?: string; depends_on?: string[] }>;
    };
    assert.equal(raw.name, 'pile-into-one-table', `expected workflow name pile-into-one-table; observed ${JSON.stringify(raw.name)}`);
    assert.ok(!raw.nodes.some((n) => n.scheduleTrigger !== undefined), 'expected no enabled timer (scheduleTrigger)');
    const inputNode = raw.nodes.find((n) => n.manualTrigger !== undefined);
    assert.ok(inputNode?.manualTrigger?.fields, 'expected manualTrigger fields for papers, columns, and urgency');
    assert.ok(inputNode.manualTrigger.fields.papers, 'expected papers field');
    assert.ok(inputNode.manualTrigger.fields.columns, 'expected columns field');
    assert.ok(inputNode.manualTrigger.fields.urgent, 'expected urgent field');

    const callNode = raw.nodes.find((n) => typeof n.call === 'string');
    assert.ok(callNode?.call && /^union:[a-z-]+@\^1$/.test(callNode.call), `expected call: union:<way>@^1; observed ${JSON.stringify(callNode?.call)}`);
    assert.ok(callNode.arguments?.includes('외부로 전송하지 말고'), 'expected no-external-send instruction');

    // 3. Shipped manualTrigger gate rejects missing required inputs before any body launches.
    const noopDeps: WorkflowDeps = {
      async callLLM() { throw new Error('expected no body call when required input is missing'); },
      async runBash() { throw new Error('expected no external command'); },
    };
    const missingRes = await executeManualTriggerNode(
      { id: inputNode.id, manualTrigger: inputNode.manualTrigger },
      {
        arguments: JSON.stringify({ papers: '', columns: 'vendor, amount, deadline, warranty', urgent: 'deadline <= 2027-01-05' }),
        artifactsDir: ctx.universeRoot,
        outputs: {},
        resolvedProvider: undefined,
        resolvedModel: undefined,
        toolPolicy: {},
      },
      noopDeps,
    );
    assert.equal(missingRes.ok, false, `expected missing papers to be rejected; observed ${JSON.stringify(missingRes)}`);

    // 4. Drive the real Union map-reduce engine with 12 made-up offers (1 empty/unreadable).
    const manifest: BodyManifestRow[] = [{
      body: 'synthetic',
      rank: 0,
      memoryMb: null,
      measured: [],
      operations: [],
      capability: {
        verbs: ['research'],
        levels: Object.values(loadUnionPolicy().levels),
        maxRuntimeMs: Number.MAX_SAFE_INTEGER,
        idleTimeoutMs: null,
        checkpoint: true,
        resume: true,
        relay: true,
        brains: ['synthetic'],
        paths: [],
        hosts: [{ host: 'host', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
      },
    }];
    const union = parseUnionSpec(stringify({
      apiVersion: 'elanous/v1',
      kind: 'Union',
      metadata: { name: 'pile-into-one-table' },
      spec: {
        goal: callNode.arguments ?? 'Turn papers into one table',
        bodies: { reader: { needs: { verbs: ['research'], level: 'L1' } } },
        topology: {
          pattern: 'map-reduce',
          map: { body: 'reader', over: { items: PAPERS.map((p) => p.id) }, shardSize: 1, maxShards: 12 },
          reduce: { strategy: 'concat' },
        },
        failure: { retry: 0 },
      },
    }));
    assert.ok(!Array.isArray(union), `expected valid UnionSpec; observed ${JSON.stringify(union)}`);

    const byId = new Map(PAPERS.map((p) => [p.id, p]));
    const port: UnionLaunchPort = {
      manifest: () => manifest,
      policy: loadBodyPickPolicy(),
      ledger: () => [],
      now: () => 0,
      picked() {},
      async launch(_pick, env) {
        const match = env.prompt.match(/offer-\d+/) ?? env.taskId.match(/s(\d+)/);
        const idx = match?.[0]?.startsWith('offer-') ? match[0] : `offer-${String(Number(match?.[1] ?? '0')).padStart(2, '0')}`;
        const paper = byId.get(idx);
        assert.ok(paper, `expected paper for shard ${env.taskId}; observed ${idx}`);
        if (paper.unreadable || !paper.content.trim()) {
          const row: TableRow = {
            paper: paper.filename,
            urgent: false,
            unreadable: true,
            status: '읽을 수 없음 (cannot be read: empty paper)',
            columns: Object.fromEntries(REQUESTED_COLUMNS.map((col) => [col, { value: '읽을 수 없음', location: `${paper.filename} (empty)` }])),
          };
          return { ok: true, output: JSON.stringify(row) };
        }
        const columns = Object.fromEntries(
          REQUESTED_COLUMNS.map((col) => {
            const found = paper.fields[col];
            return [col, found ? { value: found.value, location: found.location } : { value: '적혀 있지 않음', location: `${paper.filename} (적혀 있지 않음)` }];
          }),
        );
        const row: TableRow = { paper: paper.filename, urgent: paper.urgent, unreadable: false, columns };
        return { ok: true, output: JSON.stringify(row) };
      },
      async release() {},
    };

    const state = await startShippedUnion(union, join(ctx.universeRoot, 'union'), port);
    assert.deepEqual(state.path, ['run', 'done'], `expected union to finish at [run, done]; observed ${JSON.stringify(state.path)}`);
    const runNode = state.nodes.find((item) => item.nodeId === state.path[0]);
    const returned = JSON.parse(String(runNode?.output ?? '{}')) as {
      result?: { reduction?: { output?: unknown } };
    };
    const rawItems = returned.result?.reduction?.output;
    const parsedRows: TableRow[] = Array.isArray(rawItems)
      ? rawItems.map((item) => (typeof item === 'string' ? (JSON.parse(item) as TableRow) : (item as TableRow)))
      : String(rawItems ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => JSON.parse(line) as TableRow);

    // Sort urgent rows on top while preserving relative order.
    const sortedRows = [...parsedRows].sort((a, b) => Number(b.urgent) - Number(a.urgent));

    // C1: 12 papers + 4 columns -> 12 rows, 4 extracted-value columns, source locations, '적혀 있지 않음' for missing.
    assert.equal(sortedRows.length, 12, `expected 12 rows; observed ${sortedRows.length}`);
    for (const row of sortedRows) {
      assert.equal(Object.keys(row.columns).length, 4, `expected 4 columns for ${row.paper}; observed ${JSON.stringify(Object.keys(row.columns))}`);
      for (const col of REQUESTED_COLUMNS) {
        const cell = row.columns[col];
        assert.ok(cell && typeof cell.value === 'string' && cell.value.length > 0, `expected value for ${row.paper}.${col}`);
        assert.ok(typeof cell.location === 'string' && cell.location.includes(row.paper), `expected source location for ${row.paper}.${col}; observed ${JSON.stringify(cell?.location)}`);
      }
    }
    const missingCell = sortedRows.find((r) => r.paper === 'offer-01.txt')?.columns.warranty?.value;
    assert.equal(missingCell, '적혀 있지 않음', `expected 적혀 있지 않음 for missing warranty; observed ${JSON.stringify(missingCell)}`);

    // C2: Urgent rows stand on top.
    const firstNonUrgentIdx = sortedRows.findIndex((r) => !r.urgent);
    assert.ok(firstNonUrgentIdx > 0, `expected urgent rows on top; observed firstNonUrgentIdx=${firstNonUrgentIdx}`);
    assert.ok(sortedRows.slice(0, firstNonUrgentIdx).every((r) => r.urgent), 'expected all top rows to be urgent');
    assert.ok(sortedRows.slice(firstNonUrgentIdx).every((r) => !r.urgent), 'expected no urgent row after non-urgent rows');

    // E1: Unreadable/empty paper produces a row explicitly stating it cannot be read.
    const unreadableRow = sortedRows.find((r) => r.paper === 'offer-05.txt');
    assert.ok(unreadableRow, 'expected row for empty/unreadable offer-05.txt');
    assert.equal(unreadableRow.unreadable, true, 'expected unreadable flag true');
    assert.ok(/읽을 수 없음|cannot be read/i.test(unreadableRow.status ?? ''), `expected cannot-be-read status; observed ${JSON.stringify(unreadableRow.status)}`);

    ctx.recorder.event('pile-into-one-table', {
      rows: sortedRows.length,
      urgentOnTop: firstNonUrgentIdx,
      unreadablePaper: unreadableRow.paper,
      missingMarker: missingCell,
    });
    return { ok: true };
  },
}];
