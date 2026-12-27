// AI-CONNECT-DETECT · AI-CONNECT-KEY (대표 12-10 19:4x «장면으로 증명» · 20:2x «공급자 목록 한 화면 · 몇 개를 넣을지 모른다») — `eln ai`
// through the real CLI entry on synthetic machines (no real host, no network). One list screen; the scenes are its states:
//   AI-CONNECT-ONE      one subscription found → that row ✓ · every other row only offers its buttons (no ✗) · 0 questions · ready
//   AI-CONNECT-KEY-ONLY nothing found → [Enter key] / a paste: 1 question · provider from the prefix · checked · vault · Codex CLI
//                       signed in with it · a second key of the same provider kept beside the first · the GLM row stores its key
//                       where the GLM path reads it
//   AI-CONNECT-SEVERAL  several sign-ins and keys → every source ✓ on the same screen · 0 questions · GOOGLE_API_KEY said, not counted
//   AI-CONNECT-NONE     nothing → [Continue] still works → the no-AI choices: Gemini free tier first with its data-use notice ·
//                       the local model only on a PC with the memory · the features that need no AI listed
//   AI-CONNECT-LOGIN    a row's [Sign in] runs the vendor's own sign-in, then the list is read again and the row is ✓
//   AI-CONNECT-CODE     the last row, a special code: redeemed → the rows it gets show «via code» (relay: Codex + Claude for the
//                       person's AI tools — a source, never ✓: the brain has no relay route yet · key: Codex ✓), the others stay
//                       choosable · an expired code gives nothing
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerAiConnectCommand } from '../../../cli/ai-connect-cli.js';
import type { AiConnectDeps, AiConnectProvider, CodeSeat, ConnectReport, KeyConnectDeps, LoginState } from '../../../onboarding/ai-connect.js';
import type { SimWorldScenario } from '../types.js';

const HOME = 'C:\\Users\\student';
function machine(o: { login?: Record<string, LoginState>; env?: Record<string, string>; vault?: string[]; files?: string[]; memGb?: number } = {}): AiConnectDeps {
  const vault = [...(o.vault ?? [])];
  return {
    platform: 'win32', env: o.env ?? {}, home: HOME, exists: (p) => (o.files ?? []).includes(p),
    loginState: async (p: AiConnectProvider) => o.login?.[p.id] ?? 'not-installed', chatgptLoginState: async () => 'out',
    vaultIds: async () => vault, totalMemoryGb: () => o.memGb ?? 8,
  };
}

