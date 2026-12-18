// CLASS-EXPIRY-AUTO-RESTORE-CODEX — a class practice code expires (the class day is over) or is withdrawn, and the student never
// pressed [Disconnect]: before this, only the key left <CODEX_HOME>/.env and Codex kept pointing at the class provider with the
// practice skill (and the 3D tool) in place. Now the desktop's app-start sweep (main.ts → restoreEndedPractice) gives the same undo
// as [Disconnect]. Real parts: the desktop's own accept IPC (registerCodeIpc ⊕ desktopPracticeFor) on a Windows-shaped CODEX_HOME,
// the real Codex kits, the real practice setup and the real sweep · fakes: the relay (redeem · me · release) and the clock.
// C1 expired (no network needed) · C2 withdrawn mid-day (relay says grant-revoked) → config.toml back to the student's own bytes,
// skill gone, seat given back. E1 still running · E2 relay unreachable mid-day → untouched. E3 the student set up their own key
// after the class → that Codex setup stays (owner-scoped undo); the class skill still goes. 🔗 내부 문서 `COMPUTE-GRANT` §9k
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopPracticeFor, registerCodeIpc, restoreEndedPractice } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import { PRACTICE_SKILL } from '../../../../apps/desktop/src/credit-redeem/codex-practice.js';
import { readSeats, seatsFile } from '../../../kit/compute-grant/client.js';
import { applyClassLlm } from '../../../kit/compute-grant/codex-setup.js';
import type { SimWorldScenario } from '../types.js';

const CODE = 'ELN-AAAA-CCCC';
const TOKEN = 'egs_' + 'T'.repeat(40);
const UNTIL = '2027-01-04T14:59:59.000Z';
const DURING = () => new Date(Date.parse(UNTIL) - 3_600_000);  // class day, one hour left
const AFTER = () => new Date(Date.parse(UNTIL) + 60_000);      // the morning after
const LLM = { provider: 'openrouter-relay', apiBase: 'https://relay.test/llm/openai/v1', providerId: 'elanous-class-relay', profile: 'elanous-class',
  envKey: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wireApi: 'responses', key: TOKEN };

type Me = 'active' | 'revoked' | 'down';

