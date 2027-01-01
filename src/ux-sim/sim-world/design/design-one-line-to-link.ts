// DESIGN-ONE-LINE-TO-LINK-SCENE (0.4.13 P0 · ELANOUS-DESIGN §4 · WEAVE-DYNAMIC-ELAN scenario ③ · WORKFLOW-CANVAS §27-3 public gate).
//
// S: the design organ, the comparison card, apply-to-code and the app publish preset each have their own proof, apart.
// C: the public gate demo is ONE story — «행사 안내 페이지» in one line → two drafts → a person picks → code changes → a link.
// Q: does that story run end to end on the real engines, and fail honestly when the generator fails?
// A: one design-world scene. A real runGraph runs the weave graphs/demo/design-one-line (organ node `organ:elanous-design@^1`
//    driven by the real organ engine over a synthetic generator · pick = a person node · apply = the real applyToCode), then
//    the installed app-publish-preview preset (PR APP-PUBLISH-PREVIEW-PRESET) promotes the applied project to one link.
//    Edges: generator failure → `needs-human` · link 0 · cost rows 0 / preview rejected → rework at build · the previous
//    version keeps serving.
//
// 세 얼굴: 관측 = the weave run (path · unitCalls) ⊕ the preset run ⊕ the synthetic cost ledger / 판단 근거 = organ.yaml
//          `boundary.exits` ⊕ the person's pick / 수복과 인계 = needs-human person node (no apply, no link) · reject → rework.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyToCode } from '../../../../apps/desktop/src/design/apply-to-code.js';
import { pickRequest, type AlternativeCard } from '../../../../apps/pwa/src/components/workflows/alternatives.js';
import { pickMark } from '../../../graph-v2/author/alternatives.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT, toNotifyOutboundMessage } from '../../../graph-runner/capability-providers/notify.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
} from '../../../graph-runner/capabilities.js';
import { decideGraphApproval, runGraph, type GraphRunOptions, type GraphRunState } from '../../../graph-runner/runner.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { loadOrgans, parseOrganSpec, taskRolesOf, type OrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { createPresetWorld, nodeOutput } from '../ops/app-publish-preview-preset.js';
import { createNexusPresetWorld, getLink } from '../ops/app-publish-preview-nexus.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'DESIGN-ONE-LINE-TO-LINK-SCENE';
export const WEAVE_PATH = resolve(import.meta.dir, '../../../../graphs/demo/design-one-line/design-one-line.yaml');
export const ONE_LINE = '행사 안내 페이지 시안 두 개 만들어서 고른 걸로 링크까지';
const ORGAN_ID = 'elanous-design';
const T0 = Date.parse('2026-12-12T00:00:00.000Z');
const BASE_CSS = ':root { --accent: #444444; --radius: 4px; }\n.event-title { font-size: 28px; }\n';

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

export interface Draft { readonly unit: string; readonly label: 'A' | 'B'; readonly accent: string; readonly radius: string; readonly titleSize: string }
interface Seen { starts: number; brains: string[]; costRows: Array<{ unit: string; credits: number }> }

function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const hex = (r: () => number) => `#${Math.floor(r() * 0xffffff).toString(16).padStart(6, '0')}`;

