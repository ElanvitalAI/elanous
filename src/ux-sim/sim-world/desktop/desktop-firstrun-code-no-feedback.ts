// DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK (Windows first run 12-17) — «Special code» was applied but the screen went «Checking…» → the same
// empty row (the hub trusted only the `eln ai --json` read back). Now: preview card → [Apply code] → ✓ row ⊕ result card ⊕ Continue at
// once; the read back runs in the background; a practice code's Continue opens Codex. Real path (main.ts wiring): FirstRunSetup ⊕
// setup.html (JSDOM) ⊕ firstRunCodePreview/firstRunCodeRedeem ⊕ desktopPracticeFor ⊕ firstRunPracticeOpener — only the relay (fetch),
// `eln ai --json` and the opener's last step are faked. Modes: list-blind · list-other · list-fails · list-stuck (read back blind /
// own words / rc≠0 / never answers) · practice · refused · offline · race (held old read vs a later sign-in). Checks: …-steps.ts.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { brain, last, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import { desktopPracticeFor, firstRunCodePreview, firstRunCodeRedeem, firstRunPracticeOpener } from '../../../../apps/desktop/src/credit-redeem/code-default-relay.js';
import type { SimWorldScenario } from '../types.js';
import { assertAfterCode, assertAfterContinue } from './desktop-firstrun-code-no-feedback-steps.js';

const MODES = ['list-blind', 'list-other', 'list-fails', 'list-stuck', 'practice', 'refused', 'offline', 'redeem-offline', 'race'] as const;
type Mode = typeof MODES[number];
const RELAY = 'https://relay.test';
const CODE = 'ELN-AAAA-BBBB';
const UNTIL = '2027-01-04T14:59:59.000Z';
const TOKEN = 'egs_' + 'T'.repeat(40);
const LLM = { provider: 'openrouter-relay', apiBase: `${RELAY}/llm/openai/v1`, providerId: 'elanous-class-relay', profile: 'elanous-class', envKey: 'ELANOUS_CLASS_TOKEN',
  model: 'vendor/text-sim', wireApi: 'responses', key: TOKEN };

/** The relay (outside): a class code (Codex provider) or a credits code · an unknown code · or no network. */
function relay(kind: 'class' | 'credits' | 'unknown' | 'offline', timeline: string[]) {
  const asked: string[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url); asked.push(`${init?.method ?? 'GET'} ${u}`);
    const step = /\/v1\/grant\/(\w+)$/.exec(u)?.[1];
    if (step) timeline.push(`relay ${step}`);
    if (kind === 'offline') throw new TypeError('fetch failed');
    if (kind === 'unknown') return Response.json({ error: { code: 'unknown-code', message: 'This code is not valid.' } }, { status: 404 });
    const jobs = kind === 'class' ? ['llm-key'] : ['text-to-3d'];
    if (u.endsWith('/v1/grant/preview')) return Response.json({ offer: { from: 'Sample Class', jobs, until: UNTIL } });
    if (u.endsWith('/v1/grant/redeem')) {
      return Response.json(kind === 'class'
        ? { seat: 'seat_llm', grant: 'g_llm', token: TOKEN, badge: { from: 'Sample Class', jobs, left: '$2.00', until: UNTIL },
          benefit: { kind: 'provider-credential', name: 'Sample Class', until: UNTIL }, llm: { ...LLM, limit: '$2.00', expiresAt: UNTIL, via: 'relay' } }
        : { seat: 's1', grant: 'g1', token: 'tok', badge: { from: 'Sample Class', jobs, left: '$1.00', until: UNTIL }, benefit: { kind: 'credits', name: 'Sample Class', until: UNTIL } });
    }
    return new Response('nf', { status: 404 });
  };
  return { fetch, asked };
}

