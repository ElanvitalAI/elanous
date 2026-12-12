// WEAVE-ORGAN-SUPERVISOR proof (universe ops-synthetic · WEAVE-DYNAMIC-ELAN §2e · §9-3): a captain proposes to the weave that
// called its organ. C1 — only a weave-head chip (supervisors row loop:<organ>-captain@1 · primary · run · elanous.dev/arg · the
// operation) lets a proposal through the ARG door's rule; an outside effect becomes a card. E1 — no chip → refused with the reason,
// the weave unchanged. U1 — a real aggregate@1 run whose check fails → the captain proposes a source check → applied run-local at
// L0 (the canonical weave is untouched; the run-local weave passes the apply gate). Seeds: chip × proposal type.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseAggregateSpec, runAggregate } from './aggregate-package.js';
import type { ArtifactEnvelope } from './artifact.js';
import { captainProposalFromAggregate, captainRef, decideCaptainProposal, loadWeaveCaptainPolicy, type CaptainDecisionPorts, type CaptainProposal } from './weave-supervisor.js';

setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
const policy = loadWeaveCaptainPolicy();

const CHIP = { full: `\nsupervisors:\n  - { ref: 'loop:research-captain@1', role: primary, scope: run, authority: [add-node], requires: [elanous.dev/arg] }\n`,
  hitl: `\nsupervisors:\n  - { ref: 'loop:research-captain@1', role: primary, scope: run, authority: [hitl] }\n`,
  noArg: `\nsupervisors:\n  - { ref: 'loop:research-captain@1', role: primary, scope: run, authority: [add-node] }\n`,
  observer: `\nsupervisors:\n  - { ref: 'loop:research-captain@1', role: observer, scope: run, authority: [add-node], requires: [elanous.dev/arg] }\n`,
  none: '' } as const;
type Chip = keyof typeof CHIP;

const weave = (chip: Chip) => `# the research weave the canvas opened
apiVersion: elanous.dev/graph/v2
graph: { id: research-to-wiki, version: 1.0.0, layer: flow, purpose: research topics into a wiki page }
entry: organ
nodes:
  - { id: organ, type: subgraph, call: 'organ:research@^1', budget: { inner_steps: 4 } }
  - { id: ask, type: gate }
edges:
  - { from: organ, on: outcome, map: { done: done, needs-human: ask, failed: failed } }
  - { from: ask, on: outcome, map: { ok: failed, failed: failed } }
terminal: [done, failed]${CHIP[chip]}`;

function ports(seen: { cards: string[] } = { cards: [] }): CaptainDecisionPorts & { root: string } {
  const root = mkdtempSync(join(tmpdir(), 'weave-captain-'));
  roots.push(root);
  return { root, policy, now: () => new Date('2026-12-12T05:00:00.000Z'),
    raiseCard: (c) => { seen.cards.push(c.ref); return { id: `card-${seen.cards.length}` }; } };
}
const ledger = (root: string) => readFileSync(join(root, 'graph-supervisors', 'weave-captain-proposals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const proposal = (type: string, extra: Partial<CaptainProposal['node']> = {}): CaptainProposal =>
  ({ organ: 'research', after: 'organ', operation: 'add-node', node: { id: `organ-${type}`, type, ...extra }, why: 'synthetic' });

/** A real aggregate@1 run over two parts whose headline numbers disagree → the package check fails. */
async function failingAggregate(root: string) {
  const { spec, errors } = parseAggregateSpec({ package: { id: 'research-package', title: 'Research package',
    parts: [{ role: 'collector', artifact: 'collector.notes', required: true }, { role: 'writer', artifact: 'writer.page', required: true }] },
  checks: [{ id: 'headline', label: 'Headline — page vs notes', left: 'writer.page.headline_value', op: 'eq', right: 'collector.notes.headline_value', owner: 'writer' }],
  conflict: { site: 'elan.organ.aggregate-conflict', max_reassign: '$policies.max_reassign' } }, { max_reassign: 0 });
  if (!spec) throw new Error(errors.join(' · '));
  const env = (role: string, id: string, v: number): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `/sim/${id}.md`,
    producedBy: { elan: role, template: 'sim', role }, version: 1, facts: { headline_value: v } });
  return runAggregate({ spec, parts: { collector: [env('collector', 'collector.notes', 3)], writer: [env('writer', 'writer.page', 2)] }, root, runId: 'u1' });
}

