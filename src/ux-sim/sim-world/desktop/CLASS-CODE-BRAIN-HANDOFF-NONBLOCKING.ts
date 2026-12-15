// CLASS-CODE-BRAIN-HANDOFF-NONBLOCKING — a class practice code on a desktop whose «Elanous own AI» handoff fails (no eln, or one too
// old to take a code: 12-15 on a Windows test host) still reaches the practice: Codex provider written, practice skill and screen set
// up, 3D waits, and the screen names the remaining Elanous AI step. Real parts: the desktop's own accept IPC (registerCodeIpc ⊕
// desktopPracticeFor), the real Codex kits on a Windows-shaped CODEX_HOME, the real practice setup · fakes: the relay and the eln
// handoff (the step under test). E1: a credit-only code, a successful handoff, and a desktop without the practice flow keep today's
// behaviour; the seat and Codex settings are never rolled back for a failed handoff. 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopPracticeFor, registerCodeIpc } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { text } from '../../../../apps/desktop/src/credit-redeem/code-benefits-text.js';
import { PRACTICE_SKILL } from '../../../../apps/desktop/src/credit-redeem/codex-practice.js';
import { readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import type { SimWorldScenario } from '../types.js';

const CODE = 'ELN-AAAA-BBBB';
const TOKEN = 'egs_' + 'T'.repeat(40);
const UNTIL = '2027-01-04T14:59:59.000Z';
const LLM = { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay', profile: 'elanous-class',
  envKey: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wireApi: 'responses', key: TOKEN };

type Brain = (doc: { seat: unknown; llm: unknown }) => Promise<{ ok: boolean; detail: string }>;

function desk(root: string, o: { brain?: Brain; practice: boolean; credits?: boolean; notPractice?: boolean }) {
  const codexHome = join(root, 'Users', 'student', '.codex');
  mkdirSync(codexHome, { recursive: true });
  const original = 'model = "their-model"\n';
  writeFileSync(join(codexHome, 'config.toml'), original);
  const codex = { home: join(root, 'Users', 'student'), platform: 'win32' as const, env: { CODEX_HOME: codexHome }, protect: () => {} };
  const userDataDir = join(root, 'userData');
  const calls = { release: 0, brain: 0 };
  const fetch = async (url: string | URL | Request): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/v1/grant/release')) { calls.release++; return Response.json({ released: true }); }
    if (!u.endsWith('/v1/grant/redeem')) return new Response('nf', { status: 404 });
    return o.credits
      ? Response.json({ seat: 's1', grant: 'g1', token: 'tok', badge: { from: 'Class credit', jobs: ['text-to-3d'], left: '$1.00', until: UNTIL }, benefit: { kind: 'credits', name: 'Class credit', until: UNTIL } })
      : Response.json({ seat: 'seat_llm', grant: 'g_llm', token: TOKEN, badge: { from: 'Class credit', jobs: ['llm-key'], left: '$2.00', until: UNTIL },
        benefit: { kind: 'provider-credential', name: 'Class credit', until: UNTIL },
        // notPractice: a provider code without the class model setup's provider label → not a class practice seat (isPracticeSeat)
        llm: { ...LLM, ...(o.notPractice ? { provider: '' } : {}), limit: '$2.00', expiresAt: UNTIL, via: 'relay' } });
  };
  const brain: Brain | undefined = o.brain ? async (doc) => { calls.brain++; return o.brain!(doc); } : undefined;
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  registerCodeIpc({ ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } }, owns: (id) => id === 7, fallback: 'https://relay.test', fetch,
    optionsFor: (relay) => ({ userDataDir, install: 'install-0000', relay, locale: 'en' as const, ctx: { codex, ...(brain ? { brain } : {}) }, fetch }),
    ...(o.practice ? { practice: desktopPracticeFor({ located: { missing: join(root, 'resources', 'studio-mcp', 'entry.cjs') }, codex }) } : {}) });
  const accept = () => handlers.get('elanous:grant:accept')!({ sender: { id: 7 } }, CODE, null) as Promise<Record<string, any>>;
  const config = () => readFileSync(join(codexHome, 'config.toml'), 'utf8');
  const seats = () => readSeats(seatsFile(userDataDir));
  const skill = () => existsSync(join(codexHome, 'skills', PRACTICE_SKILL, 'SKILL.md'));
  return { accept, config, seats, skill, calls, original };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-CODE-BRAIN-HANDOFF-NONBLOCKING',
  title: 'A class practice code reaches the practice when the Elanous own-AI handoff fails (a step left, not a failed code)',
  async run(ctx) {
    const work = mkdtempSync(join(tmpdir(), 'brain-nonblocking-'));
    const fail = (why: string, got: unknown) => ({ ok: false as const, diff: `${why}: ${JSON.stringify(got).replaceAll(TOKEN, '[token]').slice(0, 600)}` });
    try {
      // C1/U1 — the eln there cannot take a code (the 12-15 Windows host), and the same with a handoff that throws
      for (const [name, brain] of [
        ['old-eln', async () => ({ ok: false, detail: 'this Elanous CLI cannot take a code yet — update it' })],
        ['throws', async () => { throw new Error('the Elanous CLI could not be started'); }],
      ] as Array<[string, Brain]>) {
        const d = desk(join(work, name), { brain, practice: true });
        const r = await d.accept();
        ctx.recorder.event('class-code.brain-later', { case: name, ok: r.ok, pending: r.practice?.pending ?? null });
        if (!(r.ok === true && r.practice?.code === CODE && JSON.stringify(r.practice.pending) === JSON.stringify(['3d-tool', 'elanous-ai']))) return fail(`${name}: the practice did not go on with Elanous AI left`, r);
        if (!d.config().includes(`[model_providers.${LLM.providerId}]`) || !d.skill()) return fail(`${name}: Codex provider or practice skill missing`, d.config());
        if (d.calls.release !== 0 || d.seats().length !== 1 || d.calls.brain !== 1) return fail(`${name}: seat given back or handoff not tried once`, d.calls);
      }
      // E1 — a successful handoff: no Elanous AI line (only the 3D step waits)
      const ok = desk(join(work, 'ok'), { brain: async () => ({ ok: true, detail: 'connected' }), practice: true });
      const rOk = await ok.accept();
      ctx.recorder.event('class-code.brain-ok', { pending: rOk.practice?.pending ?? null });
      if (!(rOk.ok === true && JSON.stringify(rOk.practice?.pending) === JSON.stringify(['3d-tool']))) return fail('successful handoff', rOk);
      // E1 — no practice flow on this desktop: today's behaviour (the code reports the handoff), seat and Codex provider kept
      const plain = desk(join(work, 'plain'), { brain: async () => ({ ok: false, detail: 'this Elanous CLI cannot take a code yet — update it' }), practice: false });
      const rPlain = await plain.accept();
      ctx.recorder.event('class-code.brain-blocking-without-practice', { ok: rPlain.ok });
      if (!(rPlain.ok === false && String(rPlain.message).startsWith(text('en', 'brainNotSet')) && !('practice' in rPlain))) return fail('without the practice flow', rPlain);
      if (plain.calls.release !== 0 || plain.seats().length !== 1 || !plain.config().includes(`[model_providers.${LLM.providerId}]`)) return fail('without the practice flow: rolled back', plain.calls);
      // r1 core — practice flow wired, but a provider code that is not a class practice seat: today's failure text, no practice
      const other = desk(join(work, 'other'), { brain: async () => ({ ok: false, detail: 'this Elanous CLI cannot take a code yet — update it' }), practice: true, notPractice: true });
      const rOther = await other.accept();
      ctx.recorder.event('class-code.brain-blocking-non-practice', { ok: rOther.ok });
      if (!(rOther.ok === false && String(rOther.message).startsWith(text('en', 'brainNotSet')) && !('practice' in rOther) && !other.skill())) return fail('practice wired + non-practice provider code', rOther);
      // E1 — a credit-only code: no handoff, no practice, Codex untouched
      const credits = desk(join(work, 'credits'), { brain: async () => ({ ok: false, detail: 'never asked' }), practice: true, credits: true });
      const rCredits = await credits.accept();
      ctx.recorder.event('class-code.credits-only', { ok: rCredits.ok, brainCalls: credits.calls.brain });
      if (!(rCredits.ok === true && !('practice' in rCredits) && credits.calls.brain === 0 && credits.config() === credits.original)) return fail('credit-only code', rCredits);
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
