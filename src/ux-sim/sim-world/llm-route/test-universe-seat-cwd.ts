import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import type { LLMMessage, LLMProvider } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

const seat = 'TEST-SEAT';
const expectedReply = 'Synthetic isolated reply';

interface TurnObservation {
  seat: string | null;
  allocationSeat: boolean;
  memoryScope: string;
  textReply: string | null;
  toolReply: string | null;
  pinnedCalls: number;
}

// Fresh process per launch so argv, config state and fake-provider selection use their normal bootstrap.
async function observeLaunch(): Promise<TurnObservation> {
  const control = process.argv.pop() === 'control';
  applyCliUniverseFlags();
  const { detectSeatTui } = await import('../../../seat/seat-boot-preamble.js');
  const { resolveCallerIdentity } = await import('../../../allocation/identity.js');
  const { resolveMemoryStore } = await import('../../../seat-memory/memory-store.js');
  const cwd = process.cwd();
  const observation: TurnObservation = {
    seat: detectSeatTui(cwd)?.seat ?? null,
    allocationSeat: resolveCallerIdentity().chain.some(link => link.kind === 'seat'),
    memoryScope: resolveMemoryStore(cwd).kind,
    textReply: null,
    toolReply: null,
    pinnedCalls: 0,
  };
  if (control) return observation;

  const { streamLLM, streamLLMWithTools } = await import('../../../llm.js');
  const pinnedProvider: LLMProvider = {
    name: 'synthetic-pinned-provider',
    defaultModel: 'synthetic-pinned-provider',
    available: () => true,
    async *chat() {
      observation.pinnedCalls++;
      yield 'Pinned provider was called';
    },
  };
  const messages: LLMMessage[] = [{ role: 'user', content: 'Read the synthetic fixture.' }];
  observation.textReply = await streamLLM(messages, () => {}, { provider: pinnedProvider });
  observation.toolReply = await streamLLMWithTools(messages, {
    onText() {},
    async dispatchTool() { throw new Error('No tool call is scripted'); },
  }, { initialProvider: pinnedProvider });
  return observation;
}

if (import.meta.main) console.log(JSON.stringify(await observeLaunch()));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-UNIVERSE-SEAT-CWD-LEAK',
  title: 'Isolated launches in a seat directory stay seatless and stream fake replies',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'seats', seat);
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(cwd, { recursive: true });
    mkdirSync(home, { recursive: true });
    const launches = [
      { id: 'test-flag', flags: [`--test=${join(ctx.universeRoot, 'test')}`] },
      { id: 'config-dir', flags: ['--config-dir', join(ctx.universeRoot, 'config')] },
      { id: 'fake-env', flags: [], env: { ELANOUS_TEST_FAKE_LLM: '1' } },
      {
        id: 'inherited-root',
        flags: [],
        env: {
          ELANOUS_STATE_DIR: join(ctx.universeRoot, 'inherited'),
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
        },
      },
      {
        id: 'combined',
        flags: [`--test=${join(ctx.universeRoot, 'test')}`, '--config-dir', join(ctx.universeRoot, 'config'), '--real-llm'],
        env: { ELANOUS_TEST_FAKE_LLM: '1' },
      },
      { id: 'control', flags: [] },
    ];
    for (const launch of launches) {
      const control = launch.id === 'control';
      ctx.recorder.step(launch.id);
      const child = Bun.spawnSync([process.execPath, import.meta.path, ...launch.flags, launch.id], {
        cwd,
        env: {
          HOME: home,
          XDG_CONFIG_HOME: join(home, 'xdg'),
          ELANOUS_LLM_MODE: 'real',
          ELANOUS_TEST_FAKE_LLM_RESPONSE: expectedReply,
          ...launch.env,
        },
        timeout: 20_000,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (child.exitCode !== 0) {
        return { ok: false, diff: `${launch.id} probe exited ${child.exitCode}: ${child.stderr.toString().trim()}`, reason: 'probe-failed' };
      }
      const observed = JSON.parse(child.stdout.toString().trim().split('\n').at(-1)!) as TurnObservation;
      ctx.recorder.event('test-universe.turn-observed', { launch: launch.id, ...observed });
      const expected: TurnObservation = {
        seat: control ? seat : null,
        allocationSeat: control,
        memoryScope: control ? 'seat' : 'user',
        textReply: control ? null : expectedReply,
        toolReply: control ? null : expectedReply,
        pinnedCalls: 0,
      };
      if (Object.entries(expected).some(([key, value]) => observed[key as keyof TurnObservation] !== value)) {
        return { ok: false, diff: `${launch.id}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`, reason: 'isolation-leak' };
      }
    }
    return { ok: true };
  },
}];
