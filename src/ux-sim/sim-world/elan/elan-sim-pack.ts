// ELAN-SIM-SIMKIT-PACK cell scene (정본 내부 문서 `ELAN-SIM` §6a) — split out of #45628 (the brain replay stays there).
// Real driver: the real tick door (supervisorTick via runElanSimScene) · the SimKit pack resolver `eln sim run` reads · the judge's
// real evidence-command planner. Expectations are literals (scene ids · refs · digests compared across doors).
import { simCli } from '../../in-process-cli.js';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { parseEvidenceRunCommand } from '../../../release-loop/checklist-evidence-run.js';
import { allRegisteredElanScenes, packOutcome, packShardIds, runElanSimPackRef } from '../../elan-sim/pack.js';
import { runElanSimFile, runElanSimScene, type ElanSimReceipt } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const SCENES = resolve(import.meta.dir, '../../elan-sim/scenes');
const BRD = join(SCENES, 'brd/BRD-RATE-VS-STOCK.yaml');
const DSP = join(SCENES, 'dsp/DSP-LINT-REFUSED.yaml');
const fail = (diff: string) => ({ ok: false as const, diff: diff.slice(0, 4000) });
const sceneOf = (text: string) => {
  const p = parseElanSimScene(text);
  if (!p.scene) throw new Error(p.errors.join(' · '));
  return p.scene;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SIM-SIMKIT-PACK',
    title: 'every registered elan scene is a SimKit pack scene elan/<SCENE>; sim run, the judge evidence argv and the Weave Play seam share one receipt',
    async run(ctx) {
      // ① the pack shard lists exactly the registered scene files
      const registered = allRegisteredElanScenes().map(s => s.id);
      const shard = packShardIds();
      const want = ['BRD-DENY-LIST', 'BRD-RATE-VS-STOCK', 'BRD-TRIGGER-STARVATION', 'COS-REVERT-CLEAN-WINDOW', 'COS-REVERT-CONFOUNDER', 'DSP-LINT-REFUSED', 'HOLD-PINGPONG-SPLIT1-HAND04', 'MK-MAIL-TO-GOAL', 'SUP-AUDIT-FALSE-NORMAL', 'SUP-AUDIT-FALSE-NORMAL-UNANSWERED-MAIL', 'TC-MAIL-TO-GOAL', 'TRIGGER-SHARE-CADENCE', 'UX-MAIL-RECEIPT-NO-LOOP'];
      if (JSON.stringify(registered) !== JSON.stringify(want) || JSON.stringify([...shard].sort()) !== JSON.stringify(want)) {
        return fail(`pack drift: registered ${registered.join(',')} · shard ${shard.join(',')}`);
      }
      // ② the shared module: the scene's SimKit run records the same receipt digest `eln sim elan` produces
      const mod = await import('./elan-sim-scenes.js');
      const scenario = mod.simWorldScenarios.find(s => s.id === 'DSP-LINT-REFUSED')!;
      const events: Array<{ name: string; data: Record<string, unknown> }> = [];
      const recorder = Object.create(ctx.recorder) as typeof ctx.recorder;
      recorder.event = (name, data = {}) => { events.push({ name, data: { ...data } }); };
      const out = await scenario.run(Object.assign(Object.create(ctx) as typeof ctx, { recorder }));
      const direct = (await runElanSimFile(DSP, 'dsp')).receipt!;
      if (!out.ok || JSON.stringify(mod.simWorldScenarios.map(s => s.id).sort()) !== JSON.stringify(want) || events[0]?.data.digest !== direct.digest) {
        return fail(`module: ${JSON.stringify({ out, events, digest: direct.digest })}`);
      }
      // ③ the SimKit resolver (what `eln sim run` reads): elan/<SCENE> = one scene · elan/elan-sim-scenes = all of them, from this module
      //   (the CLI run itself is the cell's E4 — a sim run inside a sim run is refused by the sandbox, so it is not nested here)
      const one = resolveSimKitPackRef('elan/DSP-LINT-REFUSED');
      const all = resolveSimKitPackRef('elan/elan-sim-scenes');
      const rows = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT).scenarios.filter(r => want.includes(r.id));
      if (one.kind !== 'scene' || one.scenes.join(',') !== 'DSP-LINT-REFUSED' || all.kind !== 'shard' || JSON.stringify([...all.scenes].sort()) !== JSON.stringify(want)
        || rows.length !== want.length || rows.some(r => r.module !== 'src/ux-sim/sim-world/elan/elan-sim-scenes.ts')) {
        return fail(`pack ref: ${JSON.stringify({ one, all, rows })}`);
      }
      // ④ the judge's evidence-command planner accepts the pack ref and refuses an unregistered one
      const plan = parseEvidenceRunCommand('eln sim run elan/DSP-LINT-REFUSED');
      const bad = parseEvidenceRunCommand('eln sim run elan/NO-SUCH-ELAN-SCENE');
      if (!('argv' in plan) || plan.argv.join(' ') !== 'eln sim run elan/DSP-LINT-REFUSED' || !('refused' in bad)) return fail(`evidence planner: ${JSON.stringify({ plan, bad })}`);
      // ⑤ the Weave Play seam: ref → the same receipt BYTES the real `eln sim elan` CLI prints (spawned · full JSON serialization, not
      //    the digest alone) · unknown refs and other worlds throw (never a guessed scene)
      const node = await runElanSimPackRef({ ref: 'elan/BRD-RATE-VS-STOCK' });
      const brd = (await runElanSimFile(BRD, 'brd')).receipt!;
      const cli = await simCli(['sim', 'elan', 'brd', '--scene', 'BRD-RATE-VS-STOCK', '--json'], { mode: 'spawn', allowPaths: [['sim', 'elan']], stateRoot: ctx.universeRoot, env: { TMPDIR: ctx.universeRoot }, timeoutMs: 120_000 });
      let cliReceipts: ElanSimReceipt[] = [];
      try { cliReceipts = JSON.parse(cli.stdout) as ElanSimReceipt[]; } catch { /* not JSON → the check below fails with the output */ }
      const bytes = (r: unknown) => JSON.stringify(r);
      // the raw stdout bytes (not a parse → re-serialize): the CLI prints JSON.stringify([receipt], null, 2) + newline (src/cli/sim-elan-cli.ts)
      const rawEqual = cli.stdout === `${JSON.stringify([node], null, 2)}\n`;
      if (node.verdict !== 'pass' || cli.exitCode !== 0 || cliReceipts.length !== 1 || !rawEqual || bytes(node) !== bytes(brd)
        || bytes(events[0]?.data.receipt) !== bytes(direct)) {
        return fail(`node seam bytes: ${JSON.stringify({ verdict: node.verdict, rc: cli.exitCode, cli: cliReceipts.length, rawEqual, node: node.digest, brd: brd.digest, out: cli.stdout.slice(0, 300), err: cli.stderr.slice(0, 300) })}`);
      }
      for (const ref of ['elan-organ/BRD-RATE-VS-STOCK', 'elan/NO-SUCH-ELAN-SCENE']) {
        let threw = false;
        try { await runElanSimPackRef({ ref }); } catch { threw = true; }
        if (!threw) return fail(`node seam must refuse ${ref}`);
      }
      // ⑥ an unsupported kind as a pack scene is a fail, never a pass
      const plain = await runElanSimScene(sceneOf('schema: elan-sim-scene@1\nid: DSP-PLAIN\nagent: dsp\nstart: "2026-12-12T00:00:00Z"\nticks: [{}]\nexpect: [{ kind: acted }]\n'));
      const o = packOutcome(plain);
      if (o.ok || o.reason !== 'elan-sim unsupported') return fail(`unsupported must not pass: ${JSON.stringify(o)}`);
      ctx.recorder.event('elan-sim.pack', { scenes: registered.length, digest: direct.digest, node: node.digest });
      return { ok: true };
    },
  },
];