/** The synthetic generator behind the organ's canvas Elans (stands in for the brain · codex-only profile · no Claude path). */
export function syntheticDesignDeps(spec: OrganSpec, world: { seed: number; providerFails: boolean; emptyPackage: boolean; authorizeGenerator?: () => Promise<void> }, seen: Seen, generated: Map<string, Draft>, root: string): LiveOrganDeps {
  let state: OrganState | null = null;
  let board = emptyBoard();
  let minutes = 0;
  const r = prng(world.seed * 104729);
  return {
    door: { async open(_need, _brain, start) { const h = await start(); return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h }; }, release() {} },
    async start(req) {
      seen.starts += 1;
      if (world.providerFails) return { elan: `elan-${req.lease}`, done: Promise.resolve<LiveElanEnd>({ verdict: 'failed', reason: 'synthetic design provider failed', artifacts: [] }) };
      await world.authorizeGenerator?.();
      for (const unit of req.units) {
        const label = unit.id === 'draft-a' ? 'A' : 'B';
        generated.set(label, { unit: unit.id, label, accent: hex(r), radius: `${4 + Math.floor(r() * 12)}px`, titleSize: `${28 + Math.floor(r() * 16)}px` });
        seen.costRows.push({ unit: unit.id, credits: 1 });
      }
      const artifact: ArtifactEnvelope = { apiVersion: 'elanous/elan-artifact@1', id: 'canvas.drafts', kind: 'page',
        title: req.goal.slice(0, 40), path: `/sim/${req.lease}.html`, producedBy: { elan: req.lease, template: req.template, role: req.role },
        version: 1, facts: world.emptyPackage ? { drafts: 0 } : draftFacts(generated) };
      return { elan: `elan-${req.lease}`, done: Promise.resolve<LiveElanEnd>({ verdict: 'done', reason: 'ok', artifacts: [artifact] }) };
    },
    brainOf: () => { seen.brains.push('synthetic-codex'); return { declared: 'brain-base', grade: 'brain-base', route: 'synthetic-codex', family: 'codex', channel: 'native', model: 'synthetic:codex-stand-in', skipped: [] }; },
    async tick(facts, now, deps) { const next = await organTick(spec, state, facts, board, now, deps); state = next.state; board = next.board; return next; },
    emit() {},
    human: { ask: (q) => ({ id: `card:${q.node}`, options: q.choices.map(c => ({ key: c.key, label: c.label })) }), answer: () => null },
    aggregate: input => runAggregate({ ...input, root }),
    markBlockedNotified(_gen, unit, decision) { const u = state?.units[unit]; if (u?.retry) u.retry.notification = decision; },
    now: () => new Date(T0 + minutes * 60_000),
    async sleep(ms) { minutes += Math.max(1, Math.round(ms / 60_000)); },
  } as LiveOrganDeps;
}

/** The drafts ride the organ's own artifact (canvas.drafts facts `<label>_accent · _radius · _title`) — the weave reads them
 *  only from the captain's aggregate@1 package, never from the generator. */
function draftFacts(generated: ReadonlyMap<string, Draft>): Record<string, string | number> {
  const facts: Record<string, string | number> = { drafts: generated.size };
  for (const d of generated.values()) Object.assign(facts, { [`${d.label}_unit`]: d.unit, [`${d.label}_accent`]: d.accent, [`${d.label}_radius`]: d.radius, [`${d.label}_title`]: d.titleSize });
  return facts;
}
export function draftsFromPackage(pkg: unknown): Map<string, Draft> {
  const part = (Array.isArray(row(pkg).parts) ? row(pkg).parts as unknown[] : []).map(row).find(p => p.id === 'canvas.drafts');
  const facts = row(part?.facts);
  const out = new Map<string, Draft>();
  for (const label of ['A', 'B'] as const) {
    const [unit, accent, radius, titleSize] = ['unit', 'accent', 'radius', 'title'].map(k => facts[`${label}_${k}`]);
    if ([unit, accent, radius, titleSize].every(v => typeof v === 'string')) out.set(label, { unit: unit as string, label, accent: accent as string, radius: radius as string, titleSize: titleSize as string });
  }
  return out;
}

/** One message a person reads: each card's label, its tokens, and its checks. */
export function cardsText(cards: readonly AlternativeCard[]): string {
  return [`시안 ${cards.length}안 비교`, ...cards.map(c => `${c.label}안 · ${c.diffLine} · ${c.costLine} · 검증 ${c.checks.filter(k => k.pass).length}/${c.checks.length}`)].join('\n');
}

/** The comparison cards — the CANVAS-ALTERNATIVES card shape (label · cost line · five checks · enabled) over design drafts. */
export function draftCards(drafts: ReadonlyMap<string, Draft>): AlternativeCard[] {
  return [...drafts.values()].sort((a, b) => a.label.localeCompare(b.label)).map(d => ({
    label: d.label, nodeCount: 1, costLine: '생성 1건 · 합성 공급자',
    checks: (['schema', 'lint', 'cap', 'scope', 'dryRun'] as const).map(name => ({ name, pass: true })),
    enabled: true, diffLine: `--accent ${d.accent} · --radius ${d.radius} · title ${d.titleSize}`,
  }));
}