test('U1: a real aggregate@1 check fails → the captain proposes a source check → granted chip → applied run-local at L0, canonical untouched', async () => {
  const p = ports();
  const aggregate = await failingAggregate(p.root);
  expect(aggregate.checks.some((c) => !c.ok)).toBe(true);
  const prop = captainProposalFromAggregate('research', 'organ', aggregate, policy);
  expect(prop).toMatchObject({ operation: 'add-node', node: { id: 'organ-source-check', type: 'verify' } });
  const canonical = weave('full');
  const d = decideCaptainProposal(canonical, prop!, p);
  expect(d.disposition).toBe('applied-run-local');
  if (d.disposition !== 'applied-run-local') throw new Error(d.why);
  expect(d.tier).toBe('L0');
  const local = parse(d.weaveYaml) as { nodes: Array<{ id: string }>; edges: Array<{ from: string; map?: Record<string, string> }> };
  expect(local.nodes.map((n) => n.id)).toEqual(['organ', 'organ-source-check', 'ask']);
  expect(local.edges.find((e) => e.from === 'organ')!.map!.done).toBe('organ-source-check');
  expect(local.edges.find((e) => e.from === 'organ-source-check')!.map).toEqual({ done: 'done', rework: 'failed', 'needs-human': 'failed', failed: 'failed' });
  expect(d.weaveYaml.startsWith('# the research weave the canvas opened')).toBe(true);
  expect(canonical).toBe(weave('full')); // nothing writes the canonical weave
  expect(ledger(p.root)).toMatchObject([{ weave: 'research-to-wiki', by: captainRef('research'), disposition: 'applied-run-local' }]);
});

test('E1: a weave without a chip → the captain proposal is refused with the reason · the weave unchanged · one ledger row', async () => {
  const p = ports();
  const canonical = weave('none');
  const file = join(p.root, 'weave.yaml');
  writeFileSync(file, canonical);
  const d = decideCaptainProposal(readFileSync(file, 'utf8'), proposal('verify'), p);
  expect(d).toMatchObject({ disposition: 'refused' });
  expect(d.why).toMatch(/grants loop:research-captain@1 no supervisor chip \(default: none\)/u);
  expect(readFileSync(file, 'utf8')).toBe(canonical);
  expect(ledger(p.root)).toHaveLength(1);
});

test('a chip that does not carry the operation through the ARG rule is refused: hire default (hitl) · no elanous.dev/arg · observer', () => {
  for (const chip of ['hitl', 'noArg', 'observer'] as const) {
    const d = decideCaptainProposal(weave(chip), proposal('verify'), ports());
    expect(d.disposition).toBe('refused');
    expect(d.why).toMatch(/does not authorize add-node/u);
  }
});

test('an outside effect becomes a card (never applied) — even with the chip; above L0 internal is a card too', () => {
  const seen = { cards: [] as string[] };
  const p = ports(seen);
  for (const node of [{ type: 'notify', to: 'outside' }, { type: 'execute' }, { type: 'store', scope: 'shared' }, { type: 'app-publish' }]) {
    const d = decideCaptainProposal(weave('full'), proposal(node.type, node), p);
    expect(d.disposition).toBe('card');
    expect(d.why).toMatch(/outside effect/u);
  }
  const make = decideCaptainProposal(weave('full'), proposal('make'), p);
  expect(make).toMatchObject({ disposition: 'card' });
  expect(make.why).toMatch(/above tier L0/u);
  // notify to the owner is internal — but notify is not an L0 read-only type → a card, not applied
  expect(decideCaptainProposal(weave('full'), proposal('notify', { to: 'owner' }), p).disposition).toBe('card');
  expect(seen.cards).toHaveLength(6);
});

