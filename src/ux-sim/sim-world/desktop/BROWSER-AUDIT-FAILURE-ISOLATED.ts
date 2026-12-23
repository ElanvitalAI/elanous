// BROWSER-AUDIT-FAILURE-ISOLATED — a verification code, sign-in or captured key that went through stays a success when its audit
// record cannot be saved. Before, the failed write was answered as «the desktop app is not running» and the agent entered it again.
// 🔗 내부 문서 `BROWSER-COEVOLUTION` §(b)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SITE = 'https://renew.example';
const steps = [
  { tool: 'desktop_browser_fill_otp', reply: { filled: true, source: 'TOTP', digits: 6, host: 'renew.example', site: SITE, secretRef: 'site:renew.example:totp' } },
  { tool: 'desktop_browser_fill_credential', reply: { operation: 'fill', site: SITE, secretRef: 'site:renew.example:password', fingerprint: '0123abcd' } },
  { tool: 'desktop_browser_capture_secret', reply: { operation: 'capture', site: SITE, secretRef: 'site:renew.example:API_KEY', fingerprint: '0123abcd' } },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AUDIT-FAILURE-ISOLATED',
  title: 'A failed audit write never turns a finished browser step into a failure',
  async run(ctx) {
    let auditWorks = false;
    let appRuns = true;
    let sent = 0;
    let captureStops = false;
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setDesktopBrowserDeps({
      home: () => ctx.universeRoot, readDir: () => ['browser-bridge.json'],
      readText: () => JSON.stringify({ port: 4321, token: 'scene-only' }),
      fetchImpl: async path => {
        if (!appRuns) throw new Error('connection refused');
        sent++;
        const op = new URL(path).pathname.split('/').pop();
        if (op === 'state') return Response.json({ ok: true, captureSupported: true, handoff: { mode: 'idle' } });
        if (op === 'open') return Response.json({ ok: true, url: `${SITE}/login` });
        if (op === 'capture' && captureStops) return Response.json({ ok: false, code: 'refused', error: 'no field' });
        const step = steps.find(s => (s.tool === 'desktop_browser_fill_otp' ? 'otp' : s.reply.operation) === op)!;
        return Response.json({ ok: true, ...step.reply });
      },
      audit: () => { if (!auditWorks) throw new Error('disk full: row value 287082'); },
    });
    try {
      for (const { tool } of steps) {
        const run = async () => await DESKTOP_BROWSER_RUNTIMES.find(r => r.id === tool)!.run({}, { surface: 'mcp' }) as { ok?: boolean; code?: string; output?: string };
        auditWorks = false; appRuns = true; sent = 0;
        const lost = await run();
        ctx.recorder.event('browser.audit-isolated', { tool, ok: lost.ok === true, code: lost.code ?? null, told: /Do not repeat the step/.test(lost.output ?? '') });
        if (lost.ok !== true || sent !== 1) return simWorldFailure(JSON.stringify(lost), `${tool}: a finished step is answered as a failure`);
        if (!/audit record could not be saved\. Do not repeat the step/.test(lost.output ?? '')) return simWorldFailure(String(lost.output), `${tool}: the missing record is not reported`);
        if (JSON.stringify(lost).includes('287082')) return simWorldFailure(tool, 'The storage error text reached the agent');
        auditWorks = true;
        const kept = await run();
        if (kept.ok !== true || /audit/i.test(JSON.stringify(kept))) return simWorldFailure(JSON.stringify(kept), `${tool}: a saved record is reported as missing`);
        // The app really being closed is still told as such.
        appRuns = false;
        const closed = await run();
        if (closed.ok !== false || closed.code !== 'desktop-not-running') return simWorldFailure(JSON.stringify(closed), `${tool}: a closed app is not reported`);
      }
      // A recipe names the finished steps too, also when a later step stops it: running it again would fill and capture twice.
      const recipes = join(ctx.universeRoot, 'recipes', 'credentials');
      mkdirSync(recipes, { recursive: true });
      writeFileSync(join(recipes, 'renew.yaml'), JSON.stringify({ kind: 'credential', schema: 'recipe@1', steps: [
        { verb: 'open', url: `${SITE}/login` },
        { verb: 'fill', secretRef: 'site:renew.example:password', selector: '#login' },
        { verb: 'capture', secretRef: 'site:renew.example:API_KEY', selector: '#token' }] }));
      setElanousConfigDir(ctx.universeRoot);
      const recipe = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_credential_recipe')!;
      for (const [works, stops] of [[false, false], [false, true], [true, false], [true, true]]) {
        auditWorks = works!; captureStops = stops!; appRuns = true;
        const result = await recipe.run({ name: 'renew' }, { surface: 'mcp' }) as { ok?: boolean; step?: number; output?: string };
        const told = /Do not run the recipe again or repeat those steps; tell the person the record is missing/.test(result.output ?? '');
        ctx.recorder.event('browser.audit-recipe', { works, stops, ok: result.ok === true, told });
        if (result.ok !== !stops || (stops && result.step !== 3)) return simWorldFailure(JSON.stringify(result), 'The recipe result does not match what happened');
        if (told === works) return simWorldFailure(String(result.output), works ? 'A saved record is reported as missing' : 'The recipe does not tell that finished steps must not run again');
      }
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
  },
}];
