// SCENE-AUTHOR-D440289A9C4FA71C593C6C38 — Prove DESIGN-HOME-ONE-LINE-TO-LINK-UI with synthetic events at DesignHome.
// Reflects PR #52934 (5911c0dc7391f64f1c39487978d08204fede9334): DesignHome.tsx + one-line-flow.ts.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyToCode } from '../../../../apps/desktop/src/design/apply-to-code.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
} from '../../../graph-runner/capabilities.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT, toNotifyOutboundMessage } from '../../../graph-runner/capability-providers/notify.js';
import { decideGraphApproval, runGraph, type GraphRunOptions, type GraphRunState } from '../../../graph-runner/runner.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import type { OrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { createNexusPresetWorld, getLink } from '../ops/app-publish-preview-nexus.js';
import { nodeOutput } from '../ops/app-publish-preview-preset.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const { renderToStaticMarkup } = pwa('react-dom/server');

const WEAVE_PATH = resolve(import.meta.dir, '../../../../graphs/demo/design-one-line/design-one-line.yaml');
const T0 = Date.parse('2026-12-23T22:31:40.000Z');
const BASE_CSS = ':root { --accent: #444444; --radius: 4px; }\n.event-title { font-size: 28px; }\n';

type Node = { type: unknown; props: Record<string, any>; findAll(predicate: (node: Node) => boolean): Node[] };
type Row = Record<string, unknown>;
const row = (value: unknown): Row => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});

interface Draft {
  readonly unit: string;
  readonly label: 'A' | 'B';
  readonly accent: string;
  readonly radius: string;
  readonly titleSize: string;
}

function prng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const hex = (r: () => number) => `#${Math.floor(r() * 0xffffff).toString(16).padStart(6, '0')}`;

function draftFacts(generated: ReadonlyMap<string, Draft>): Record<string, string | number> {
  const facts: Record<string, string | number> = { drafts: generated.size };
  for (const d of generated.values()) {
    Object.assign(facts, {
      [`${d.label}_unit`]: d.unit,
      [`${d.label}_accent`]: d.accent,
      [`${d.label}_radius`]: d.radius,
      [`${d.label}_title`]: d.titleSize,
    });
  }
  return facts;
}

function draftsFromPackage(pkg: unknown): Map<string, Draft> {
  const part = (Array.isArray(row(pkg).parts) ? (row(pkg).parts as unknown[]) : []).map(row).find((p) => p.id === 'canvas.drafts');
  const facts = row(part?.facts);
  const out = new Map<string, Draft>();
  for (const label of ['A', 'B'] as const) {
    const [unit, accent, radius, titleSize] = ['unit', 'accent', 'radius', 'title'].map((k) => facts[`${label}_${k}`]);
    if ([unit, accent, radius, titleSize].every((v) => typeof v === 'string')) {
      out.set(label, { unit: unit as string, label, accent: accent as string, radius: radius as string, titleSize: titleSize as string });
    }
  }
  return out;
}

