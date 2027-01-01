// GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF — SPOT-IMAGE-NODE-PTY-MISSING (0.4.20).
// S: 12-19 some spot images came up without node-pty and bufferutil (websocket ← telegram — `bun build src/index.ts` resolves it)
//    → release-build-gate RED on those hosts, found by the guest PR, not by the host's own readiness probe (it loaded node-pty only).
// Q: is a host whose checkout cannot load node-pty OR bufferutil not-ready (named), and is it held from every gated placement lane
//    (pregate · full-gate · tsc · test-run · hand placement) until a re-probe after the image rebuild reads ready?
// REAL path: the shipped graphs/policies/host-readiness.yaml (loadReadinessPolicy) · probeScript run by the host sh in a temp HOME
//   (the real node loads the modules) · parseProbe · judgeReadiness · readinessBlocks. Fakes: the checkout (a .git dir ⊕ node_modules
//   with stub modules), the non-native probe lines (bun · tailnet · disk … from a full host) · seeds 1..3 vary which module is missing.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeReadiness, loadReadinessPolicy, parseProbe, probeScript, readinessBlocks } from '../../../kit/host-readiness/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const FULL = { os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0', tailnet: 'ok', disk_free_kb: String(200 * 1048576),
  mem_total_kb: String(32 * 1048576), epoch: '1797627893', pty_spawn: 'ok' };

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const P = loadReadinessPolicy();
  // #48929 requires measured spot-hand roles as well as the native-module base probe.
  const contract = loadReadinessContract();
  const passed = [...contract.checks.keys()];
  for (const m of ['node-pty', 'bufferutil']) if (!P.native.includes(m)) return fail(`host-readiness.yaml checks.node_modules.native must list ${m}`, P.native);
  if (spawnSync('sh', ['-c', 'command -v node'], { encoding: 'utf8' }).status !== 0) return fail('unmeasured: this host has no node to load the modules with', null);
  const lanes = ['pregate', 'full-gate', 'tsc', 'test-run', 'hand-placement'].filter(l => P.gate.purposes.includes(l));
  if (lanes.length < 5) return fail('the readiness gate must cover pregate · full-gate · tsc · test-run · hand-placement', P.gate.purposes);

  const probeHost = (seed: number, tag: string, present: readonly string[]) => {
    const home = mkdtempSync(join(ctx.universeRoot, `seed-${seed}-${tag}-`));
    const repo = join(home, P.repoPaths[0]!);
    // The unrelated CLI probes must not contact real services from this synthetic host.
    const bin = join(home, '.bun', 'bin');
    mkdirSync(bin, { recursive: true });
    for (const name of ['gh', 'eln', 'elanous']) writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    mkdirSync(join(repo, '.git'), { recursive: true });
    // Node searches parent directories too. A missing image module must fail to load even when an ancestor has it installed.
    for (const mod of P.native) {
      const d = join(repo, 'node_modules', mod);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'index.js'), present.includes(mod) ? 'module.exports = {};\n' : 'throw new Error("module missing from image");\n');
    }
    const r = spawnSync('sh', ['-c', probeScript(P)], { encoding: 'utf8', env: { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '', HOME: home }, timeout: 30_000 });
    const probe = parseProbe(r.stdout ?? '');
    return { probe, judged: judgeReadiness({ ...FULL, repo: probe.repo ?? '', modules: probe.modules ?? '', native: probe.native ?? '' }, P, 0) };
  };
  const at = '2026-12-19T10:00:00.000Z';

  for (const seed of [1, 2, 3]) {
    // seed 1: bufferutil missing (the new check) · seed 2: node-pty missing (the old one) · seed 3: both
    const missing = seed === 1 ? ['bufferutil'] : seed === 2 ? ['node-pty'] : ['node-pty', 'bufferutil'];
    const present = P.native.filter(m => !missing.includes(m));

    // ① the 12-19 spot image: the real probe names exactly the modules that did not load · the host is not-ready on node_modules
    const bad = probeHost(seed, 'image', present);
    if (bad.probe.native !== `fail:${missing.join(',')}`) return fail(`seed ${seed}: the probe must name the missing modules`, bad.probe);
    if (bad.judged.verdict !== 'not-ready' || JSON.stringify(bad.judged.failed) !== '["node_modules"]') return fail(`seed ${seed}: a host missing ${missing} is not-ready on node_modules`, bad.judged);
    const value = bad.judged.checks.find(c => c.id === 'node_modules')!.value;
    if (!missing.every(m => value.includes(m))) return fail(`seed ${seed}: the check value names the module for the image rebuild`, value);

    // ② quarantine: the row keeps it out of every gated lane (a spot · relay host)
    const row = { verdict: bad.judged.verdict, at, failed: bad.judged.failed, passed };
    for (const lane of lanes) {
      const why = readinessBlocks({ host: `spot-aws-${seed}`, preemptible: true, readiness: row }, lane, P, null, contract, Date.parse(at));
      if (why !== 'readiness not-ready: node_modules') return fail(`seed ${seed}: ${lane} must hold the host`, why);
    }

    // ③ after the image rebuild: both modules load → ready → admitted again
    const fixed = probeHost(seed, 'rebuilt', P.native);
    if (fixed.probe.native !== 'ok' || fixed.judged.verdict !== 'ready') return fail(`seed ${seed}: the rebuilt image is ready`, { probe: fixed.probe, judged: fixed.judged.failed });
    for (const lane of lanes) if (readinessBlocks({ host: `spot-aws-${seed}`, preemptible: true, readiness: { verdict: 'ready', at, failed: [], passed } }, lane, P, null, contract, Date.parse(at)) !== null)
      return fail(`seed ${seed}: a ready re-probe admits ${lane}`, lane);
    ctx.recorder.event(`spot-image-native-seed-${seed}`, { missing, native: bad.probe.native, lanes: lanes.length });
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SPOT-IMAGE-NODE-PTY-MISSING-PROOF',
    title: '스팟 이미지 네이티브 모듈 누락 — node-pty·bufferutil 을 하나씩 로드해 빠진 이름을 적고 not-ready → 모든 관문 목적에서 격리 · 재빌드 뒤 ready 면 재입장',
    run: scene,
  },
];
