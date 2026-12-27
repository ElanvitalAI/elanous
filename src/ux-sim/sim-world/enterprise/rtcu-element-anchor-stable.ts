// RTCU-ELEMENT-ANCHOR-STABLE — Element anchoring succeeds across three UI layout variations
import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type RecipeStep, type ScreenElement, type ScreenView } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeToWeave, weaveToRecipe } from '../../../rtcu/recipe-weave.js';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { Command } from 'commander';
import { registerRemoteSupport } from '../../../cli/browser-remote-support.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'RTCU-ELEMENT-ANCHOR-STABLE';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Element anchoring succeeds across three UI layout variations',
    async run(ctx) {
      const store = createRecipeStore(join(ctx.universeRoot, 'anchors'), 'synthetic-scene-signing-key');
      const failures: string[] = [];
      const check = (name: string, pass: boolean) => {
        ctx.recorder.event('rtcu.anchor.check', { name, pass });
        if (!pass) failures.push(name);
      };

      let shift = 0;
      let scale = 1;
      let whitespace = false;
      let reverse = false;
      let edge = '';
      let done = false;
      let clicks: string[] = [];

      const element = (role: string, name: string, y: number): ScreenElement => ({
        layer: 'ax',
        role,
        name,
        box: { x: 100 + shift, y: y * scale + shift, w: 80 * scale, h: 20 * scale },
      });

      const view = (): ScreenView => {
        const target = element('button', whitespace ? '  Save\u00a0 draft  ' : 'Save draft', 160);
        let elements: ScreenElement[] = [
          element('button', 'Save draft', 20),
          element('heading', 'Current note', 100),
          target,
          element('link', 'Save draft', 220),
        ];
        if (edge === 'missing') elements = elements.filter(e => e.role !== 'heading');
        if (edge === 'duplicate-reference') elements.push(element('heading', 'Current note', 300));
        if (edge === 'duplicate-target') elements.push(element('button', 'Save draft', 260));
        if (edge === 'renamed') elements[2] = { ...target, name: 'Delete draft' };
        if (reverse) elements.reverse();
        if (edge === 'covered') elements.push({ ...target, role: 'dialog', name: 'Modal' });
        return { app: 'Fixture Notes', title: done ? 'Saved' : 'Editor', elements };
      };

      const run = () => runWithRecipe(
        { goal: 'Save the current note', target_app: 'Fixture Notes' },
        {
          store,
          scenario: ID,
          now: () => 0,
          planner: async ({ from }) => (from ? { ok: false, reason: 'Review changed UI' } : { ok: true, lines: ['click 140 170'] }),
          driver: {
            mode: 'dry-run',
            observe: async () => view(),
            perform: async (line: string, _step: RecipeStep) => {
              clicks.push(line);
              const target = view().elements.find(e => e.role === 'button' && e.name.trim().replace(/\s+/g, ' ') === 'Save draft' && e.box.y === 160 * scale + shift);
              if (target && line === `click ${target.box.x + target.box.w / 2} ${target.box.y + target.box.h / 2}`) done = true;
            },
          },
        },
      );

      const recorded = await run();
      check('record relative identity', recorded.recipeSaved && !!recorded.recipe?.steps[0]?.target.anchor);
      check(
        'weave preserves anchor',
        !!recorded.recipe && JSON.stringify(weaveToRecipe(recipeToWeave(recorded.recipe), 'synthetic-scene-signing-key')) === JSON.stringify(recorded.recipe),
      );

      const variants = [
        { shift: 60, scale: 1, whitespace: false, reverse: false, click: 'click 200 230' },
        { shift: 0, scale: 2, whitespace: false, reverse: true, click: 'click 180 340' },
        { shift: 25, scale: 1, whitespace: true, reverse: true, click: 'click 165 195' },
      ];

      let anchored = 0;
      for (const [i, v] of variants.entries()) {
        ({ shift, scale, whitespace, reverse } = v);
        done = false;
        clicks = [];
        const result = await run();
        const pass = result.outcome === 'done'
          && result.path === 'recipe'
          && result.modelCalls === 0
          && JSON.stringify(clicks) === JSON.stringify([v.click]);
        check(`variation ${i + 1}`, pass);

        // Replay the same signed recipe through the shipped graph capability entry.
        done = false;
        clicks = [];
        const entry = createComputerUseProvider({
          gateway: { key: 'synthetic', baseUrl: 'https://example.invalid', model: 'synthetic' },
          policy: { timeoutMs: 1000, pollMs: 100 },
          async bind() { throw new Error('Unexpected standard computer-use path'); },
          recipeStore: store,
          recipeDriver: {
            mode: 'dry-run', observe: async () => view(), perform: async (line: string, _step: RecipeStep) => {
              clicks.push(line);
              const target = view().elements.find(e => e.role === 'button' && e.name.trim().replace(/\s+/g, ' ') === 'Save draft' && e.box.y === 160 * scale + shift);
              if (target && line === `click ${target.box.x + target.box.w / 2} ${target.box.y + target.box.h / 2}`) done = true;
            },
          },
        });
        const step = 'anchor';
        const replay = await entry({ graphId: ID, nodeId: step, runId: `anchor-${i}`, outputs: {}, input: {},
          stateRoot: ctx.universeRoot, nodeInput: { type: 'computer-use', recipe: recorded.recipe!.key } });
        const shippedPass = replay.outcome === 'done' && done && JSON.stringify(clicks) === JSON.stringify([v.click]);
        if (pass && shippedPass) anchored += 1;
        check(`shipped variation ${i + 1}`, shippedPass);
      }

      for (edge of ['missing', 'duplicate-reference', 'duplicate-target', 'covered', 'renamed']) {
        done = false;
        clicks = [];
        const result = await run();
        check(
          `stop ${edge}`,
          result.outcome === 'failed'
            && clicks.length === 0
            && result.repair?.action === 'review-required'
            && !!result.mismatch,
        );
      }

      const hosts = [0, 1].map(index => ({ host: `sim-anchor-${index}`, tags: ['os:windows', 'role:win-test', 'arch:x86_64'],
        roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }));
      const root = join(ctx.universeRoot, 'failover');
      const head = 'b'.repeat(40);
      const deployed: string[] = [], started: string[] = [];
      const failover = await runScenario({ root, store: winStore(root, () => head), head, pr: ctx.seed,
        scenario: 'first-run-no-wsl', hosts, transport(host) { return {
          async deploy() { deployed.push(host); if (host === hosts[0]!.host) throw Object.assign(Error('unreachable'), { code: 'ECONNREFUSED' }); },
          async *run() { started.push(host); yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 }); },
          async stop() { return true; }, async fetch() { throw Error('No frames expected'); },
        }; } });
      check('unreachable host failover', JSON.stringify(deployed) === JSON.stringify(hosts.map(h => h.host))
        && JSON.stringify(started) === JSON.stringify([hosts[1]!.host]) && failover.result === 'needs-human' && failover.reason === 'uac');

      let connections = 0;
      const output: string[] = [];
      const cli = new Command();
      registerRemoteSupport(cli, text => output.push(text), () => {}, {
        consent: async () => false,
        probe: { sshHostname: async () => '100.64.0.1', peers: async () => [{ dnsName: 'sim-anchor.tailnet.invalid', ips: ['100.64.0.1'] }] },
        fetch: Object.assign(async () => { connections++; return new Response(null, { status: 200 }); }, { preconnect: fetch.preconnect }) as typeof fetch,
      });
      await cli.parseAsync(['remote-support', '--host', 'sim-anchor'], { from: 'user' });
      check('remote support without consent', connections === 0 && JSON.parse(output[0]!).code === 'consent-denied');

      ctx.recorder.event('simkit.metric', { tasks: variants.length, completed: anchored, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });

      if (failures.length > 0) {
        return simWorldFailure(failures[0]!, failures.join(', '));
      }
      return { ok: true };
    },
  },
];