function syntheticOrganDeps(
  spec: OrganSpec,
  world: { seed: number; providerFails: boolean },
  seen: { costRows: number },
  generated: Map<string, Draft>,
  root: string,
): LiveOrganDeps {
  let state: OrganState | null = null;
  let board = emptyBoard();
  let minutes = 0;
  const r = prng(world.seed * 104729);
  return {
    door: {
      async open(_need, _brain, start) {
        const h = await start();
        return 'refused' in h ? h : { body: `body:${h.elan}`, handle: h };
      },
      release() {},
    },
    async start(req) {
      if (world.providerFails) {
        return {
          elan: `elan-${req.lease}`,
          done: Promise.resolve<LiveElanEnd>({ verdict: 'failed', reason: 'synthetic design provider failed', artifacts: [] }),
        };
      }
      for (const unit of req.units) {
        const label = unit.id === 'draft-a' ? 'A' : 'B';
        generated.set(label, {
          unit: unit.id,
          label,
          accent: hex(r),
          radius: `${4 + Math.floor(r() * 12)}px`,
          titleSize: `${28 + Math.floor(r() * 16)}px`,
        });
        seen.costRows += 1;
      }
      const artifact: ArtifactEnvelope = {
        apiVersion: 'elanous/elan-artifact@1',
        id: 'canvas.drafts',
        kind: 'page',
        title: req.goal.slice(0, 40),
        path: `/sim/${req.lease}.html`,
        producedBy: { elan: req.lease, template: req.template, role: req.role },
        version: 1,
        facts: draftFacts(generated),
      };
      return {
        elan: `elan-${req.lease}`,
        done: Promise.resolve<LiveElanEnd>({ verdict: 'done', reason: 'ok', artifacts: [artifact] }),
      };
    },
    brainOf: () => ({
      declared: 'brain-base',
      grade: 'brain-base',
      route: 'synthetic-codex',
      family: 'codex',
      channel: 'native',
      model: 'synthetic:codex-stand-in',
      skipped: [],
    }),
    async tick(facts, now, deps) {
      const next = await organTick(spec, state, facts, board, now, deps);
      state = next.state;
      board = next.board;
      return next;
    },
    emit() {},
    human: {
      ask: (q) => ({ id: `card:${q.node}`, options: q.choices.map((c) => ({ key: c.key, label: c.label })) }),
      answer: () => null,
    },
    aggregate: (input) => runAggregate({ ...input, root }),
    markBlockedNotified(_gen, unit, decision) {
      const u = state?.units[unit];
      if (u?.retry) u.retry.notification = decision;
    },
    now: () => new Date(T0 + minutes * 60_000),
    async sleep(ms) {
      minutes += Math.max(1, Math.round(ms / 60_000));
    },
  } as LiveOrganDeps;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-HOME-ONE-LINE-TO-LINK-UI',
    title: 'DesignHome drives graphs/demo/design-one-line via runGraph to comparison, applyToCode, preset preview, and HTTP 200 link',
    async run(ctx: SimWorldScenarioContext) {
      const home = await import(new URL('../../../../apps/pwa/src/components/design/DesignHome.tsx', import.meta.url).href);
      const { DaemonContext } = await import(new URL('../../../../apps/pwa/src/components/providers/DaemonProvider.tsx', import.meta.url).href);
      const { nextState } = await import(new URL('../../../../apps/pwa/src/lib/design/one-line-flow.ts', import.meta.url).href);

      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('design-home.one-line.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
        }
      };

      const oldStorage = globalThis.sessionStorage;
      const oldTimeout = globalThis.setTimeout;
      const hasActEnv = 'IS_REACT_ACT_ENVIRONMENT' in globalThis;
      const oldActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const hasWindow = 'window' in globalThis;
      const oldWindow = (globalThis as { window?: unknown }).window;
      const hasDocument = 'document' in globalThis;
      const oldDocument = (globalThis as { document?: unknown }).document;
      if (!oldWindow) {
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: { addEventListener() {}, removeEventListener() {} },
        });
      }
      if (!oldDocument) {
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: { visibilityState: 'visible', documentElement: { lang: 'en' }, addEventListener() {}, removeEventListener() {} },
        });
      }
      const data = new Map<string, string>();
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: {
          getItem: (k: string) => data.get(k) ?? null,
          setItem: (k: string, v: string) => data.set(k, v),
          removeItem: (k: string) => data.delete(k),
        },
      });
      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
        oldTimeout(fn, ms && ms >= 1000 && ms < 60_000 ? 15 : ms, ...args)) as typeof setTimeout;

      const root = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'design-home-one-line-'));
      const tick = () => new Promise((resolve) => oldTimeout(resolve, 10));
      const waitFor = async (predicate: () => boolean, timeoutMs = 5000) => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate() && Date.now() < deadline) {
          await act(async () => {
            await new Promise((r) => oldTimeout(r, 20));
          });
        }
      };

      try {
        // 1. Happy path: DesignHome -> runGraph(graphs/demo/design-one-line) -> progress -> compare (2 options) -> pick -> applyToCode -> preset preview -> HTTP 200 link
        const happyRoot = join(root, 'happy');
        const project = join(happyRoot, 'project');
        mkdirSync(join(project, 'styles'), { recursive: true });
        const cssFile = join(project, 'styles', 'site.css');
        writeFileSync(cssFile, BASE_CSS);

        const seen = { costRows: 0, applyCalls: 0, polls: 0 };
        const generated = new Map<string, Draft>();
        let providers = emptyGraphCapabilityRegistry();
        providers = registerGraphCapabilityContract(providers, { id: 'design.apply-to-code@1', input: { type: 'object' }, output: { type: 'object' } });
        providers = registerGraphCapabilityContract(providers, { id: 'design.compare-cards@1', input: { type: 'object' }, output: { type: 'object' } });
        providers = registerGraphCapabilityContract(providers, NOTIFY_CHANNEL_CONTRACT);
        providers = registerGraphCapabilityProviderDeclaration(providers, {
          id: 'design-compare-cards',
          provides: ['design.compare-cards@1'],
          tier: 'free',
          invoke: ({ nodeInput }) => {
            const drafts = [...draftsFromPackage(row(nodeInput).package).values()].sort((a, b) => a.label.localeCompare(b.label));
            const lines = drafts.map((d) => `${d.label} --accent ${d.accent} · --radius ${d.radius} · title ${d.titleSize}`);
            return drafts.length === 2
              ? { ok: true, outcome: 'done', result: { text: ['Two versions', ...lines].join('\n'), labels: drafts.map((d) => d.label) }, evidence: { cards: 2 } }
              : { ok: false, outcome: 'failed', error: `expected 2 drafts, got ${drafts.length}` };
          },
        });
        providers = registerGraphCapabilityProviderDeclaration(providers, {
          id: 'notify-channel',
          provides: [NOTIFY_CHANNEL_CONTRACT.id],
          tier: 'free',
          invoke: createNotifyCapabilityProvider((message) => !!toNotifyOutboundMessage(message)),
        });
        providers = registerGraphCapabilityProviderDeclaration(providers, {
          id: 'desktop-design-apply-to-code',
          provides: ['design.apply-to-code@1'],
          tier: 'free',
          invoke: ({ nodeInput }) => {
            seen.applyCalls += 1;
            const req = row(nodeInput);
            const draft = draftsFromPackage(req.package).get(String(req.label));
            if (!draft || req.project !== project) return { ok: false, outcome: 'failed', error: 'draft or project missing' };
            const applied = applyToCode({ project, file: cssFile }, [
              { selector: ':root', properties: { '--accent': draft.accent, '--radius': draft.radius } },
              { selector: '.event-title', properties: { 'font-size': draft.titleSize } },
            ]);
            return applied.status === 'applied'
              ? { ok: true, outcome: 'done', result: { status: applied.status, id: applied.id ?? '' }, evidence: { label: draft.label } }
              : { ok: false, outcome: 'failed', error: applied.reason };
          },
        });

        const organHandler = createOrganUnitHandler({
          tickEveryMs: 60_000,
          deps: (spec) => syntheticOrganDeps(spec, { seed: ctx.seed, providerFails: false }, seen, generated, join(happyRoot, 'organ-state')),
        });
        const runRoot = join(happyRoot, 'weave-state');
        const graphOpts = (extra: Row): GraphRunOptions =>
          ({
            quiet: true,
            deps: { root: runRoot, capabilityProviders: providers, inProcessHandlers: { 'organ-unit': organHandler } },
            ...extra,
          }) as unknown as GraphRunOptions;

        let weave: GraphRunState | null = null;
        let publishedUrl = '';
        let publishedExpiresAt = '';
        let previewStatus: number | null = null;
        let publishedStatus: number | null = null;
        const member = `member-${ctx.seed}`;
        const pick = ctx.seed % 2 === 0 ? 'B' : 'A';
        const nexus = await createNexusPresetWorld({ root: join(happyRoot, 'nexus'), ownerId: member, appSlug: `event-page-${ctx.seed}`, startMs: T0 });

        try {
          const fakeClient = {
            fetchResponse: async (path: string, init?: RequestInit) => {
              if (!init?.body) return Response.json({ ok: true, boards: [], components: [], reason: null, repoRoot: project });
              const body = JSON.parse(String(init.body));
              if (!body.action && body.title) return Response.json({ ok: true, board: { id: 'board-1', title: body.title, frames: [] } });
              if (body.action && !path.startsWith('/v1/design/boards/board-1')) return Response.json({ ok: false, reason: 'not-found' }, { status: 404 });

              if (body.action === 'one-line-start') {
                weave = await runGraph(
                  WEAVE_PATH,
                  graphOpts({
                    runId: `ui-s${ctx.seed}`,
                    input: {
                      ask: body.ask,
                      project,
                      context: {
                        memberId: member,
                        drafts: [
                          { id: 'draft-a', goal: `${body.ask} — A`, role: 'canvas' },
                          { id: 'draft-b', goal: `${body.ask} — B`, role: 'canvas' },
                        ],
                      },
                    },
                  }),
                );
                return Response.json({ ok: true, run: { runId: weave.runId, status: 'running' } });
              }

              if (body.action === 'one-line-state' && weave) {
                seen.polls += 1;
                if (seen.polls === 1) {
                  return Response.json({ ok: true, run: { runId: weave.runId, status: 'running' } });
                }
                const compareNode = 'compare';
                const compareOut = nodeOutput(weave, compareNode);
                return Response.json({
                  ok: true,
                  run: {
                    runId: weave.runId,
                    status: weave.status,
                    pending: weave.status === 'awaiting-approval' ? { nodeId: weave.path.at(-1) ?? 'pick', message: 'Pick one' } : undefined,
                    nodes: [{ nodeId: compareNode, output: JSON.stringify({ ok: true, result: compareOut.result }) }],
                  },
                });
              }

              if (body.action === 'one-line-pick' && weave) {
                decideGraphApproval(weave.graphId, weave.runId, body.choice === 'A' ? 'approved' : 'rejected', member, runRoot);
                weave = await runGraph(WEAVE_PATH, graphOpts({ resumeRunId: weave.runId }));
                const cssAfter = readFileSync(cssFile, 'utf8');
                const applied = row(nodeOutput(weave, `apply-${String(body.choice).toLowerCase()}`).result);
                let presetRun = await nexus.start(`design-s${ctx.seed}`, { css: cssAfter, label: body.choice, applied });
                const preview = nexus.answers.find((a) => a.status === 'simulated');
                if (preview && typeof preview.url === 'string') {
                  previewStatus = (await getLink(preview.url)).status;
                  publishedExpiresAt = String(preview.expiresAt ?? '');
                }
                if (presetRun.status === 'awaiting-approval') {
                  presetRun = await nexus.decide(presetRun, 'approved');
                  const promoteUrl = String(row(nodeOutput(presetRun, 'promote').result).resultUrl ?? '');
                  if (promoteUrl) {
                    publishedUrl = promoteUrl;
                    publishedStatus = (await getLink(promoteUrl)).status;
                  }
                }
                return Response.json({ ok: true, run: { runId: weave.runId, status: weave.status } });
              }

              return Response.json({ ok: false, reason: 'unknown action' }, { status: 400 });
            },
          };

          const value = { client: fakeClient, config: {}, setConfig() {}, sessionId: '', setSessionId() {} };
          let view: any;
          const find = (key: string): Node[] => view.root.findAll((n: Node) => n.props['data-el'] === key);

          await act(async () => {
            view = create(createElement(DaemonContext.Provider, { value }, createElement(home.DesignHome, { lang: 'en', twoVersions: true })));
            await tick();
          });
          await act(async () => {
            find('design.home.prompt.input')[0]!.props.onChange({ target: { value: '행사 안내 페이지' } });
          });
          await act(async () => {
            find('design.home.make-two')[0]!.props.onClick();
            await tick();
          });

          // Progress shown while polling
          await waitFor(() => find('design.home.one-line.progress').length === 1);
          check('progress shown', find('design.home.one-line.progress').length, 1);

          // Wait for poll -> compare card with two alternatives
          await waitFor(() => find('design.home.one-line.compare').length === 1);
          const compareEl = find('design.home.one-line.compare')[0];
          const choices = compareEl?.findAll((n: Node) => n.type === 'button') ?? [];
          check('compare card count', find('design.home.one-line.compare').length, 1);
          check('two alternatives', choices.length, 2);
          check('weave paused at pick', (weave as GraphRunState | null)?.path.at(-1), 'pick');

          // Select alternative -> applyToCode + preset preview + persistent link card
          const pickIdx = pick === 'A' ? 0 : 1;
          await act(async () => {
            choices[pickIdx]?.props.onClick();
            await tick();
          });
          await waitFor(() => find('design.home.one-line.link').length === 1 && weave?.status === 'done');

          const pickedDraft = generated.get(pick);
          const cssAfter = readFileSync(cssFile, 'utf8');
          check('weave done path', (weave as GraphRunState | null)?.status, 'done');
          check('applyToCode called once', seen.applyCalls, 1);
          check('picked draft in CSS', !!pickedDraft && cssAfter.includes(`--accent: ${pickedDraft.accent}`), true);
          check('preset preview HTTP 200', previewStatus, 200);
          check('published link HTTP 200', publishedStatus, 200);
          check('published URL and expiry recorded', Boolean(publishedUrl && publishedExpiresAt), true);

          const linkCard = find('design.home.one-line.link')[0];
          const linkHref = linkCard?.findAll((n: Node) => n.type === 'a')[0]?.props.href;
          const linkExpiry = linkCard?.findAll((n: Node) => n.type === 'p')[0]?.props.children?.join('');
          check('persistent link card rendered', Boolean(linkHref && linkExpiry?.includes('Ends:')), true);

          // Check one-line-flow state transitions (planning -> design -> review -> link)
          const s1 = nextState({ at: 'idle' }, { kind: 'start' });
          const s2 = nextState(s1, { kind: 'progress', step: 'Planning → Design → Review' });
          check('flow state progression', [s1.step, s2.step], ['Planning', 'Planning → Design → Review']);

          await act(async () => {
            view.unmount();
          });
        } finally {
          nexus.close();
        }

        // 2. Provider failure (E1): needs-human card, 0 links, 0 cost
        data.clear();
        const failRoot = join(root, 'fail');
        const failProject = join(failRoot, 'project');
        mkdirSync(join(failProject, 'styles'), { recursive: true });
        writeFileSync(join(failProject, 'styles', 'site.css'), BASE_CSS);
        const failSeen = { costRows: 0 };
        const failGen = new Map<string, Draft>();
        let failWeave: GraphRunState | null = null;
        const failOrgan = createOrganUnitHandler({
          tickEveryMs: 60_000,
          deps: (spec) => syntheticOrganDeps(spec, { seed: ctx.seed, providerFails: true }, failSeen, failGen, join(failRoot, 'organ-state')),
        });
        let failProviders = emptyGraphCapabilityRegistry();
        failProviders = registerGraphCapabilityContract(failProviders, { id: 'design.apply-to-code@1', input: { type: 'object' }, output: { type: 'object' } });
        failProviders = registerGraphCapabilityContract(failProviders, { id: 'design.compare-cards@1', input: { type: 'object' }, output: { type: 'object' } });
        failProviders = registerGraphCapabilityContract(failProviders, NOTIFY_CHANNEL_CONTRACT);

        const failClient = {
          fetchResponse: async (_path: string, init?: RequestInit) => {
            if (!init?.body) return Response.json({ ok: true, boards: [], components: [], reason: null, repoRoot: failProject });
            const body = JSON.parse(String(init.body));
            if (!body.action && body.title) return Response.json({ ok: true, board: { id: 'board-fail', title: body.title, frames: [] } });
            if (body.action === 'one-line-start') {
              failWeave = await runGraph(WEAVE_PATH, {
                quiet: true,
                runId: `ui-fail-s${ctx.seed}`,
                input: {
                  ask: body.ask,
                  project: failProject,
                  context: { memberId: `member-${ctx.seed}`, drafts: [{ id: 'draft-a', goal: 'A', role: 'canvas' }, { id: 'draft-b', goal: 'B', role: 'canvas' }] },
                },
                deps: { root: join(failRoot, 'weave-state'), capabilityProviders: failProviders, inProcessHandlers: { 'organ-unit': failOrgan } },
              } as unknown as GraphRunOptions);
              return Response.json({ ok: true, run: { runId: failWeave.runId, status: 'running' } });
            }
            if (body.action === 'one-line-state' && failWeave) {
              return Response.json({
                ok: true,
                run: { runId: failWeave.runId, status: failWeave.status, pending: { nodeId: failWeave.path.at(-1) ?? 'needs-human', message: 'Retry?' } },
              });
            }
            return Response.json({ ok: false, reason: 'unknown action' }, { status: 400 });
          },
        };

        let failView: any;
        await act(async () => {
          failView = create(
            createElement(
              DaemonContext.Provider,
              { value: { client: failClient, config: {}, setConfig() {}, sessionId: '', setSessionId() {} } },
              createElement(home.DesignHome, { lang: 'en', twoVersions: true }),
            ),
          );
          await tick();
        });
        await act(async () => {
          failView.root.findAll((n: Node) => n.props['data-el'] === 'design.home.prompt.input')[0]!.props.onChange({ target: { value: '행사 안내 페이지' } });
        });
        await act(async () => {
          failView.root.findAll((n: Node) => n.props['data-el'] === 'design.home.make-two')[0]!.props.onClick();
          await tick();
        });
        await waitFor(() =>
          failWeave !== null &&
          failView.root.findAll((n: Node) => n.props['data-el'] === 'design.home.one-line.needs-human').length === 1,
        );
        check('provider failure hits needs-human node', (failWeave as GraphRunState | null)?.path.at(-1), 'needs-human');
        check('provider failure shows needs-human card and 0 links', [
          failView.root.findAll((n: Node) => n.props['data-el'] === 'design.home.one-line.needs-human').length,
          failView.root.findAll((n: Node) => n.props['data-el'] === 'design.home.one-line.link').length,
          failSeen.costRows,
        ], [1, 0, 0]);
        await act(async () => {
          failView.unmount();
        });

        // 3. E2: Offline daemon or missing project disables the button with a one-line reason
        const offlineHtml: string = renderToStaticMarkup(
          createElement(home.DesignHomeView, { lang: 'en', boards: [], reason: 'offline', offline: true, onMakeTwoVersions: () => {} }),
        );
        check('offline disables button with one-line reason', [
          /data-el="design\.home\.make-two"[^>]*disabled/.test(offlineHtml),
          offlineHtml.includes('Connect to the app to make two versions.'),
        ], [true, true]);

        const noProjectHtml: string = renderToStaticMarkup(
          createElement(home.DesignHomeView, { lang: 'en', boards: [], reason: 'no-repository', onMakeTwoVersions: () => {} }),
        );
        check('missing project disables button with one-line reason', [
          /data-el="design\.home\.make-two"[^>]*disabled/.test(noProjectHtml),
          noProjectHtml.includes('Open a project folder to make two versions.'),
        ], [true, true]);

        ctx.recorder.event('simkit.metric', { tasks: 1, completed: failures.length === 0 ? 1 : 0, hints: 0, calls: seen.applyCalls, costUsd: 0, timeMs: 1 });
        return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
      } finally {
        globalThis.setTimeout = oldTimeout;
        Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: oldStorage });
        if (!hasActEnv) delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;
        else Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: oldActEnv });
        if (!hasWindow) delete (globalThis as { window?: unknown }).window;
        else if (!oldWindow) Object.defineProperty(globalThis, 'window', { configurable: true, value: oldWindow });
        if (!hasDocument) delete (globalThis as { document?: unknown }).document;
        else if (!oldDocument) Object.defineProperty(globalThis, 'document', { configurable: true, value: oldDocument });
      }
    },
  },
];
