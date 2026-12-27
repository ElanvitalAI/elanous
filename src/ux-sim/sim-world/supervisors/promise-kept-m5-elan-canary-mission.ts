// PROMISE-KEPT-M5-ELAN-CANARY-MISSION — Daily canary records external workdir as hint and keeps world locations hint-free
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as dailyScenarios } from './elan-canary-mission.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-M5-ELAN-CANARY-MISSION',
    title: 'Daily canary records external workdir as hint and keeps world locations hint-free',
    async run(ctx) {
      const root = ctx.universeRoot;
      const checkout = resolve(import.meta.dir, '../../../..');
      const repo = join(root, 'hq');
      const install = join(root, 'installation');
      const externalState = join(root, 'external-state');
      const worldState = join(root, 'world-state');
      for (const dir of [repo, install, externalState, worldState]) mkdirSync(dir, { recursive: true });
      const git = (...args: string[]) => {
        const out = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
        if (out.exitCode !== 0) throw new Error(`git fixture failed: ${new TextDecoder().decode(out.stderr)}`);
      };
      git('init', '-q');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture');

      const simConfig = {
        organs: ['subagent', 'hand'],
        locations: { shell: 'sim-shell', window: 'sim-window' },
        host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 },
        summary: 'evidence: README summary',
      };
      writeFileSync(join(externalState, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
      writeFileSync(join(externalState, 'elan-test-sim.json'), JSON.stringify(simConfig));
      writeFileSync(join(worldState, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
      writeFileSync(join(worldState, 'elan-test-sim.json'), JSON.stringify(simConfig));

      const externalRunner = join(root, 'external-runner.ts');
      writeFileSync(externalRunner, `
        import { setElanousConfigDir } from ${JSON.stringify(join(checkout, 'src/elanous-config-dir.ts'))};
        import { setTestStateRoot } from ${JSON.stringify(join(checkout, 'src/nexus/paths.ts'))};
        import { runDailyCanary, readDailyCanary } from ${JSON.stringify(join(checkout, 'src/kit/elan-canary/daily.ts'))};
        setTestStateRoot(${JSON.stringify(externalState)});
        setElanousConfigDir(${JSON.stringify(externalState)});
        // Exercise an explicitly external workdir as before, independently of the canary's internal provenance.
        const { openTemplateElan } = await import(${JSON.stringify(join(checkout, 'src/loop-agent/v5/elan-template-run.ts'))});
        const row = await runDailyCanary({ stateRoot: ${JSON.stringify(externalState)}, open: (template, req, opts) => openTemplateElan(template, req, { ...opts, canaryWorktree: false }) });
        console.log('EXTERNAL_CANARY ' + JSON.stringify({ row, saved: readDailyCanary(${JSON.stringify(externalState)}) }));
      `);

      const hintFreeState = join(root, 'hint-free-state');
      mkdirSync(hintFreeState, { recursive: true });
      writeFileSync(join(hintFreeState, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
      writeFileSync(join(hintFreeState, 'elan-test-sim.json'), JSON.stringify(simConfig));
      const hintFreeRunner = join(root, 'hint-free-runner.ts');
      writeFileSync(hintFreeRunner, `
        import { setElanousConfigDir } from ${JSON.stringify(join(checkout, 'src/elanous-config-dir.ts'))};
        import { setTestStateRoot } from ${JSON.stringify(join(checkout, 'src/nexus/paths.ts'))};
        import { runDailyCanary, readDailyCanary } from ${JSON.stringify(join(checkout, 'src/kit/elan-canary/daily.ts'))};
        setTestStateRoot(${JSON.stringify(hintFreeState)});
        setElanousConfigDir(${JSON.stringify(hintFreeState)});
        const { openTemplateElan, insideGitCheckout } = await import(${JSON.stringify(join(checkout, 'src/loop-agent/v5/elan-template-run.ts'))});
        let supplied: string | null = null, checkoutExists = false, missionRepo: string | null = null, missionId: string | null = null;
        const row = await runDailyCanary({ stateRoot: ${JSON.stringify(hintFreeState)}, open: async (template, req, opts) => {
          supplied = opts?.cwd ?? null;
          checkoutExists = !!supplied && insideGitCheckout(supplied);
          const opened = await openTemplateElan(template, req, opts);
          if ('refused' in opened) return opened;
          return { ...opened, handle: { ...opened.handle, done: opened.handle.done.then(result => {
            missionRepo = result.workdir?.repo ?? null;
            missionId = result.id;
            return result;
          }) } };
        } });
        console.log('HINT_FREE_CANARY ' + JSON.stringify({ row, saved: readDailyCanary(${JSON.stringify(hintFreeState)}), supplied, checkoutExists, missionRepo, missionId }));
      `);

      const worldRunner = join(root, 'world-runner.ts');
      writeFileSync(worldRunner, `
        import { setElanousConfigDir } from ${JSON.stringify(join(checkout, 'src/elanous-config-dir.ts'))};
        import { setTestStateRoot } from ${JSON.stringify(join(checkout, 'src/nexus/paths.ts'))};
        import { issueWriterKey, signDesiredWrite } from ${JSON.stringify(join(checkout, 'src/nexus/world/guard.ts'))};
        import { GuideStore, guideWritePayload } from ${JSON.stringify(join(checkout, 'src/nexus/world/guide/store.ts'))};
        import { loadCanaryPolicy } from ${JSON.stringify(join(checkout, 'src/kit/elan-canary/daily.ts'))};
        import { openTemplateElan } from ${JSON.stringify(join(checkout, 'src/loop-agent/v5/elan-template-run.ts'))};
        setTestStateRoot(${JSON.stringify(worldState)});
        setElanousConfigDir(${JSON.stringify(worldState)});
        issueWriterKey(${JSON.stringify(worldState)}, 'GUARDIAN');
        const store = new GuideStore(${JSON.stringify(worldState)});
        const route = { owner: 'LOCAL', subscribers: [], basis: 'sim-fixture' };
        const model = {
          schema: 'world-model/1' as const,
          adapter: 'test-world',
          sourceHash: 'hash-1',
          sources: [{ name: 'fixture', hash: 'hash-1' }],
          coordinator: 'LOCAL',
          actors: [
            { id: 'USER', class: 'person' as const, area: 'local', answers: 'yes' as const, slaMin: 5, up: null },
            { id: 'LOCAL', class: 'agent' as const, area: 'local', answers: 'budget' as const, slaMin: 1, up: 'USER' },
          ],
          signals: {
            'need.resource': route,
            'need.capacity': route,
            'health.stall': route,
            'pr.ready': route,
            'evidence.ready': route,
            'proposal.over-cap': { owner: 'USER', subscribers: [], basis: 'sim-fixture' },
            'result.done': route,
          },
          capsules: [],
          secretScopes: [],
          limits: {},
          contracts: [],
          workdir: { repo: ${JSON.stringify(repo)}, worktreeRoot: '.worktrees', salvageRoot: '.salvage', eln: null, gate: null },
        };
        store.put(model, { by: 'GUARDIAN', signature: signDesiredWrite(${JSON.stringify(worldState)}, 'GUARDIAN', guideWritePayload(model)) });
        store.close();
        const policy = loadCanaryPolicy();
        const req = { goal: policy.goal, owner: policy.owner, doneWhen: policy.doneWhen };
        const implicitOpen = await openTemplateElan(policy.template, req);
        if ('refused' in implicitOpen) throw new Error('implicitOpen refused: ' + implicitOpen.refused);
        const implicitRes = await implicitOpen.handle.done;
        implicitOpen.close();
        const explicitWorldOpen = await openTemplateElan(policy.template, req, { cwd: ${JSON.stringify(repo)} });
        if ('refused' in explicitWorldOpen) throw new Error('explicitWorldOpen refused: ' + explicitWorldOpen.refused);
        const explicitWorldRes = await explicitWorldOpen.handle.done;
        explicitWorldOpen.close();
        console.log('WORLD_RUNS ' + JSON.stringify({
          implicit: { verdict: implicitRes.verdict, hints: implicitRes.hints ?? null, repoSource: implicitRes.workdir?.provenance?.repo ?? null },
          explicitWorld: { verdict: explicitWorldRes.verdict, hints: explicitWorldRes.hints ?? null, repoSource: explicitWorldRes.workdir?.provenance?.repo ?? null },
        }));
      `);

      const runChild = async (script: string, cwd: string, state: string, prefix: string) => {
        const child = Bun.spawn([process.execPath, script], {
          cwd,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { PATH: process.env.PATH, HOME: root, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'test' },
        });
        const [output, errors, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        const line = output.split('\n').find(s => s.startsWith(prefix));
        return { exit, errors, data: line ? JSON.parse(line.slice(prefix.length)) : null };
      };

      const hintFree = await runChild(hintFreeRunner, install, hintFreeState, 'HINT_FREE_CANARY ');
      const ext = await runChild(externalRunner, install, externalState, 'EXTERNAL_CANARY ');
      const worldRes = await runChild(worldRunner, repo, worldState, 'WORLD_RUNS ');
      ctx.recorder.event('promise-kept.canary.external', ext);
      ctx.recorder.event('promise-kept.canary.world', worldRes);

      const extRow = ext.data?.row;
      const extSaved = ext.data?.saved;
      const imp = worldRes.data?.implicit;
      const expW = worldRes.data?.explicitWorld;

      const checks = [
        ext.exit === 0 && extRow?.status === 'done' && extRow?.completionRate === 1 && extRow?.hints === 1 && extRow?.hintFreeCompletionRate === 0,
        Array.isArray(extSaved) && extSaved.length === 1 && extSaved[0].hintFreeCompletionRate === 0 && extSaved[0].hints === 1,
        worldRes.exit === 0 && imp?.verdict === 'done' && Array.isArray(imp?.hints) && imp.hints.length === 0 && String(imp?.repoSource).startsWith('world-guide '),
        expW?.verdict === 'done' && Array.isArray(expW?.hints) && expW.hints.length === 0 && String(expW?.repoSource).startsWith('world-guide '),
      ];
      if (!checks.every(Boolean)) {
        return simWorldFailure('External workdir hint or world-supplied location contract failed', JSON.stringify({ checks, ext, worldRes }));
      }
      const saved = hintFree.data?.saved;
      const actual = saved?.[0];
      const failures: string[] = [];
      const check = (name: string, expected: unknown, observed: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      check('hint-free child exit', 0, hintFree.exit);
      check('supplied worktree is a checkout', true, hintFree.data?.checkoutExists ?? null);
      check('supplied worktree is distinct from HQ repo', false, hintFree.data?.supplied === repo);
      check('mission workdir matches supplied worktree', hintFree.data?.supplied ?? 'a supplied worktree', hintFree.data?.missionRepo ?? null);
      check('saved run is that mission', hintFree.data?.missionId ?? 'a mission id', actual?.runId ?? null);
      check('saved row count', 1, saved?.length ?? null);
      check('saved status', 'done', actual?.status ?? null);
      check('saved hints', 0, actual?.hints ?? null);
      check('saved completion rate', 1, actual?.completionRate ?? null);
      check('saved hint-free completion rate', 1, actual?.hintFreeCompletionRate ?? null);
      check('saved execution mode', 'live', actual?.mode ?? null);
      if (failures.length) return simWorldFailure('Hint-free daily mission: ' + failures.join('; '), JSON.stringify(hintFree));
      return dailyScenarios[0].run(ctx);
    },
  },
];
