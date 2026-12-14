import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openCase } from '../../../kit/case-ledger/index.js';
import { emptyBoard, organTick } from '../../../kit/elan-organ/index.js';
import { liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { loadOrgans, taskRolesOf } from '../../../kit/elan-organ/spec.js';
import { refillHome, runSupplyRefill, type RefillWorld } from '../../../kit/supply-refill/live.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const id = 'DESIGN-ORGAN-DEBUG-ELANS';
const version = '0.4.13';
const organPath = 'graphs/loop-agents/_organs/desktop-debug/organ.yaml';
const now = new Date('2026-12-13T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Design debug Elans for the 0.4.13 DSP refill cell',
  async run(ctx) {
    const organs = loadOrgans(resolve(import.meta.dir, '../../../..'));
    const design = organs.find(organ => organ.name === 'elanous-design');
    const debug = organs.find(organ => organ.name === 'desktop-debug');
    if (!design?.spec || !debug?.spec || design.errors.length || debug.errors.length) {
      return { ok: false, reason: 'Design organ declarations failed to load', diff: JSON.stringify([design?.errors, debug?.errors]) };
    }
    const spec = debug.spec;
    const declaration = {
      productAudience: design.spec.audience,
      productRoles: taskRolesOf(design.spec).map(role => role.role),
      audience: spec.audience,
      level: spec.level,
      source: spec.form.source,
      convener: spec.members.find(member => member.role === 'convener')?.agent,
      supervisor: spec.supervisor?.ref,
      tasks: taskRolesOf(spec).map(({ role, template, brain, isolation }) => [role, template, brain, isolation]),
      resolved: debug.members.every(member => member.resolved),
    };
    const expected = {
      productAudience: 'product',
      productRoles: ['planner', 'canvas', 'reviewer'],
      audience: 'hq',
      level: 'live',
      source: 'immune:desktop.layout.',
      convener: 'guardian',
      supervisor: 'run-doctor',
      tasks: [
        ['probe', 'mission', 'brain-base', 'none'],
        ['repro', 'mission', 'brain-base', 'worktree'],
        ['repair', 'dev-mission', 'brain-base', 'worktree'],
      ],
      resolved: true,
    };
    if (JSON.stringify(declaration) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Design debug roles differ from §12f', diff: JSON.stringify(declaration) };
    }
    ctx.recorder.event('design-debug.declared', declaration);

    const tick = async () => {
      const facts = await liveOrganFacts(spec, ctx.universeRoot, now);
      return organTick(spec, null, { ...facts, members: { convener: 'up', doctor: 'up' } }, emptyBoard(), now, {});
    };
    const empty = await tick();
    if (empty.line !== 'dormant · 0 unit(s) in 1440m < 1' || empty.moves.length || Object.keys(empty.state.units).length) {
      return { ok: false, reason: 'Empty immune ledger did not leave the organ dormant', diff: empty.line };
    }
    const caseId = 'desktop.layout.mode-mixed:browser-full';
    const antigen = openCase(ctx.universeRoot, {
      domain: 'immune-desktop', id: caseId, subject: 'Browser-full shows the left panel',
      owner: 'GUARDIAN', slaMin: 60, by: 'sim', why: 'Layout contract requires the left panel to be hidden',
    }, now);
    const active = await tick();
    if (!antigen || active.state.phase !== 'active' || JSON.stringify(Object.keys(active.state.units)) !== '["desktop.layout.mode-mixed:browser-full"]') {
      return { ok: false, reason: 'Desktop layout case did not convene the debug organ', diff: active.line };
    }
    ctx.recorder.event('design-debug.convened', { caseId, phase: active.state.phase });

    const cell: ChecklistItem = {
      id, title: '[OP] DESIGN-ORGAN-DEBUG-ELANS', status: 'yellow', dispatchKind: 'code',
      owner: 'OP', priority: 'P1', updatedAt: '', updatedBy: 'BRD',
      body: `Target paths: ${organPath}`,
      doneCriterion: 'Design debug probe, reproduction, and repair Elan YAML (§12f)',
    };
    const boardWrites: string[] = [];
    const devices: RefillWorld = {
      now: () => now,
      boards: () => [{ version, items: [cell] }],
      git: args => args[0] === 'ls-tree' ? organPath : '',
      openPrs: () => [],
      hotFiles: () => [],
      setCellBody: (release, cellId) => { boardWrites.push(`${release}/${cellId}`); },
    };
    const ledgerPath = (root: string) => join(root, 'loop-agents/fleet-conductor/ledger.json');
    const emptyLedger = '{"goals":{}}';
    const createLedger = (root: string) => {
      mkdirSync(join(root, 'loop-agents/fleet-conductor'), { recursive: true });
      writeFileSync(ledgerPath(root), emptyLedger);
    };
    const edges = [
      { name: 'empty-ledger', ledger: false, overrides: {}, status: 'unknown', reason: 'unobservable: conductor ledger' },
      { name: 'missing-cell', ledger: true, overrides: { boards: () => [{ version, items: [] }] }, status: 'exhausted', reason: 'no pinnable cell (candidates 0' },
      { name: 'no-response', ledger: true, overrides: { git: () => null }, status: 'unknown', reason: 'unobservable: origin/main log' },
      { name: 'permission-denied', ledger: true, overrides: { openPrs: () => null }, status: 'unknown', reason: 'unobservable: open PR list' },
    ];
    for (const edge of edges) {
      const root = join(ctx.universeRoot, edge.name);
      if (edge.ledger) createLedger(root);
      const { result, line } = await runSupplyRefill(root, { ...devices, ...edge.overrides });
      const path = ledgerPath(root);
      const after = existsSync(path) ? readFileSync(path, 'utf8') : null;
      const pins = JSON.parse(readFileSync(join(refillHome(root), 'pins.json'), 'utf8'));
      if (result.status !== edge.status || !line.includes(edge.reason) || line.includes('\n') ||
          result.injected.length || boardWrites.length || Object.keys(pins).length || after !== (edge.ledger ? emptyLedger : null)) {
        return { ok: false, reason: `${edge.name} did not refuse without changing the board or conductor queue`, diff: line };
      }
      ctx.recorder.event('design-debug.refill-refused', { edge: edge.name, line });
    }

    createLedger(ctx.universeRoot);
    const { line, result } = await runSupplyRefill(ctx.universeRoot, devices);
    const ledger = JSON.parse(readFileSync(ledgerPath(ctx.universeRoot), 'utf8'));
    const row = ledger.goals['DESIGN-ORGAN-DEBUG-ELANS'];
    if (JSON.stringify(result.injected) !== '["DESIGN-ORGAN-DEBUG-ELANS"]' ||
        row?.status !== 'verified' || row.version !== '0.4.13' || row.priority !== 'P1' || JSON.stringify(row.files) !== '["graphs/loop-agents/_organs/desktop-debug/organ.yaml"]' ||
        JSON.stringify(boardWrites) !== '["0.4.13/DESIGN-ORGAN-DEBUG-ELANS"]') {
      return { ok: false, reason: 'DSP refill did not pin the release cell to the debug organ YAML', diff: line };
    }
    ctx.recorder.event('design-debug.refill', { version, cell: id, line });
    return { ok: true };
  },
}];
