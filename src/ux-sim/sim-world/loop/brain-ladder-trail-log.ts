// BRAIN-LADDER-TRAIL-LOG — replays:
// "합성 사다리(skip·fail·ok) 한 턴 뒤 eln logs --category loop-voice --grep <site> 에 단계 결과와 ms 한 줄"
// Drives REAL `agentVoiceLlm` (`src/loop-agent/role-llm.ts`) with synthetic ladder (skip -> fail -> ok)
// and queries `simCli(['--config-dir', configDir, 'logs', '--category', 'loop-voice', '--grep', site])`.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import {
  agentVoiceLlm,
  parseLoopVoice,
  resetExhaustedVoiceProviders,
  type RoleLlmDeps,
} from '../../../loop-agent/role-llm.js';
import { LogStore, StoreSink } from '../../../mss/logging/log-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const ROUTES = {
  'terra-sub': { provider: 'codex', model: 'sim-terra-model', accounts: ['acct-a'] },
  'grok-fast': { provider: 'grok', model: 'grok-3' },
  'glm-ok': { provider: 'openrouter', model: 'glm-4.5' },
} as const;

const POLICY = parseLoopVoice({
  subscription_full_at: 'high',
  pay_sample_max_age_min: 15,
  failed_step_cooldown_min: 5,
  grades: {
    super: [
      { route: 'terra-sub', pay: 'subscription_only' },
      'route:grok-fast',
      'route:glm-ok',
    ],
  },
});

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const configDir = join(root, 'config');
  mkdirSync(join(configDir, 'logs'), { recursive: true });
  resetExhaustedVoiceProviders();

  const store = new LogStore(join(configDir, 'logs', 'logs.db'), { instance: 'test' });
  const sink = new StoreSink(store, 'loop-agent', { installExitHandlers: false });
  const unregisterSink = debug.registerSink(sink);

  const site = `loop-agent:sim-brain-${seed}`;
  let clock = 1_700_000_000_000 + seed * 10_000;
  const now = () => clock;

  const deps: RoleLlmDeps = {
    resolve: () => null,
    provider: (name, model) => ({ name, model }),
    stream: async (_msgs, opts) => {
      clock += 25;
      if (opts.model === 'grok-3') throw new Error('synthetic grok failure');
      return `ok-from-${String(opts.model)}`;
    },
  };

  let res: { text: string; model: string; trail?: readonly string[] };
  let grade: string | null;
  try {
    const voice = agentVoiceLlm(
      { id: `sim-brain-${seed}`, voice: { role: 'coordinator', model: 'super' } },
      { site, purpose: 'brain', timeoutMs: 5_000 },
      deps,
      POLICY,
      ROUTES,
      {
        sample: () => ({ levels: { 'acct-a': 'high' }, at: new Date(clock).toISOString() }),
        now,
        levelOrder: ['low', 'medium', 'high', 'critical'],
      },
    );
    grade = voice.grade;
    if (!voice.llm) return fail('agentVoiceLlm returned null', site);
    res = await voice.llm.complete('sys', 'usr');

    // E1: empty chain on brain still returns null without writing a turn log
    const empty = agentVoiceLlm(
      { id: `sim-empty-${seed}`, voice: { role: 'coordinator', model: 'missing-grade' } },
      { site: `loop-agent:sim-empty-${seed}`, purpose: 'brain', timeoutMs: 5_000 },
      deps,
      POLICY,
      ROUTES,
    );
    if (empty.llm !== null) return fail('expected null llm for unknown brain grade', site);
  } finally {
    sink.close();
    unregisterSink();
    store.close();
  }

  // E1: preserve return shape and trail content
  if (res.text !== 'ok-from-glm-4.5' || res.model !== 'openrouter/glm-4.5') {
    return fail('unexpected complete result', JSON.stringify(res));
  }

  const logsRes = await simCli(
    ['--config-dir', configDir, 'logs', '--category', 'loop-voice', '--grep', site],
    {
      mode: 'in-process',
      stateRoot: configDir,
      configRoot: configDir,
      allowPaths: [['logs']],
    },
  );

  if (logsRes.exitCode !== 0) {
    return fail('simCli logs failed', `exit=${logsRes.exitCode} stderr=${logsRes.stderr}`);
  }

  const lines = logsRes.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes(site));

  if (lines.length === 0) {
    return fail('missing loop-voice log line for site', `stdout=${logsRes.stdout}`);
  }

  const line = lines[lines.length - 1]!;
  if (!line.includes('skip') || !line.includes('fail') || !line.includes('ok') || !/"ms":\s*[1-9]\d*/.test(line)) {
    return fail('loop-voice log line missing step outcomes or ms', line);
  }

  return {
    seed,
    site,
    grade,
    model: res.model,
    trailCount: res.trail?.length ?? 0,
    logLine: line,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 3; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('brain-ladder-trail-log', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BRAIN-LADDER-TRAIL-LOG',
    title: 'Synthetic brain ladder (skip, fail, ok) logs one loop-voice line with step outcomes and ms',
    run,
  },
];
