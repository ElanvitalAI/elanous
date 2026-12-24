// GOAL-SEAT-REASONING-LEVEL-PER-SEAT-PROOF — the seat ledger's `reasoningLevel` cell reaches the provider wire through the
// REAL REPL turn → provider wire in an isolated process; unit-level boundary cases follow. Only the network is faked;
// the ledger rows are synthetic events. Literal expectations only · E1 boundaries · no shadow mode (no re-implementation of the
// mapping here: every verdict is read off the bytes the real provider sent).
import { constants, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seatTurnReasoningConfig } from '../../../seat/coordinator-reasoning.js';
import { getProviderForConfig } from '../../../llm.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SeatEntry } from '../../../seat-address/seat-address.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = (extra: Record<string, unknown> = {}): UserConfig =>
  ({ llm: { provider: 'openrouter', model: 'openrouter/qwen/qwen3.6-flash', apiKey: 'test-key', ...extra } }) as UserConfig;

async function effort(cfg: UserConfig): Promise<string> {
  let body = '';
  await withRealProviderFakeFetchDevice([{ url: '/api/v1/chat/completions', method: 'POST', response: (req) => {
    body = req.body ?? ''; return new Response('data: [DONE]\n\n', { status: 200 });
  } }], async () => {
    for await (const _ of getProviderForConfig(cfg).streamChat!([{ role: 'user', content: 'hello' }])) { /* consume */ }
  });
  const reasoning = (JSON.parse(body) as { reasoning?: { effort?: string } }).reasoning;
  return reasoning === undefined ? 'none' : (reasoning.effort ?? 'empty');
}

const ledger: readonly SeatEntry[] = [
  { id: 'OP', title: 'coo', role: 'coordinator' },                       // coordinator, no cell → legacy high
  { id: 'OPL', title: 'coo-low', role: 'coordinator', reasoningLevel: 'low' }, // cell beats legacy high
  { id: 'H-LOW', title: 'h1', reasoningLevel: 'low' },
  { id: 'H-HIGH', title: 'h2', reasoningLevel: 'high' },
  { id: 'H-OFF', title: 'h3', reasoningLevel: 'off' },                  // lower edge
  { id: 'H-MAX', title: 'h4', reasoningLevel: 'max' },                  // outside the enum → ignored
  { id: 'H-EMPTY', title: 'h5', reasoningLevel: '' },                   // empty cell → ignored
  { id: 'H-PLAIN', title: 'h6' },                                       // no cell → provider default
];

type Event = { readonly name: string; readonly seat: string | null; readonly cfg?: UserConfig; readonly want: string };
const events: readonly Event[] = [
  { name: 'cell low on a hand', seat: 'H-LOW', want: 'low' },
  { name: 'cell high on a hand', seat: 'H-HIGH', want: 'high' },
  { name: 'cell off → reasoning omitted (lower edge)', seat: 'H-OFF', want: 'none' },
  { name: 'cell max is outside the enum → provider default', seat: 'H-MAX', want: 'medium' },
  { name: 'empty cell → provider default', seat: 'H-EMPTY', want: 'medium' },
  { name: 'no cell → provider default', seat: 'H-PLAIN', want: 'medium' },
  { name: 'coordinator without cell keeps legacy high', seat: 'OP', want: 'high' },
  { name: 'coordinator cell low beats legacy high', seat: 'OPL', want: 'low' },
  { name: 'seat id match is case-insensitive', seat: 'h-low', want: 'low' },
  { name: 'unregistered seat → provider default', seat: 'GHOST', want: 'medium' },
  { name: 'not a seat (null) → provider default', seat: null, want: 'medium' },
  { name: 'explicit llm.reasoningLevel beats the cell', seat: 'H-LOW', cfg: base({ reasoningLevel: 'xhigh' }), want: 'high' /* xhigh clamps to high on non-DeepSeek wire */ },
  { name: 'explicit llm.reasoningLevel off beats the cell', seat: 'H-HIGH', cfg: base({ reasoningLevel: 'off' }), want: 'none' },
  { name: 'explicit codexReasoning beats the cell', seat: 'H-HIGH', cfg: base({ codexReasoning: { effort: 'low' } }), want: 'medium' },
];


