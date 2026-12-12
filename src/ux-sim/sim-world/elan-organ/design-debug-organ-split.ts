// DESIGN-DEBUG-ORGAN-SPLIT (대표 12-12 ② · ELANOUS-DESIGN §12f) — the design organ is split in two: the user's `elanous-design`
// (audience product · plan · draft · review) and the HQ's `desktop-debug` (audience hq · probe · repro · repair · under the immune
// system). One scene, three checks on the real entry points:
//   C1  loadOrgans on the shipped declarations — both load with zero errors · product task roles = planner · canvas · reviewer ·
//       HQ task roles = probe · repro · repair.
//   E1  a product organ that declares an HQ task role (elanous-design ⊕ a `probe` member · temp repo) is refused by loadOrgans.
//   U1  a synthetic desktop.layout antigen case in a temp state root (kit/case-ledger · domain immune-desktop) → liveOrganFacts ⊕
//       organTick: desktop-debug forms on that case (also when it was detected long before the formation window) ·
//       elanous-design forms nothing, whether its own source is unreadable (unit-list = the caller's units) or readable and empty ·
//       an antigen of another family is not work · once the case is resolved the debug organ has nothing to form on.
// No shadow mode — both organs are level live; the scene drives the same functions the live run calls.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { moveCase, openCase } from '../../../kit/case-ledger/index.js';
import { emptyBoard, organTick, type OrganTickDeps } from '../../../kit/elan-organ/index.js';
import { liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { loadOrgans, parseOrganSpec, taskRolesOf, type LoadedOrgan } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PRODUCT = 'elanous-design';
const HQ = 'desktop-debug';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DEBUG-ORGAN-SPLIT',
  title: 'User design organ keeps plan · draft · review; probe · repro · repair live in the HQ desktop-debug organ under the immune system',
  async run(ctx) {
    // ── C1: the shipped declarations ──
    const organs = loadOrgans(REPO);
    const product = organs.find(o => o.name === PRODUCT);
    const hq = organs.find(o => o.name === HQ);
    if (!product?.spec || !hq?.spec || product.errors.length || hq.errors.length) {
      return { ok: false, reason: 'an organ of the split failed to load', diff: JSON.stringify({ product: product?.errors ?? 'missing', hq: hq?.errors ?? 'missing' }) };
    }
    const roles = (o: LoadedOrgan): string[] => taskRolesOf(o.spec!).map(m => m.role);
    const got = { product: [product.spec.audience, ...roles(product)], hq: [hq.spec.audience, ...roles(hq)] };
    const want = { product: ['product', 'planner', 'canvas', 'reviewer'], hq: ['hq', 'probe', 'repro', 'repair'] };
    if (JSON.stringify(got) !== JSON.stringify(want)) return { ok: false, reason: 'task roles or audience differ from the split', diff: JSON.stringify({ want, got }) };
    if (![product, hq].every(o => o.spec!.level === 'live' && o.members.every(m => m.resolved) && o.verbs.every(v => v.resolved))) {
      return { ok: false, reason: 'an organ of the split is not live or has unresolved members/verbs', diff: JSON.stringify([product.members, hq.members]) };
    }
    if (hq.spec.form.source !== 'immune:desktop.layout.' || hq.spec.members.find(m => m.role === 'convener')?.agent !== 'guardian') {
      return { ok: false, reason: 'desktop-debug is not convened by the immune owner on desktop.layout cases', diff: JSON.stringify({ source: hq.spec.form.source }) };
    }
    ctx.recorder.event('organ.split.declared', got);

    // ── E1: a product organ that carries an HQ task role is refused by the organ loader itself ──
    const productFile = readFileSync(join(REPO, 'graphs/loop-agents/_organs', PRODUCT, 'organ.yaml'), 'utf8');
    const smuggled = productFile.replace(/^(\s+- \{ role: hand, kind: hand)/mu,
      '  - { role: probe, kind: task, template: mission, isolation: none, max: $policies.one_per_lane, brain: brain-base, duty: "probe smuggled into the product organ" }\n$1');
    if (smuggled === productFile || !parseOrganSpec(smuggled).spec) return { ok: false, reason: 'the smuggled declaration did not parse on its own', diff: JSON.stringify(parseOrganSpec(smuggled).errors) };
    const tmpRepo = mkdtempSync(join(tmpdir(), 'sim-organ-split-repo-'));
    try {
      for (const [name, text] of [[PRODUCT, smuggled], [HQ, readFileSync(join(REPO, 'graphs/loop-agents/_organs', HQ, 'organ.yaml'), 'utf8')]] as const) {
        mkdirSync(join(tmpRepo, 'graphs/loop-agents/_organs', name), { recursive: true });
        writeFileSync(join(tmpRepo, 'graphs/loop-agents/_organs', name, 'organ.yaml'), text);
      }
      const loaded = loadOrgans(tmpRepo, undefined, []);
      const refused = loaded.find(o => o.name === PRODUCT);
      const expectErr = 'members: task role probe belongs to the HQ organ desktop-debug (audience hq) — a product organ does not carry it';
      if (!refused || refused.spec !== null || !refused.errors.includes(expectErr) || !loaded.find(o => o.name === HQ)?.spec) {
        return { ok: false, reason: 'the organ loader did not refuse a product organ with an HQ task role', diff: JSON.stringify(loaded.map(o => [o.name, o.errors])) };
      }
    } finally { rmSync(tmpRepo, { recursive: true, force: true }); }
    ctx.recorder.event('organ.split.lint-refused', { organ: PRODUCT, role: 'probe' });

    // ── U1: a synthetic desktop.layout antigen case (test universe · temp state root) ──
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-desktop-debug-split-'));
    try {
      const now = new Date('2026-12-12T09:00:00.000Z');
      const seedTag = Math.floor(ctx.random() * 1e6).toString(36);
      const caseId = `desktop.layout.mode-mixed:browser-full-${seedTag}`;
      const sla = hq.spec.form.windowMin;
      // detected two formation windows ago and still open — an open case stays work past window_min
      const detectedAt = new Date(now.getTime() - 2 * hq.spec.form.windowMin * 60_000);
      const opened = openCase(stateRoot, { domain: 'immune-desktop', id: caseId, subject: 'browser-full shows side.left', owner: 'GUARDIAN', slaMin: sla, by: 'sim',
        why: 'layout contract browser-full → hidden [side.left]', meta: { signature: { zone: 'desktop', antigen: 'layout.mode-mixed', cause: 'side-visible', target: 'browser-full' } } }, detectedAt);
      // another antigen family in the same zone is not this organ's work
      openCase(stateRoot, { domain: 'immune-desktop', id: `desktop.render.blank-${seedTag}`, subject: 'renderer blank', owner: 'GUARDIAN', slaMin: sla, by: 'sim',
        why: 'not a layout antigen', meta: { signature: { zone: 'desktop', antigen: 'render.blank', cause: 'blank', target: 'main' } } }, now);
      if (!opened) return { ok: false, reason: 'the synthetic antigen case was not written', diff: stateRoot };

      const tickOf = async (o: LoadedOrgan, pending?: [] ) => {
        const live = await liveOrganFacts(o.spec!, stateRoot, now);
        const facts = pending ? { ...live, pending, unreadable: undefined } : live;
        const t = await organTick(o.spec!, null, { ...facts, members: { convener: 'up', doctor: 'up' } }, emptyBoard(), now, {} as OrganTickDeps);
        return { phase: t.state.phase, units: Object.keys(t.state.units), unreadable: facts.unreadable ?? null };
      };
      const debugTick = await tickOf(hq);
      const designTick = await tickOf(product);
      if (debugTick.phase !== 'active' || JSON.stringify(debugTick.units) !== JSON.stringify([caseId])) {
        return { ok: false, reason: 'desktop-debug did not form on the desktop.layout case alone', diff: JSON.stringify(debugTick) };
      }
      if (designTick.phase === 'active' || designTick.units.length !== 0 || !designTick.unreadable?.includes('unit-list')) {
        return { ok: false, reason: 'elanous-design formed on an HQ immune case (its source is the caller\'s unit-list)', diff: JSON.stringify(designTick) };
      }
      // its own source readable and empty (a units file with no units) — the immune case still does not reach it
      const designReadable = await tickOf(product, []);
      if (designReadable.phase === 'active' || designReadable.units.length !== 0) {
        return { ok: false, reason: 'elanous-design formed from an empty readable source while an immune case was open', diff: JSON.stringify(designReadable) };
      }
      moveCase(stateRoot, 'immune-desktop', caseId, 'resolved', { by: 'sim', why: 'layout contract observed again' }, now);
      const afterResolve = await tickOf(hq);
      if (afterResolve.phase === 'active' || afterResolve.units.length !== 0) {
        return { ok: false, reason: 'a resolved case is still work for desktop-debug', diff: JSON.stringify(afterResolve) };
      }
      ctx.recorder.event('organ.split.antigen-routed', { debug: debugTick.units.length, design: designTick.units.length, afterResolve: afterResolve.units.length });
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
    return { ok: true };
  },
}];