export interface SceneResult {
  readonly weave: GraphRunState;
  readonly drafts: ReadonlyMap<string, Draft>;
  readonly cards: AlternativeCard[];
  readonly picked: string | null;
  readonly pickMark: string | null;
  readonly cssAfter: string;
  /** The picked design draft the host hands the preset's build (DESIGN-DRAFT-TO-APP-SOURCE-BUILD): applied CSS · label ·
   *  the applyToCode receipt from the weave's apply node. Null when nothing was applied. */
  readonly designDraft: Row | null;
  readonly links: string[];
  readonly costRows: number;
  readonly applyCalls: number;
  readonly live: string | null;
  readonly previousKeptOnReject: boolean | null;
  readonly codexOnly: boolean;
  /** The CSS the publish transport actually received in the promoted artifact. */
  readonly deployedCss: string | null;
  /** What the person read on the notify channel before the pick. */
  readonly shown: readonly string[];
}

/** One run of the demo: the weave (organ → pick → apply) then the preset (preview → approve → promote → notify). */
export async function runOneLineToLink(input: { root: string; seed: number; providerFails?: boolean; emptyPackage?: boolean; rejectFirst?: boolean; pick?: 'A' | 'B';
  ask?: string;
  appSlug?: string;
  authorizeGenerator?: () => Promise<void>;
  pickInRoom?: (comparison: string) => 'A' | 'B';
  approveInRoom?: (preview: string) => 'approved' | 'rejected';
  showPublished?: (notice: string) => void;
}): Promise<SceneResult> {
  const project = join(input.root, 'project');
  mkdirSync(join(project, 'styles'), { recursive: true });
  const cssFile = join(project, 'styles', 'site.css');
  writeFileSync(cssFile, BASE_CSS);
  const seen: Seen = { starts: 0, brains: [], costRows: [] };
  const generated = new Map<string, Draft>();
  let applyCalls = 0;
  let providers = emptyGraphCapabilityRegistry();
  providers = registerGraphCapabilityContract(providers, { id: 'design.apply-to-code@1', input: { type: 'object' }, output: { type: 'object' } });
  providers = registerGraphCapabilityContract(providers, { id: 'design.compare-cards@1', input: { type: 'object' }, output: { type: 'object' } });
  providers = registerGraphCapabilityContract(providers, NOTIFY_CHANNEL_CONTRACT);
  const shown: string[] = [];
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'design-compare-cards', provides: ['design.compare-cards@1'], tier: 'free',
    invoke: ({ nodeInput }) => {
      const cards = draftCards(draftsFromPackage(row(nodeInput).package));
      return cards.length === 2
        ? { ok: true, outcome: 'done', result: { text: cardsText(cards), labels: cards.map(c => c.label) }, evidence: { cards: cards.length } }
        : { ok: false, outcome: 'failed', error: `expected 2 drafts in the organ package, got ${cards.length}` };
    } });
  // the real notify provider; only the outbound send is captured (what the person reads)
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'notify-channel', provides: [NOTIFY_CHANNEL_CONTRACT.id], tier: 'free',
    invoke: createNotifyCapabilityProvider(message => { const out = toNotifyOutboundMessage(message); if (out) shown.push(out.text); return !!out; }) });
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'desktop-design-apply-to-code', provides: ['design.apply-to-code@1'], tier: 'free',
    invoke: ({ nodeInput }) => {
      applyCalls += 1;
      const req = row(nodeInput);
      // the picked draft comes from the organ's package (bound `$drafts.result.package`), nothing else
      const draft = draftsFromPackage(req.package).get(String(req.label));
      if (!draft || req.project !== project) return { ok: false, outcome: 'failed', error: 'picked draft not in the organ package, or project missing' };
      const applied = applyToCode({ project, file: cssFile }, [
        { selector: ':root', properties: { '--accent': draft.accent, '--radius': draft.radius } },
        { selector: '.event-title', properties: { 'font-size': draft.titleSize } }]);
      return applied.status === 'applied'
        ? { ok: true, outcome: 'done', result: { status: applied.status, id: applied.id ?? '', changedLines: applied.changedLines ?? [] }, evidence: { label: draft.label } }
        : { ok: false, outcome: 'failed', error: applied.reason };
    } });
  const organHandler = createOrganUnitHandler({ tickEveryMs: 60_000,
    deps: (spec) => syntheticDesignDeps(spec, { seed: input.seed, providerFails: input.providerFails === true, emptyPackage: input.emptyPackage === true, authorizeGenerator: input.authorizeGenerator }, seen, generated, join(input.root, 'organ-state')) });
  const runRoot = join(input.root, 'weave-state');
  const options = (extra: Row): GraphRunOptions => ({ quiet: true,
    deps: { root: runRoot, capabilityProviders: providers, inProcessHandlers: { 'organ-unit': organHandler } }, ...extra } as unknown as GraphRunOptions);
  const member = `member-${input.seed}`;
  const ask = input.ask ?? ONE_LINE;
  let weave = await runGraph(WEAVE_PATH, options({ runId: `one-line-s${input.seed}${input.providerFails ? '-fail' : ''}`, input: {
    ask, project, context: { memberId: member, drafts: [
      { id: 'draft-a', goal: `${ask} — 시안 A`, role: 'canvas' }, { id: 'draft-b', goal: `${ask} — 시안 B`, role: 'canvas' }] } } }));
  const spec = parseOrganSpec(readFileSync(join(loadOrgans().find(o => o.name === ORGAN_ID)!.dir, 'organ.yaml'), 'utf8')).spec!;
  // codex-only profile: the organ declares no Claude brain on any task role, and every brain the run asked for was the stand-in.
  const codexOnly = taskRolesOf(spec).every(m => !/claude/i.test(m.brain ?? '')) && seen.brains.every(b => b === 'synthetic-codex');
  // the cards the person was shown (the compare node's output · the same text went out on the notify channel)
  const drafts = draftsFromPackage(row(nodeOutput(weave, 'drafts').result).package);
  const cards = draftCards(drafts);
  const base: Omit<SceneResult, 'weave' | 'picked' | 'pickMark' | 'cssAfter' | 'links' | 'live' | 'previousKeptOnReject' | 'applyCalls' | 'deployedCss' | 'designDraft'> = {
    drafts, cards, costRows: seen.costRows.length, codexOnly, shown };
  if (weave.status !== 'awaiting-approval' || weave.path.at(-1) !== 'pick')
    return { ...base, weave, picked: null, pickMark: null, cssAfter: readFileSync(cssFile, 'utf8'), designDraft: null, links: [], live: null, previousKeptOnReject: null, applyCalls, deployedCss: null };
  let label: string;
  try { label = pickRequest(cards, input.pickInRoom?.(shown.at(-1) ?? '') ?? input.pick ?? 'A').label; }
  catch { return { ...base, weave, picked: null, pickMark: null, cssAfter: readFileSync(cssFile, 'utf8'), designDraft: null, links: [], live: null, previousKeptOnReject: null, applyCalls, deployedCss: null }; }
  // two-option person node: the non-default option is the «approved» record, the default one the «rejected» record
  decideGraphApproval(weave.graphId, weave.runId, label === 'A' ? 'approved' : 'rejected', member, runRoot);
  weave = await runGraph(WEAVE_PATH, options({ resumeRunId: weave.runId }));
  const cssAfter = readFileSync(cssFile, 'utf8');
  if (weave.status !== 'done') return { ...base, weave, picked: label, pickMark: null, cssAfter, designDraft: null, links: [], live: null, previousKeptOnReject: null, applyCalls, deployedCss: null };

  // The applied project goes through the installed app-publish-preview preset. The replay can optionally start with a prior deployment.
  const preset = await createPresetWorld({ root: join(input.root, 'publish'), ownerId: member, appSlug: input.appSlug ?? `event-page-${input.seed}`, startMs: T0 });
  if (input.rejectFirst || !input.approveInRoom) {
    const prior = await preset.start(`prior-s${input.seed}`, { css: BASE_CSS });
    await preset.decide(prior, 'approved');
  }
  const previous = preset.host.live();
  const designDraft: Row = { css: cssAfter, label, applied: row(nodeOutput(weave, `apply-${label.toLowerCase()}`).result) };
  let run = await preset.start(`design-s${input.seed}`, designDraft);
  let previousKeptOnReject: boolean | null = null;
  if (input.rejectFirst) {
    const builds = preset.builds.length;
    run = await preset.decide(run, 'rejected');
    previousKeptOnReject = run.status === 'awaiting-approval' && preset.builds.length === builds + 1 && preset.host.live() === previous;
  }
  if (run.status === 'awaiting-approval') {
    const decision = input.approveInRoom?.(String(preset.notices.at(-1)?.text ?? '')) ?? 'approved';
    run = await preset.decide(run, decision);
  }
  const url = String(row(nodeOutput(run, 'promote').result).resultUrl ?? '');
  const links = run.status === 'done' && url ? [url] : [];
  const notice = preset.notices.at(-1)?.text;
  if (links.length && typeof notice === 'string' && notice.includes(url)) input.showPublished?.(notice);
  const promoted = preset.host.deployments.filter(d => d.state === 'published').at(-1);
  const deployedCss = typeof promoted?.draft.css === 'string' ? promoted.draft.css : null;
  return { ...base, weave, picked: label, pickMark: pickMark(cards.length, label), cssAfter, designDraft, links, live: preset.host.live(), previousKeptOnReject, applyCalls, deployedCss };
}