test('the proposal goes only after the node that called this organ — another organ\'s node or a plain node is refused, weave unchanged', () => {
  const two = weave('full').replace("  - { id: ask, type: gate }", "  - { id: other, type: subgraph, call: 'organ:stock@^1', budget: { inner_steps: 4 } }\n  - { id: ask, type: gate }")
    .replace("  - { from: ask,", "  - { from: other, on: outcome, map: { done: done, needs-human: ask, failed: failed } }\n  - { from: ask,");
  for (const after of ['other', 'ask']) {
    const p = ports();
    const file = join(p.root, 'weave.yaml');
    writeFileSync(file, two);
    const d = decideCaptainProposal(readFileSync(file, 'utf8'), { ...proposal('verify'), after }, p);
    expect(d.disposition).toBe('refused');
    expect(d.why).toMatch(/is not the node that called organ research/u);
    expect(readFileSync(file, 'utf8')).toBe(two); // the canonical weave file is unchanged
    expect(ledger(p.root)).toMatchObject([{ disposition: 'refused', after }]);
  }
});

test('a weave with no failed terminal: the check proposal is refused (a failing check never takes the success path)', () => {
  const noFailed = weave('full').replace('terminal: [done, failed]', 'terminal: [done]').replace(/failed: failed/gu, 'failed: done');
  const d = decideCaptainProposal(noFailed, proposal('verify'), ports());
  expect(d.disposition).toBe('refused');
  expect(d.why).toMatch(/no failed terminal/u);
});

// ── 대표 «시뮬 많이» — seeds: chip × proposal type → the disposition follows the rule; the canonical weave never changes ──────
function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const CHIPS: readonly Chip[] = ['none', 'hitl', 'noArg', 'observer', 'full'];
const NODES: ReadonlyArray<CaptainProposal['node']> = [{ id: 'x', type: 'verify' }, { id: 'x', type: 'watch' }, { id: 'x', type: 'research' },
  { id: 'x', type: 'make' }, { id: 'x', type: 'execute' }, { id: 'x', type: 'notify', to: 'outside' }, { id: 'x', type: 'store', scope: 'shared' }];
const L0 = new Set(policy.l0Types);
const expected = (chip: Chip, node: CaptainProposal['node']): string => {
  if (chip !== 'full') return 'refused';
  if (['execute', 'app-publish'].includes(node.type) || (node.type === 'notify' && node.to !== 'owner') || (node.type === 'store' && node.scope === 'shared')) return 'card';
  return L0.has(node.type) ? 'applied-run-local' : 'card';
};
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const table: Array<{ seed: number; chip: Chip; type: string; disposition: string; pass: boolean }> = [];
for (const seed of SEEDS) {
  test(`seeded scene ${seed}: chip × proposal → refused | card | applied-run-local by the rule`, () => {
    const r = prng(seed * 104729);
    const chip = CHIPS[Math.floor(r() * CHIPS.length)]!;
    const node = { ...NODES[Math.floor(r() * NODES.length)]!, id: `organ-n${seed}` };
    const canonical = weave(chip);
    const d = decideCaptainProposal(canonical, { organ: 'research', after: 'organ', operation: 'add-node', node, why: `seed ${seed}` }, ports());
    const pass = d.disposition === expected(chip, node) && canonical === weave(chip)
      && (d.disposition !== 'applied-run-local' || (parse(d.weaveYaml) as { nodes: Array<{ id: string }> }).nodes.some((n) => n.id === node.id));
    table.push({ seed, chip, type: node.type, disposition: d.disposition, pass });
    expect(pass).toBe(true);
  });
}

test('seeded scene table', () => {
  console.log(`[weave-supervisor] scenes=${table.length} passed=${table.filter((t) => t.pass).length}\n${table.map((t) => `seed ${t.seed} chip ${t.chip} ${t.type} → ${t.disposition} ${t.pass ? 'ok' : 'FAIL'}`).join('\n')}`);
  expect(table.length).toBe(SEEDS.length);
});