async function scene(ctx: Parameters<SimWorldScenario['run']>[0], mode: Mode): Promise<void> {
  const root = join(ctx.universeRoot, mode);
  // a Windows-shaped Codex home with the person's own settings
  const codexHome = join(root, 'Users', 'student', '.codex');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, 'config.toml'), 'model = "their-model"\n');
  writeFileSync(join(codexHome, '.env'), 'THEIR_VAR=1\n');
  const codex = { home: join(root, 'Users', 'student'), platform: 'win32' as const, env: { CODEX_HOME: codexHome }, protect: () => {} };
  const page = join(root, 'setup.html');
  copyFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), page);
  const dom = await JSDOM.fromFile(page, { runScripts: 'dangerously', beforeParse(win) { win.open = () => null; } });

  const timeline: string[] = [];
  const r = relay(mode === 'practice' ? 'class' : mode === 'refused' ? 'unknown' : mode === 'offline' ? 'offline' : 'credits', timeline);
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    if (mode === 'redeem-offline' && String(url).endsWith('/v1/grant/redeem')) {
      timeline.push('relay redeem');
      throw new TypeError('fetch failed');
    }
    return r.fetch(url, init);
  };
  const opened: string[] = [];
  // main.ts wiring, outside faked: the relay · the codex: scheme (the opener's last step) · no studio server in this app (3D waits)
  const practice = desktopPracticeFor({ located: { missing: join(root, 'studio-mcp', 'entry.cjs') }, codex, fetch: r.fetch,
    openCodex: async () => { opened.push('codex://'); return { ok: true }; } });
  const optionsFor = (address: string | null) => ({ userDataDir: join(root, 'userData'), install: 'install-0000', relay: address, locale: 'en' as const, ctx: { codex }, fetch });
  const w = world({}, { win: true });
  const realRedeem = firstRunCodeRedeem(optionsFor, RELAY, practice);
  w.deps.redeemCode = async (input: string) => {
    w.calls.push(`desktop redeem ${input}`);
    const out = await realRedeem(input);
    if (out.ok && mode === 'list-other') w.state.code = true; // the read back lists the code with its own «where»
    return out;
  };
  w.deps.openPractice = firstRunPracticeOpener(practice);
  w.deps.previewCode = firstRunCodePreview(optionsFor, RELAY); // C1: the preview card first (main.ts wiring)

  // `eln ai --json` (outside): the first read is the hub; later reads per mode
  const run = w.deps.run;
  let reads = 0;
  let releaseHeld: (() => void) | null = null;
  w.deps.run = async (c, args, o) => {
    if (args.join(' ') !== 'ai --json' || ++reads === 1) return run(c, args, o);
    if (mode === 'list-fails') return { code: 1, stdout: 'could not reach the daemon' };
    if (mode === 'list-stuck') return new Promise(() => {}); // never answers
    if (mode === 'race' && reads === 2) {
      const before = await run(c, args, o); // the list as it was when the code's read started (no sign-in yet)
      return new Promise((resolve) => { releaseHeld = () => resolve(before); });
    }
    return run(c, args, o);
  };

  const started = w.setup.start();
  const render = () => (dom.window as unknown as { renderSetup(view: object): void }).renderSetup(last(w));
  const $ = (id: string) => dom.window.document.getElementById(id)!;
  try {
    await until(() => !!last(w).aiList);
    render();
    assert.equal(last(w).aiList!.continueTo, 'no-ai');
    assert.equal($('ai-code-result').hidden, true);
    await w.setup.answerAiCode(CODE);
    render();
    if (mode !== 'refused' && mode !== 'offline') {
      // C1: the preview card — what the code gives, nothing taken yet (no redeem at the relay)
      assert.equal($('ai-code-offer').hidden, false, 'the preview card is shown');
      assert.match($('ai-code-offer-what').textContent!, /^Sample Class · until \S/);
      assert.equal($('ai-code-offer-next').textContent, mode === 'practice' ? 'Sets up Codex for practice on this computer' : 'Nothing is taken until you apply it');
      assert.equal($('ai-code-form').hidden, true);
      assert.equal($('ai-code-result').hidden, true);
      timeline.push('card shown');
      // [Apply code] on the page sends the confirm action · the shell redeems
      const sent: string[] = [];
      (dom.window as unknown as { open: (u: string) => null }).open = (u: string) => { sent.push(u); return null; };
      ($('ai-code-confirm') as HTMLButtonElement).click();
      assert.ok(sent.some((u) => u.includes('op=code-confirm')), 'Apply code sends code-confirm');
      timeline.push('confirm');
      await w.setup.answerAiCodeConfirm();
      assert.deepEqual(timeline, ['relay preview', 'card shown', 'confirm', 'relay preview', 'relay redeem'],
        'preview card → confirm → redeem (the redeem re-checks the preview, then takes the seat)');
    } else {
      assert.deepEqual(timeline, ['relay preview'], 'a refused or unreachable code never reaches the redeem');
      assert.equal($('ai-code-offer').hidden, true);
    }
    if (mode === 'race') {
      // the code's read back is held · a sign-in starts and finishes (its own read lands: Claude ✓) · then the held read answers
      await until(() => releaseHeld !== null);
      await w.setup.answerAiSignIn('claude');
      assert.equal(last(w).aiList!.rows.find((x) => x.id === 'claude')!.connected, true);
      releaseHeld!();
      await w.setup.codeRefresh;
      assert.equal(last(w).aiList!.rows.find((x) => x.id === 'claude')!.connected, true, 'the older held list never lands over the sign-in');
      assert.equal(last(w).aiList!.code.connected, true);
    } else if (mode !== 'list-stuck') await w.setup.codeRefresh;
    render();
    const al = last(w).aiList!;
    assert.equal(al.busy, undefined, 'never left in «Checking…»');
    assertAfterCode({ mode, al, $, codexHome, token: TOKEN });
    ctx.recorder.event('desktop.firstrun-code.after', { mode, connected: al.code.connected, card: !$('ai-code-result').hidden });
  } finally {
    dom.window.close();
    w.setup.answerAiContinue();
    await started;
  }
  assertAfterContinue({ mode, brain: brain(w), opened });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-FIRSTRUN-CODE-NO-FEEDBACK',
    title: 'First run: an applied special code shows ✓, a result card and the next step at once; a practice code goes on to Codex',
    async run(ctx) {
      for (const mode of MODES) await scene(ctx, mode);
      return { ok: true };
    },
  },
];