// A fresh process starts with an isolated HOME. A copy of the source tree supplies a real
// ledger fixture, so the production registry reader and REPL both run unmocked.
async function replProbe(): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'seat-repl-proof-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const copy = join(root, 'repo');
  try {
    mkdirSync(copy);
    cpSync(join(repo, 'src'), join(copy, 'src'), { recursive: true, mode: constants.COPYFILE_FICLONE });
    cpSync(join(repo, 'scripts'), join(copy, 'scripts'), { recursive: true, mode: constants.COPYFILE_FICLONE });
    for (const name of readdirSync(repo)) {
      if (name !== 'src' && name !== 'scripts' && name !== '.git') symlinkSync(join(repo, name), join(copy, name));
    }
    const registry = join(copy, 'scripts', 'coord-tracks.json');
    const data = JSON.parse(readFileSync(registry, 'utf8')) as { tracks: Array<{ id: string; title?: string; reasoningLevel?: string }> };
    data.tracks.push({ id: 'PROBE-LOW', title: 'probe', reasoningLevel: 'low' });
    data.tracks.push({ id: 'PROBE-HIGH', title: 'probe', reasoningLevel: 'high' });
    writeFileSync(registry, JSON.stringify(data));
    const observed: string[] = [];
    for (const seat of ['PROBE-LOW', 'PROBE-HIGH']) {
      const home = join(root, seat, 'home');
      const cwd = join(root, seat, 'seats', seat);
      mkdirSync(home, { recursive: true }); mkdirSync(cwd, { recursive: true });
      const result = join(root, `${seat}.json`);
      const env = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: home,
        ELANOUS_STATE_DIR: join(root, seat, 'state'), ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_CONFIG_DIR: join(root, seat, 'config'),
        ELANOUS_LLM_MODE: 'real', PROBE_RESULT: result };
      const child = Bun.spawn([process.execPath, join(copy, 'src/ux-sim/sim-world/supervisors/goal-seat-reasoning-level-per-seat-proof.ts'), '--repl-probe'],
        { cwd, env, stdout: 'pipe', stderr: 'pipe' });
      const [exit, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
      if (exit !== 0) throw new Error(`REPL probe ${seat} exited ${exit}: ${stderr.slice(-2000)}`);
      observed.push(readFileSync(result, 'utf8'));
    }
    return observed;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function runReplProbe(): Promise<void> {
  const { getUserConfig } = await import('../../../user-config.js');
  const { initSessionWorkingDir } = await import('../../../session/working-dir.js');
  const { runRepl } = await import('../../../repl/index.js');
  const cfg = getUserConfig();
  cfg.llm = { ...cfg.llm, provider: 'openrouter', model: 'openrouter/qwen/qwen3.6-flash', apiKey: 'test-key' };
  const scenario = join(process.env.HOME!, 'turns.json');
  writeFileSync(scenario, JSON.stringify({ turns: [{ prompt: 'Hello', memory: 'off', asserts: { reply_contains: ['ok'] } }] }));
  initSessionWorkingDir(process.cwd());
  const requests: string[] = [];
  await withRealProviderFakeFetchDevice([{ url: '/api/v1/chat/completions', method: 'POST', response(req) {
    requests.push(req.body ?? '');
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { status: 200 });
  } }], async () => {
    const exit = await runRepl({ cfg, initialSessionId: undefined, forceNew: true, enableTools: false, nextTui: true,
      scenarioPath: scenario, scriptedFromStdin: false, jsonOutput: true, exitAfterScenario: true });
    if (exit !== 0 || requests.length !== 1) throw new Error(`REPL exit=${exit}, requests=${requests.length}`);
  });
  const body = JSON.parse(requests[0]!) as { reasoning?: { effort?: string } };
  writeFileSync(process.env.PROBE_RESULT!, body.reasoning?.effort ?? 'none');
}

if (import.meta.main && process.argv.includes('--repl-probe')) await runReplProbe();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SEAT-REASONING-LEVEL-PER-SEAT-PROOF',
    title: 'per-seat llm.reasoningLevel ledger field reaches the wire via real entry',
    async run(ctx) {
      const misses: string[] = [];
      const wire = await replProbe();
      ctx.recorder.event('real-repl-seat-wire', { wire });
      if (wire.join(',') !== 'low,high') misses.push(`real REPL wire: ${wire.join(',')} expected low,high`);
      for (const e of events) {
        const cfg = e.cfg ?? base();
        const got = await effort(seatTurnReasoningConfig(cfg, e.seat, ledger));
        ctx.recorder.event('seat-reasoning', { name: e.name, seat: e.seat, got, want: e.want });
        if (got !== e.want) misses.push(`${e.name}: seat=${e.seat} got=${got} want=${e.want}`);
        if (e.cfg === undefined && cfg.llm.reasoningLevel !== undefined) misses.push(`${e.name}: input config mutated`);
      }
      if (misses.length > 0) return simWorldFailure(misses.join(' | '), `${misses.length} of ${events.length} events off`);
      return { ok: true };
    },
  },
];
