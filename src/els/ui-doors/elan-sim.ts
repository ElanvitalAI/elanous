// ELAN-SIM-ELS-SURFACE — the Elan Sim effect door of the YAML screen graphs/ui/screens/elan-sim.yaml
// (내부 문서 `ELS-UI-YAML` §11 · ELAN-SIM.md §6g). Not a widget: the ENGINE BINDING. It owns the screen's published values
// (`run:elan-sim/*` — no new binding source, §11d) and runs the authorized verbs of graphs/policies/els-ui-effects.yaml:
//   sim.select → pick an Elan / a scene · sim.run → `eln sim elan <agent> --scene <file> --json` in the TEST universe
//   (--test=<dir> --config-dir <dir> · the operating state/config env stripped) · sim.pause / sim.step → reveal ticks one by one.
// Stub/replay brains are deterministic, so «ticks 1..k revealed» equals the receipt of a `--ticks k` prefix run (proved by test).
// It never writes to an operating pane: the only process it starts is the engine above.
//
// 세 얼굴: 관측 = the receipt file <work>/receipts/<agent>/<scene>.json (the «last result» column) ⊕ state() /
//          판단 근거 = the scene's expect table ⊕ graphs/policies/elan-sim.yaml / 수복 = engine rc 2 or unreadable output → the result
//          card says 미지원/오류 with the reason (never counted as PASS) · the screen itself never breaks.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ElanSimReceipt } from '../../ux-sim/elan-sim/run.js';
import { loadElanSimPolicy, REPO_ROOT, type ElanSimPolicy } from '../../ux-sim/elan-sim/policy.js';
import { folderAgent, sceneFolder } from '../../ux-sim/elan-sim/scene.js';
import { elanousInvocation, spawnElanous } from '../../instance/spawn-elanous.js';
import type { UiValues } from '../ui-screen-host.js';

export interface EngineResult { readonly code: number; readonly stdout: string; readonly stderr: string }
/** `args` = the elanous arguments (no binary) · `stateDir` = the TEST universe root the child is stamped with (spawnElanous). */
export type EngineExec = (args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly stateDir: string }) => Promise<EngineResult>;

export interface ElanSimDoorDeps {
  readonly repoRoot?: string;
  readonly policy?: ElanSimPolicy;
  /** The test universe root (state · config · receipts). Default <tmp>/els-elan-sim-<uid>. */
  readonly workRoot?: string;
  readonly exec?: EngineExec;
  /** Values changed outside a key (the engine answered): repaint. */
  readonly changed?: () => void;
}

interface SceneRow { readonly id: string; readonly file: string; readonly knownDefect: boolean }
interface RunState { readonly agent: string; readonly scene: string; status: 'running' | 'done'; receipt: ElanSimReceipt | null; error: string | null; unsupported: boolean; receiptPath: string | null }

/** Environment keys that would point the child at the OPERATING universe — never passed to the engine. */
const OPERATING_ENV = ['ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR', 'ELANOUS_HOME', 'ELANOUS_NEXUS_URL', 'ELANOUS_NEXUS_TOKEN'];

const VERDICT: Readonly<Record<string, { text: string; tone: string }>> = {
  pass: { text: 'PASS', tone: 'ok' },
  fail: { text: 'RED', tone: 'error' },
  'known-defect': { text: 'known_defect', tone: 'warn' },
  unsupported: { text: 'Unsupported', tone: 'warn' },
  error: { text: '오류', tone: 'error' },
};