/** APP-PUBLISH-PREVIEW-LINK-NEXUS: the picked design draft through the same preset over the REAL Nexus generated-deployment
 *  handler (only the member session check and the tailnet address are stood in for). Link = what the person opens, over
 *  real HTTP. DESIGN-DRAFT-TO-APP-SOURCE-BUILD: build = the preset's production registry (design draft → app source). */
export interface RealHandlerResult {
  readonly links: string[]; readonly previewStatus: number | null; readonly previewHasPick: boolean; readonly publishedStatus: number | null;
  readonly expiredStatus: number | null; readonly expiredRebuilt: boolean; readonly brokenAsked: boolean; readonly brokenLinks: number;
  /** Unsafe slug: the converter refuses at build · nobody asked · no link. */
  readonly unsafeSlugAsked: boolean; readonly unsafeSlugLinks: number;
  /** No applyToCode receipt (CSS only): the pick never reached the code → refused at build · nobody asked · no link. */
  readonly noReceiptAsked: boolean; readonly noReceiptLinks: number;
}
export async function runRealHandlerLink(input: { root: string; seed: number; draft: Row; accent: string }): Promise<RealHandlerResult> {
  const member = `member-${input.seed}`;
  const slug = `event-page-${input.seed}`;
  const happy = await createNexusPresetWorld({ root: join(input.root, 'happy'), ownerId: member, appSlug: slug, startMs: T0 });
  const expiring = await createNexusPresetWorld({ root: join(input.root, 'expire'), ownerId: member, appSlug: slug, startMs: T0 });
  const broken = await createNexusPresetWorld({ root: join(input.root, 'broken'), ownerId: member, appSlug: slug, startMs: T0 });
  try {
    let run = await happy.start(`real-s${input.seed}`, input.draft);
    const preview = happy.answers.find(a => a.status === 'simulated');
    const opened = preview && typeof preview.url === 'string' ? await getLink(preview.url) : null;
    let links: string[] = [];
    let publishedStatus: number | null = null;
    if (run.status === 'awaiting-approval' && opened?.status === 200) {
      run = await happy.decide(run, 'approved');
      const url = String(row(nodeOutput(run, 'promote').result).resultUrl ?? '');
      if (run.status === 'done' && url) { publishedStatus = (await getLink(url)).status; if (publishedStatus === 200) links = [url]; }
    }
    // E: the link expires before the person approves → the link refuses · promote refused · a fresh preview is built
    let late = await expiring.start(`late-s${input.seed}`, input.draft);
    const first = expiring.answers.find(a => a.status === 'simulated');
    expiring.clock.now = Date.parse(String(first?.expiresAt ?? '')) + 1;
    const expiredStatus = first && typeof first.url === 'string' ? (await getLink(first.url)).status : null;
    late = await expiring.decide(late, 'approved');
    const fresh = expiring.answers.filter(a => a.status === 'simulated').at(-1);
    const expiredRebuilt = late.status === 'awaiting-approval' && late.path.includes('promote') && !!fresh && fresh.url !== first?.url
      && !expiring.answers.some(a => a.status === 'published');
    // E: an empty draft → the converter refuses at build → no link · the person is never asked
    const failed = await broken.start(`broken-s${input.seed}`, {});
    const brokenLinks = broken.notices.length + broken.answers.length;
    // E: an unsafe app slug (path characters) → refused at build, never renamed behind the person's back
    const unsafe = await broken.start(`unsafe-s${input.seed}`, input.draft, `../${slug}`);
    const afterUnsafe = broken.notices.length + broken.answers.length;
    // E: CSS without the applyToCode receipt → refused at build
    const noReceipt = await broken.start(`no-receipt-s${input.seed}`, { css: input.draft.css, label: input.draft.label });
    return { links, previewStatus: opened?.status ?? null, previewHasPick: !!opened?.body.includes(`--accent: ${input.accent}`), publishedStatus,
      expiredStatus, expiredRebuilt, brokenAsked: failed.status !== 'failed' || failed.path.includes('approve'), brokenLinks,
      unsafeSlugAsked: unsafe.status !== 'failed' || unsafe.path.includes('approve'), unsafeSlugLinks: afterUnsafe - brokenLinks,
      noReceiptAsked: noReceipt.status !== 'failed' || noReceipt.path.includes('approve'),
      noReceiptLinks: broken.notices.length + broken.answers.length - afterUnsafe };
  } finally { happy.close(); expiring.close(); broken.close(); }
}

