// The Elanous of the scene EVERY-QUESTION-RINGS-THE-PHONE, started as its own process by the shipped entry, with no channel handed to it. Played: Apple's and Pushcut's answer, and
// two programs of this computer that ask through the common door.
import { phoneOfAnswer } from '../../../../auth/phone-keys.js';
import { requestConfirmation, type ConfirmOpts } from '../../../../hitl/confirm.js';
import { requestQuestion, type RequestQuestionOpts } from '../../../../hitl/question.js';
import { runNexus } from '../../../../nexus/index.js';
import { _setAppleHereForTest } from '../../../../notices/apple-here.js';
import { registerToolRuntime } from '../../../../tool-runtime/registry.js';
import type { ToolRuntime } from '../../../../tool-runtime/types.js';

const say = (what: string, value: unknown): void => { process.stdout.write(`\n@@${what} ${JSON.stringify(value)}\n`); };
// Only the simulated outside clock is played, by the parent scene.
if (process.env.SCENE_CLOCK === '1') {
  let offset = 0;
  const now = Date.now.bind(Date), set = globalThis.setTimeout, clear = globalThis.clearTimeout;
  const pending = new Map<ReturnType<typeof setTimeout>, { at: number; fire: () => void }>();
  Date.now = () => now() + offset;
  globalThis.setTimeout = ((fn: (...args: any[]) => void, delay?: number, ...args: any[]) => {
    if (delay !== 120_000 && delay !== 3_600_000) return set(fn, delay, ...args);
    let handle: ReturnType<typeof setTimeout>;
    const fire = () => { pending.delete(handle); fn(...args); };
    handle = set(fire, delay); pending.set(handle, { at: Date.now() + delay, fire }); return handle;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout>) => { pending.delete(handle); clear(handle); }) as typeof clearTimeout;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    const value = Number(chunk.trim()); if (!Number.isFinite(value)) return;
    offset = value;
    for (const [handle, timer] of pending) if (timer.at <= Date.now()) { clear(handle); timer.fire(); }
  });
}
_setAppleHereForTest(async (to, block) => { say('apple', { token: to.token, block }); return 'taken'; });
const program = (id: string, run: (args: unknown) => Promise<unknown>): void => registerToolRuntime({ id, surfaces: ['mcp'], spec: { name: id, description: id, parameters: { type: 'object', properties: {} } }, run } as unknown as ToolRuntime);
const network = globalThis.fetch;
globalThis.fetch = Object.assign(async (to: Parameters<typeof fetch>[0], how?: Parameters<typeof fetch>[1]) => {
  if (!String(to instanceof Request ? to.url : to).startsWith('https://api.pushcut.io/')) return network(to, how);
  say('pushcut', JSON.parse(String(how?.body))); return Response.json({});
}, network);
// `only`: this program takes the yes of one phone and of nobody else.
program('scene-confirm', (args) => { const { only, ...opts } = args as ConfirmOpts & { only?: string }; return requestConfirmation({ ...opts, ...(only ? { authVerify: (key: string) => phoneOfAnswer(key)?.name === only } : {}) }); });
program('scene-question', (args) => requestQuestion(args as RequestQuestionOpts));
const nexus = await runNexus({ detachForTesting: true, skipHttpServer: false, skipRuntimeApi: false, httpStartPort: Number(process.env.SCENE_PORT), skipSupervisor: true, skipIntentPrediction: true, skipEnvMigration: true,
  skipRestoreFromPending: true, mcpEnabled: false, registerDaemonTab: false, registerSettingsTab: false, warmCapturedEnvForTesting: () => {} });
if (!nexus?.httpServer) throw new Error('the server did not start');
say('ready', { port: nexus.httpServer.port });