/** The one child launch: spawnElanous (the universe stamp helper) on this tree's bin, stamped with the test state dir. */
export const defaultEngineExec: EngineExec = (args, opts) => new Promise((done) => {
  const child = spawnElanous(args, { stateDir: opts.stateDir, cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (b: Buffer) => { stdout += b.toString('utf8'); });
  child.stderr?.on('data', (b: Buffer) => { stderr += b.toString('utf8'); });
  child.on('error', (e) => done({ code: 2, stdout, stderr: `${stderr}${e.message}` }));
  child.on('close', (code) => done({ code: code ?? 2, stdout, stderr }));
});

export interface ElanSimDoor {
  readonly values: () => UiValues;
  /** Runs one AUTHORIZED verb (the host already checked els-ui-effects.yaml). */
  readonly run: (verb: string, args: Readonly<Record<string, unknown>>) => void;
  /** Aim the screen at one Elan (the ctrl+b I key — ELAN-SIM-ELS-KEY follow-up — calls this with the selected tab's seat). false = it has no registered scenes (or a run is in flight). */
  readonly target: (agent: string) => boolean;
  /** The engine call for one scene — args · env (operating keys stripped) · the test state dir · the child's resolved argv/env
   *  (elanousInvocation — what spawnElanous will run) — the test-universe isolation, exposed for tests. */
  readonly engineCall: (agent: string, sceneFile: string) => { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly stateDir: string; readonly child: { readonly argv: readonly string[]; readonly env: Readonly<Record<string, string | undefined>> } };
  /** Resolves when the current run (if any) has finished. */
  readonly settled: () => Promise<void>;
  readonly state: () => { readonly agent?: string; readonly scene?: string; readonly revealed: number; readonly paused: boolean; readonly status: string };
}

export function createElanSimDoor(deps: ElanSimDoorDeps = {}): ElanSimDoor {
  const repoRoot = deps.repoRoot ?? REPO_ROOT;
  const policy = deps.policy ?? loadElanSimPolicy(join(repoRoot, 'graphs/policies/elan-sim.yaml'));
  const work = deps.workRoot ?? join(tmpdir(), `els-elan-sim-${process.getuid?.() ?? 'user'}`);   // one per OS user
  const exec = deps.exec ?? defaultEngineExec;
  const scenesRoot = join(repoRoot, policy.scenesRoot);

  const agents = (): string[] => existsSync(scenesRoot)
    ? readdirSync(scenesRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => folderAgent(d.name)).filter(a => scenesOf(a).length > 0).sort()
    : [];
  const scenesOf = (agent: string): SceneRow[] => {
    const dir = join(scenesRoot, sceneFolder(agent));
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(f => /\.ya?ml$/u.test(f)).sort().map(f => {
      const file = join(dir, f);
      let knownDefect = false;
      try { knownDefect = !!(parseYaml(readFileSync(file, 'utf8')) as { known_defect?: unknown } | null)?.known_defect; } catch { /* the engine names a broken scene */ }
      return { id: f.replace(/\.ya?ml$/u, ''), file, knownDefect };
    });
  };
  const receiptFile = (agent: string, scene: string): string => join(work, 'receipts', sceneFolder(agent), `${scene}.json`);
  const lastVerdict = (agent: string, scene: string): string | null => {
    try { return (JSON.parse(readFileSync(receiptFile(agent, scene), 'utf8')) as ElanSimReceipt).verdict; } catch { return null; }
  };

  let agentIdx = 0;
  let sceneIdx = 0;
  let paused = false;
  let revealed = 0;
  let run: RunState | null = null;
  let pending: Promise<void> = Promise.resolve();

  const current = (): { agent?: string; scene?: SceneRow } => {
    const list = agents();
    const agent = list[Math.min(agentIdx, Math.max(0, list.length - 1))];
    const scenes = agent ? scenesOf(agent) : [];
    return { ...(agent ? { agent } : {}), ...(scenes.length ? { scene: scenes[Math.min(sceneIdx, scenes.length - 1)]! } : {}) };
  };
  const tickCount = (): number => run?.receipt?.ticks.length ?? 0;

  const engineCall = (agent: string, sceneFile: string) => {
    const stateDir = join(work, 'state');
    const configDir = join(work, 'config');
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !OPERATING_ENV.includes(k)) env[k] = v;
    const args = [`--test=${stateDir}`, '--config-dir', configDir, 'sim', 'elan', agent, '--scene', sceneFile, '--json'];
    const inv = elanousInvocation(args, { stateDir, cwd: repoRoot, env: env as NodeJS.ProcessEnv });
    return { args, env, stateDir, child: { argv: [inv.command, ...inv.args], env: inv.env } };
  };

  const start = (): void => {
    const { agent, scene } = current();
    if (!agent || !scene || run?.status === 'running') return;
    const state: RunState = { agent, scene: scene.id, status: 'running', receipt: null, error: null, unsupported: false, receiptPath: null };
    run = state;
    const isCurrent = (): boolean => run === state;   // a late answer of an older run never touches the shown one
    revealed = 0;
    const call = engineCall(agent, scene.file);
    mkdirSync(join(work, 'state'), { recursive: true });
    mkdirSync(join(work, 'config'), { recursive: true });
    pending = exec(call.args, { cwd: repoRoot, env: call.env, stateDir: call.stateDir }).then((res) => {
      let receipt: ElanSimReceipt | null = null;
      try {
        const rows = JSON.parse(res.stdout) as Array<ElanSimReceipt | { errors?: string[] }>;
        const first = rows[0];
        if (first && 'schema' in first) receipt = first as ElanSimReceipt;
        else state.error = `장면 거절: ${((first as { errors?: string[] } | undefined)?.errors ?? []).slice(0, 2).join(' · ') || `rc ${res.code}`}`;
      } catch {
        state.error = `엔진 rc ${res.code}: ${(res.stderr.trim().split('\n').pop() ?? '').slice(0, 160)}`;
      }
      state.unsupported = res.code === 2;
      if (receipt) {
        const path = receiptFile(agent, scene.id);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
        state.receipt = receipt;
        state.receiptPath = path;
      }
      state.status = 'done';
      if (!isCurrent()) return;
      revealed = paused ? 0 : (receipt?.ticks.length ?? 0);
      deps.changed?.();
    });
  };

  const values = (): UiValues => {
    const list = agents();
    const { agent, scene } = current();
    const out: Record<string, unknown> = {};
    const status = !agent ? '장면 없음'
      : run?.status === 'running' ? `실행 중 · ${run.agent}/${run.scene}`
        : run && run.receipt && revealed < tickCount() ? `틱 ${revealed}/${tickCount()} · ${paused ? '멈춤' : '재생'}`
          : run ? `완료 · ${run.receipt ? VERDICT[run.receipt.verdict]?.text ?? run.receipt.verdict : VERDICT[run.unsupported ? 'unsupported' : 'error']!.text}`
            : `대기 · ${agent}/${scene?.id ?? '—'}${paused ? ' · 한 틱씩' : ''}`;
    out['run:elan-sim/ui'] = { status: { text: status, tone: run?.receipt ? VERDICT[run.receipt.verdict]?.tone ?? '' : '' } };
    out['run:elan-sim/agents'] = list.map(a => {
      const scenes = scenesOf(a);
      const verdicts = scenes.map(s => lastVerdict(a, s.id));
      const mark = verdicts.some(v => v === 'fail' || v === 'error') ? '✗' : verdicts.length && verdicts.every(v => v === 'pass' || v === 'known-defect') ? '✓' : '';
      return `${a === agent ? '●' : ' '} ${a}  ${scenes.length}장면 ${mark}`.trimEnd();
    });
    out['run:elan-sim/scenes'] = agent ? scenesOf(agent).map(s => ({
      장면: `${s.id === scene?.id ? '●' : ' '}${s.id}`,
      결함: s.knownDefect ? 'known' : '',
      마지막: VERDICT[lastVerdict(agent, s.id) ?? '']?.text ?? '—',
    })) : [];
    if (!run) return out;
    const r = run.receipt;
    const all = tickCount();
    const shown = r ? r.ticks.slice(0, revealed) : [];
    const lastTick = shown.at(-1)?.tick ?? 0;
    const done = !!r && revealed >= all;
    out['run:elan-sim/ticks'] = {
      rows: shown.map(t => ({
        틱: t.tick,
        KPI: `${t.kpi.value ?? '?'} ${t.kpi.ok === null ? '?' : t.kpi.ok ? 'ok' : '위반'}`,
        행동: t.actions.map(a => a.row).join(',') || (t.woke ? '—' : '(안 깸)'),
        거절: t.refused.length,
      })),
      highlightRow: shown.length - 1,
    };
    // before the last tick: only per-tick rows already reached (an alarm row needs the whole trace — shown at the end)
    const exp = r ? r.expect.filter(e => done || (e.expect.kind !== 'alarm' && e.expect.tick !== null && e.expect.tick <= lastTick)) : [];
    out['run:elan-sim/expect'] = { rows: exp.length ? exp.map(e => ({ 판정: e.pass ? '✓' : '✗', 기대: e.why })) : [{ 판정: '…', 기대: run.status === 'running' ? '실행 중' : '다음 틱' }] };
    const alarms = r ? r.alarms.filter(a => done || a.t <= lastTick) : [];
    const count = (k: string): { text: string; tone: string } => {
      const n = alarms.filter(a => a.alarm === k).length;
      return { text: `${({ pingpong: '핑퐁', silence: '침묵', runaway: '폭주', deadlock: '교착' } as Record<string, string>)[k]} ${n}`, tone: n ? 'error' : '' };
    };
    out['run:elan-sim/alarms'] = { pingpong: count('pingpong'), silence: count('silence'), runaway: count('runaway'), deadlock: count('deadlock'), log: alarms.length ? alarms.map(a => `@${a.t} ${a.alarm}: ${a.detail}`) : ['경보 없음'] };
    const mails = shown.flatMap(t => t.events.filter(e => e.kind === 'mail' && e.to));
    const to = new Map<string, number>();
    for (const m of mails) to.set(m.to!, (to.get(m.to!) ?? 0) + 1);
    const me = (r?.agent ?? run.agent).toUpperCase();
    out['run:elan-sim/mail'] = { nodes: [{ id: me, state: 'lit' }, ...[...to.keys()].map(id => ({ id, state: 'propagating' }))], edges: [...to].map(([id, n]) => ({ from: me, to: `${id} ×${n}` })) };
    if (run.status === 'done' && (done || !r)) {
      out['run:elan-sim/result'] = r
        ? { verdict: VERDICT[r.verdict] ?? { text: r.verdict, tone: '' }, summary: r.verdict === 'unsupported' && r.reason ? r.reason : `기대 ${r.totals.expectPass}/${r.expect.length} · 틱 ${r.totals.ticks} · 두뇌 ${r.totals.brainCalls}회${r.reason ? ` · ${r.reason}` : ''}`, receipt: `영수: ${relative(work, run.receiptPath ?? '')} (${work})` }
        : { verdict: VERDICT[run.unsupported ? 'unsupported' : 'error'], summary: run.error ?? '오류', receipt: '영수 없음' };
    }
    return out;
  };

  return {
    values,
    run: (verb, args) => {
      if (verb === 'sim.select') {
        if (run?.status === 'running') return;   // review r2: a select mid-run would let a second engine start and the late result overwrite
        const index = typeof args.index === 'number' ? args.index : 0;
        if (args.list === 'agents') { agentIdx = index; sceneIdx = 0; run = null; revealed = 0; }
        else if (args.list === 'scenes') { sceneIdx = index; run = null; revealed = 0; }
      } else if (verb === 'sim.run') start();
      else if (verb === 'sim.pause') { paused = !paused; if (!paused) revealed = tickCount(); }
      else if (verb === 'sim.step') { paused = true; revealed = Math.min(tickCount(), revealed + 1); }
      deps.changed?.();
    },
    target: (agent) => {
      const i = agents().indexOf(agent.toLowerCase());
      if (i < 0 || run?.status === 'running') return false;
      agentIdx = i; sceneIdx = 0; run = null; revealed = 0;
      deps.changed?.();
      return true;
    },
    engineCall,
    settled: () => pending,
    state: () => {
      const { agent, scene } = current();
      return { ...(agent ? { agent } : {}), ...(scene ? { scene: scene.id } : {}), revealed, paused, status: run?.status ?? 'idle' };
    },
  };
}