function desk(root: string, me: { v: Me }) {
  const codexHome = join(root, 'Users', 'student', '.codex');
  mkdirSync(codexHome, { recursive: true });
  const original = 'model = "their-model"\nmodel_provider = "their-provider"\n';
  writeFileSync(join(codexHome, 'config.toml'), original);
  const codex = { home: join(root, 'Users', 'student'), platform: 'win32' as const, env: { CODEX_HOME: codexHome }, protect: () => {} };
  const userDataDir = join(root, 'userData');
  const calls = { release: 0, me: 0 };
  const fetch = async (url: string | URL | Request): Promise<Response> => {
    const u = String(url);
    if (u.endsWith('/v1/grant/release')) { calls.release++; return Response.json({ released: true }); }
    if (u.endsWith('/v1/grant/me')) {
      calls.me++;
      if (me.v === 'down') throw new Error('relay unreachable');
      if (me.v === 'revoked') return Response.json({ error: { code: 'grant-revoked', message: 'withdrawn' } }, { status: 403 });
      return Response.json({ badge: { from: 'Class credit', jobs: ['llm-key'], left: '$1.20', until: UNTIL, status: 'active' } });
    }
    if (!u.endsWith('/v1/grant/redeem')) return new Response('nf', { status: 404 });
    return Response.json({ seat: 'seat_llm', grant: 'g_llm', token: TOKEN, badge: { from: 'Class credit', jobs: ['llm-key'], left: '$2.00', until: UNTIL },
      benefit: { kind: 'provider-credential', name: 'Class credit', until: UNTIL }, llm: { ...LLM, limit: '$2.00', expiresAt: UNTIL, via: 'relay' } });
  };
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>();
  const practice = desktopPracticeFor({ located: { command: join(root, 'node'), entry: join(root, 'resources', 'studio-mcp', 'entry.cjs') }, codex, fetch })!;
  registerCodeIpc({ ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } }, owns: (id) => id === 7, fallback: 'https://relay.test', fetch,
    optionsFor: (relay) => ({ userDataDir, install: 'install-0000', relay, locale: 'en' as const, ctx: { codex }, fetch }), practice });
  const seatsPath = seatsFile(userDataDir);
  return {
    accept: () => handlers.get('elanous:grant:accept')!({ sender: { id: 7 } }, CODE, null) as Promise<Record<string, any>>,
    status: () => handlers.get('elanous:practice:status')!({ sender: { id: 7 } }, CODE) as Promise<Record<string, any>>,
    sweep: (now: () => Date) => restoreEndedPractice(practice, seatsPath, { fetch, now }),
    config: () => readFileSync(join(codexHome, 'config.toml'), 'utf8'),
    skill: () => existsSync(join(codexHome, 'skills', PRACTICE_SKILL, 'SKILL.md')),
    seats: () => readSeats(seatsPath), calls, original, codex,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASS-EXPIRY-AUTO-RESTORE-CODEX',
  title: 'A class practice code that ended without [Disconnect] puts Codex back on its own at app start (provider · 3D tool · skill)',
  async run(ctx) {
    const work = mkdtempSync(join(tmpdir(), 'class-expiry-restore-'));
    const fail = (why: string, got: unknown) => ({ ok: false as const, diff: `${why}: ${JSON.stringify(got).replaceAll(TOKEN, '[token]').slice(0, 600)}` });
    try {
      const setUp = async (name: string, me: { v: Me }) => {
        const d = desk(join(work, name), me);
        const r = await d.accept();
        if (!(r.ok === true && r.practice?.code === CODE && d.skill() && d.config().includes('[mcp_servers.elanous-studio]') && d.config().includes(`model_provider = "${LLM.providerId}"`))) throw new Error(`${name}: practice not set up: ${JSON.stringify(r).replaceAll(TOKEN, '[token]').slice(0, 300)}`);
        return d;
      };
      // C1 — the class day is over: no relay needed (it is down), Codex back to the student's own bytes, skill out, seat given back
      for (const [name, me, now] of [['expired', 'down', AFTER], ['withdrawn', 'revoked', DURING]] as Array<[string, Me, () => Date]>) {
        const d = await setUp(name, { v: me });
        const rows = await d.sweep(now);
        const st = await d.status();
        ctx.recorder.event('class-expiry.restored', { case: name, rows: rows.map((r) => [r.ended, r.restored, r.incomplete.join(',')]) });
        if (!(rows.length === 1 && rows[0]!.restored && rows[0]!.ended === (name === 'expired' ? 'expired' : 'withdrawn'))) return fail(`${name}: not restored`, rows);
        if (d.config() !== d.original) return fail(`${name}: config.toml still not the student's own`, d.config());
        if (d.skill() || st.provider || st.skill || st.connected) return fail(`${name}: practice still in Codex`, st);
        if (d.calls.release !== 1 || d.seats().length !== 0) return fail(`${name}: seat not given back`, d.calls);
        const again = await d.sweep(now);                           // the next launch: nothing left to do
        if (again.length || d.config() !== d.original) return fail(`${name}: second sweep acted`, again);
      }
      // E1 still running · E2 relay unreachable while the day is not over → untouched
      for (const [name, me] of [['running', 'active'], ['unreachable', 'down']] as Array<[string, Me]>) {
        const d = await setUp(name, { v: me });
        const before = d.config();
        const rows = await d.sweep(DURING);
        ctx.recorder.event('class-expiry.kept', { case: name, rows: rows.length, me: d.calls.me });
        if (rows.length || d.config() !== before || !d.skill() || d.calls.release !== 0 || d.seats().length !== 1 || d.calls.me !== 1) return fail(`${name}: touched while the class runs`, { rows, calls: d.calls });
      }
      // E3 — after the class the student set up their own key: that Codex setup is theirs now and stays; the class skill still goes
      const own = await setUp('own-key', { v: 'down' });
      const mine = await applyClassLlm({ ...LLM, provider: 'openai', providerId: 'my-own', profile: 'my-own', envKey: 'MY_OWN_KEY', key: 'sk-' + 'o'.repeat(30) }, own.codex, 'personal-key');
      if (!mine.ok) return fail('own key setup', mine);
      const ownCfg = own.config();
      const rows = await own.sweep(AFTER);
      ctx.recorder.event('class-expiry.owner-scoped', { restored: rows[0]?.restored ?? null });
      if (!ownCfg.includes('[mcp_servers.elanous-studio]') || own.config().includes('[mcp_servers.elanous-studio]') || !own.config().includes('[model_providers.my-own]') || !own.config().includes('model_provider = "my-own"')) return fail('own key setup or class 3D removal failed', own.config());
      if (own.skill() || !rows[0]?.restored) return fail('class skill kept next to the own key', rows);
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