async function connect(args: string[], detect: () => AiConnectDeps, key?: () => KeyConnectDeps): Promise<{ lines: string[]; code: number }> {
  const lines: string[] = [];
  let code = 0;
  const program = new Command().exitOverride();
  registerAiConnectCommand(program, { detect, ...(key ? { key } : {}), out: (l) => lines.push(l), setExitCode: (c) => { code = c; } });
  await program.parseAsync(['node', 'eln', 'ai', ...args]);
  return { lines, code };
}
const json = async (d: AiConnectDeps) => JSON.parse((await connect(['--json'], () => d)).lines.join('\n')) as ConnectReport;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AI-CONNECT-ONE',
    title: 'One subscription found → ready now · no questions · nothing else asked',
    async run(ctx) {
      const pc = machine({ login: { codex: 'signed-in', claude: 'out', agy: 'not-installed' } });
      const r = await json(pc);
      assert.deepEqual(r.connected, ['codex-cli'], 'signed in only through the Codex CLI');
      assert.equal(r.plan.found, 1); assert.equal(r.plan.ready, true); assert.equal(r.plan.questions, 0); assert.equal(r.plan.continueTo, 'ready');
      assert.deepEqual(r.providers.map((p) => p.id), ['chatgpt-elanous', 'codex-cli', 'codex', 'claude', 'agy', 'grok', 'glm', 'openrouter'], 'the two ChatGPT sign-ins, then one row per policy entry, in order');
      assert.deepEqual(r.providers.find((p) => p.id === 'chatgpt-elanous')!.actions, ['sign-in'], 'a sign-in row offers [Sign in]');
      for (const p of r.providers.filter((x) => !x.connected && x.id !== 'chatgpt-elanous')) assert.ok(p.actions.includes('key'), `${p.id} offers [Enter key]`);
      assert.deepEqual(r.providers.find((p) => p.id === 'glm')!.actions, ['key'], 'key-only rows offer no sign-in');
      const human = (await connect([], () => pc)).lines;
      assert.ok(!human.some((l) => /✗|not connected|missing/i.test(l)), 'rows nobody pressed are choices, not problems');
      assert.ok(human.some((l) => /any time/i.test(l)), 'one «add more any time» line');
      ctx.recorder.event('ai-connect.one', { connected: r.connected, questions: r.plan.questions });
      return { ok: true };
    },
  },
  {
    id: 'AI-CONNECT-KEY-ONLY',
    title: 'Key only → one paste: provider from the prefix · checked · vault · its CLI · billing line · ready',
    async run(ctx) {
      const vault: string[] = [];
      const pc = () => ({ ...machine({}), vaultIds: async () => vault });
      let asked = 0; const wired: string[] = []; const stored: string[] = [];
      const keyDeps = (): KeyConnectDeps => ({
        promptSecret: async () => { asked++; return 'sk-proj-SIMULATED0000000000'; },
        validate: async (p, k) => p.id === 'codex' && k.startsWith('sk-proj-'),
        storeKey: async (id, _k, p) => { stored.push(p.keyStore ? `${id}+${p.keyStore}` : id); vault.push(id); },
        vaultIds: async () => vault,
        wireTool: async (p) => { wired.push(p.id); return '✓ Codex CLI signed in with this key'; },
        print: () => {},
      });
      const before = await json(pc());
      assert.equal(before.plan.found, 0);
      const run = await connect(['key'], pc, keyDeps);
      assert.equal(run.code, 0);
      assert.equal(asked, 1, 'one question: the paste — no provider picker, no sign-in step');
      assert.deepEqual(stored, ['OPENAI_API_KEY']);
      assert.deepEqual(wired, ['codex'], 'the key also signs in the provider CLI');
      const after = await json(pc());
      assert.equal(after.plan.found, 1); assert.equal(after.plan.ready, true);
      assert.ok(after.providers.find((p) => p.id === 'codex')?.sources.some((s) => s.kind === 'key' && /vault/.test(s.where)));
      // a second key of the same provider is kept beside the first, never over it
      await connect(['key', '--second', 'beside'], pc, keyDeps);
      assert.deepEqual(stored, ['OPENAI_API_KEY', 'OPENAI_API_KEY_2']);
      // the GLM row: a key with no prefix, entered from its row → no check call, kept where the GLM path reads it
      const glmDeps = (): KeyConnectDeps => ({ ...keyDeps(), promptSecret: async () => { asked++; return 'f00dfeed.SIMULATED'; }, validate: async () => { throw new Error('GLM is not probed'); } });
      assert.equal((await connect(['key', '--provider', 'glm'], pc, glmDeps)).code, 0);
      assert.equal(stored.at(-1), 'ZAI_API_KEY+zai-cache');
      ctx.recorder.event('ai-connect.key-only', { asked, stored });
      return { ok: true };
    },
  },
  {
    id: 'AI-CONNECT-SEVERAL',
    title: 'Several subscriptions and keys → every source ✓ on one screen · no questions · second account allowed',
    async run(ctx) {
      const pc = machine({
        login: { codex: 'signed-in', claude: 'signed-in', agy: 'out' },
        env: { OPENROUTER_API_KEY: 'x', GOOGLE_API_KEY: 'x' }, vault: ['OPENAI_API_KEY_WORK'],
      });
      const r = await json(pc);
      assert.deepEqual(r.connected.sort(), ['claude', 'codex', 'codex-cli', 'openrouter']);
      assert.equal(r.plan.found, 4); assert.equal(r.plan.ready, true); assert.equal(r.plan.questions, 0);
      const sources = (id: string) => r.providers.find((p) => p.id === id)!.sources.map((x) => x.kind);
      assert.deepEqual([sources('codex-cli'), sources('codex')], [['subscription'], ['key']], 'the sign-in and the (work) key — both shown, each on its own row');
      const agy = r.providers.find((p) => p.id === 'agy')!;
      assert.equal(agy.connected, false, 'GOOGLE_API_KEY is not what Antigravity reads');
      assert.ok(agy.notes?.some((n) => /GEMINI_API_KEY/.test(n)), 'said, not counted');
      ctx.recorder.event('ai-connect.several', { connected: r.connected });
      return { ok: true };
    },
  },
  {
    id: 'AI-CONNECT-NONE',
    title: 'No AI → a way in, never a dead end · Gemini free tier first with its notice · local only with the memory',
    async run(ctx) {
      const small = await json(machine({ memGb: 8 }));
      assert.equal(small.plan.found, 0); assert.equal(small.plan.ready, false); assert.equal(small.plan.questions, 0);
      assert.equal(small.plan.continueTo, 'no-ai', '[Continue] works with nothing found');
      const ids = small.plan.options!.map((o) => o.id);
      assert.equal(ids[0], 'free-gemini', 'the Gemini free tier is the first, recommended choice (👑 12-10 20:1x)');
      assert.ok(/improve Google products/.test(small.plan.options![0]!.facts ?? ''), 'with its data-use notice');
      assert.ok(ids.includes('key') && ids.includes('sign-in') && ids.includes('code'));
      assert.ok(!ids.includes('local'), '8 GB PC: no local model offered');
      assert.ok(small.plan.lines.some((l) => /without AI: terminal · browser · vault · doctor/.test(l)), 'what works without AI stays open');
      const big = await json(machine({ memGb: 32 }));
      assert.ok(big.plan.options!.some((o) => o.id === 'local'), '32 GB PC: a local model is offered');
      ctx.recorder.event('ai-connect.none', { options: ids });
      return { ok: true };
    },
  },
  {
    id: 'AI-CONNECT-LOGIN',
    title: 'A row\'s [Sign in] runs the vendor sign-in, then the row is ✓ — nothing else asked',
    async run(ctx) {
      const login: Record<string, LoginState> = { codex: 'signed-in', claude: 'out' };
      const pc = () => machine({ login });
      const ran: string[] = [];
      const lines: string[] = []; let code = 0;
      const program = new Command().exitOverride();
      registerAiConnectCommand(program, { detect: pc, signIn: async (name) => { ran.push(name); login.claude = 'signed-in'; }, out: (l) => lines.push(l), setExitCode: (c) => { code = c; } });
      await program.parseAsync(['node', 'eln', 'ai', 'login', 'claude', '--json']);
      assert.deepEqual(ran, ['claude'], 'the existing official sign-in (eln login claude)');
      assert.equal(code, 0);
      const r = JSON.parse(lines.join('\n')) as ConnectReport;
      assert.ok(r.providers.find((p) => p.id === 'claude')!.connected, 'the row is ✓ right after');
      assert.equal(r.plan.found, 2);
      ctx.recorder.event('ai-connect.login', { ran, found: r.plan.found });
      return { ok: true };
    },
  },
  {
    id: 'AI-CONNECT-CODE',
    title: 'The special-code row: redeemed → the rows the code gives show «via code» (relay: shown, never ✓ · key: Codex ✓) · the others stay choosable',
    async run(ctx) {
      const seats: CodeSeat[] = [];
      const pc = () => ({ ...machine({ login: { codex: 'out', claude: 'out' } }), codeSeats: () => seats, now: () => new Date('2027-01-04T10:00:00+09:00') });
      const before = await json(pc());
      assert.equal(before.code.connected, false); assert.deepEqual(before.code.actions, ['code']);
      assert.equal(before.plan.found, 0);
      const redeemed: string[] = [];
      const lines: string[] = []; let code = 0;
      const program = new Command().exitOverride();
      registerAiConnectCommand(program, { detect: pc, redeem: async (c) => { redeemed.push(c); seats.push({ from: 'Session host', until: '2027-01-04T18:00:00+09:00', via: 'relay' }); return { ok: true }; },
        out: (l) => lines.push(l), setExitCode: (c) => { code = c; } });
      await program.parseAsync(['node', 'eln', 'ai', 'code', 'K7Q-2MX', '--json']);
      assert.equal(code, 0); assert.deepEqual(redeemed, ['K7Q-2MX'], 'one code, one redeem (the compute-grant path)');
      const r = JSON.parse(lines.join('\n')) as ConnectReport;
      // DESKTOP-CODE-BRAIN-PROVIDER (#45172): ✓ is what the Elanous brain can use — a relay seat is a source on the tools' rows,
      // never a ✓ (no false ✓: the brain has no relay route yet)
      assert.deepEqual(r.connected, [], 'a relay code gives no ✓');
      for (const id of ['codex', 'claude']) {
        const row = r.providers.find((p) => p.id === id)!;
        assert.ok(row.sources.some((x) => x.kind === 'code' && /via code .*for your AI tools only/.test(x.where)), `${id} shows «via code» for the tools`);
        assert.equal(row.connected, false, `${id} is shown, not counted — stays choosable`);
      }
      assert.equal(r.code.connected, false, 'a relay-only code row stays a choice');
      assert.equal(r.plan.found, 0); assert.equal(r.plan.ready, false);
      assert.ok(!r.providers.find((p) => p.id === 'agy')!.connected, 'the rows the code does not give stay choosable');
      // a key-delivery code gives Codex only (✓ — the brain can use it) · an expired code gives nothing
      seats.splice(0, seats.length, { from: 'Event', until: '2027-01-04T18:00:00+09:00', via: 'key' });
      const keyed = await json(pc());
      assert.deepEqual(keyed.connected, ['codex']);
      assert.ok(keyed.providers.find((p) => p.id === 'codex')!.sources.some((x) => x.kind === 'code'));
      assert.equal(keyed.code.connected, true); assert.equal(keyed.plan.found, 1); assert.equal(keyed.plan.ready, true);
      seats.splice(0, seats.length, { from: 'Old class', until: '2027-01-03T18:00:00+09:00', via: 'relay' });
      const expired = await json(pc());
      assert.equal(expired.code.connected, false); assert.equal(expired.plan.found, 0);
      assert.ok(expired.providers.every((p) => !p.sources.some((x) => x.kind === 'code')), 'an expired code gives nothing');
      ctx.recorder.event('ai-connect.code', { connected: r.connected });
      return { ok: true };
    },
  },
];