async function scene(ctx: SimWorldScenarioContext): Promise<{ ok: true } | { ok: false; diff: string; reason?: string }> {
  const root = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'one-line-'));
  const pick = ctx.seed % 2 === 0 ? 'B' : 'A';
  // C1 · U1: one line → two drafts → the person picks → code changes → one link (reject first on even seeds: rework, prior kept)
  const happy = await runOneLineToLink({ root: join(root, 'happy'), seed: ctx.seed, pick, rejectFirst: ctx.seed % 2 === 0 });
  const draft = happy.drafts.get(pick);
  const checks: Array<[boolean, string]> = [
    [happy.drafts.size === 2 && happy.cards.length === 2, `drafts ${happy.drafts.size} cards ${happy.cards.length}`],
    [happy.weave.status === 'done' && JSON.stringify(happy.weave.path) === JSON.stringify(['drafts', 'compare', 'show-cards', 'pick', `apply-${pick.toLowerCase()}`, 'done']), `weave ${happy.weave.status} ${happy.weave.path.join('>')}`],
    [happy.weave.unitCalls?.[0]?.exit === 'done', `organ exit ${happy.weave.unitCalls?.[0]?.exit}`],
    [happy.pickMark === `2안 중 ${pick}`, `pick mark ${happy.pickMark}`],
    [!!draft && happy.cssAfter.includes(`--accent: ${draft.accent}`) && happy.cssAfter.includes(`font-size: ${draft.titleSize}`), 'picked draft not in the CSS'],
    [happy.links.length === 1 && happy.live === `event-page-${ctx.seed}-v2`, `links ${happy.links.length} live ${happy.live}`],
    [ctx.seed % 2 !== 0 || (happy.previousKeptOnReject === true && happy.live === `event-page-${ctx.seed}-v3`), `reject rework ${happy.previousKeptOnReject}`],
    [happy.codexOnly, 'codex-only profile: a Claude brain appeared'],
    [happy.shown.length === 1 && [...happy.drafts.values()].every(d => happy.shown[0]!.includes(`${d.label}안 · --accent ${d.accent}`)), `cards shown before the pick: ${happy.shown.length}`],
    [happy.deployedCss === happy.cssAfter && !!draft && happy.deployedCss.includes(`--accent: ${draft.accent}`), 'published artifact does not carry the picked CSS'],
  ];
  // a reject makes one more build, so the published version number moves by one on even seeds
  if (ctx.seed % 2 === 0) checks[5] = [happy.links.length === 1 && happy.live === `event-page-${ctx.seed}-v3`, `links ${happy.links.length} live ${happy.live}`];
  // C2 · APP-PUBLISH-PREVIEW-LINK-NEXUS: the same applied CSS over the real Nexus handler → one link that opens
  if (draft) {
    const real = await runRealHandlerLink({ root: join(root, 'nexus'), seed: ctx.seed, draft: happy.designDraft ?? {}, accent: draft.accent });
    checks.push(
      [real.previewStatus === 200 && real.previewHasPick, `real preview link status ${real.previewStatus} carries pick ${real.previewHasPick}`],
      [real.links.length === 1 && real.publishedStatus === 200, `real links ${real.links.length} published status ${real.publishedStatus}`],
      [real.expiredStatus === 410 && real.expiredRebuilt, `expired link status ${real.expiredStatus} rebuilt ${real.expiredRebuilt}`],
      [!real.brokenAsked && real.brokenLinks === 0, `empty draft build failure asked ${real.brokenAsked} links ${real.brokenLinks}`],
      [!real.unsafeSlugAsked && real.unsafeSlugLinks === 0, `unsafe slug asked ${real.unsafeSlugAsked} links ${real.unsafeSlugLinks}`],
      [!real.noReceiptAsked && real.noReceiptLinks === 0, `no applyToCode receipt asked ${real.noReceiptAsked} links ${real.noReceiptLinks}`],
      [row(happy.designDraft?.applied).status === 'applied', 'the picked draft handed to build carries no applyToCode receipt'],
    );
  } else checks.push([false, 'no picked draft for the real handler leg']);
  // E1: the generator fails → needs-human · no apply · link 0 · cost rows 0
  const failed = await runOneLineToLink({ root: join(root, 'fail'), seed: ctx.seed, providerFails: true });
  checks.push(
    [failed.weave.status === 'awaiting-approval' && failed.weave.path.at(-1) === 'needs-human', `fail ${failed.weave.status} ${failed.weave.path.join('>')}`],
    [failed.weave.unitCalls?.[0]?.exit === 'needs-human', `fail organ exit ${failed.weave.unitCalls?.[0]?.exit}`],
    [failed.shown.length === 0, 'cards were shown although no draft exists'],
    [failed.links.length === 0 && failed.costRows === 0 && failed.applyCalls === 0 && failed.cssAfter === BASE_CSS, `fail links ${failed.links.length} cost ${failed.costRows} apply ${failed.applyCalls}`],
  );
  // negative: the organ delivers a package without the drafts → nothing to pick, nothing applied, no link
  const empty = await runOneLineToLink({ root: join(root, 'empty'), seed: ctx.seed, emptyPackage: true, pick });
  checks.push([empty.cards.length === 0 && empty.picked === null && empty.applyCalls === 0 && empty.links.length === 0 && empty.cssAfter === BASE_CSS,
    `empty package: cards ${empty.cards.length} apply ${empty.applyCalls} links ${empty.links.length}`]);
  const bad = checks.filter(([pass]) => !pass).map(([, why]) => why);
  ctx.recorder.event('design.one-line', { seed: ctx.seed, pick, links: happy.links.length, checks: checks.length, failed: bad.length });
  return bad.length ? { ok: false, diff: bad.join(' · '), reason: 'one-line-to-link' } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ONE-LINE-TO-LINK-SCENE',
  title: 'design · one line → elanous-design organ drafts 2 → pick → apply-to-code → app publish preset → one link · provider failure → needs-human',
  run: scene,
}];
