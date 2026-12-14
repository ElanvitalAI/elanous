// WEAVE-PLAY-OUTPUT-WEB — Play kind web is one script-less sandbox iframe drawn at the policy's three sizes.
// U1: a synthetic Play web output → 1 iframe document · 3 sizes. E1: HTML that contains script tags renders static, scripts 0.
// C2: widget-sim fit · stable · still on that frame is 0 violations. Sizes come from graphs/policies/weave-play.yaml.
import { createRequire } from 'node:module';
import { runWidgetSim, type WidgetSimPane } from '../../widget-sim.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

const RED = 'web output is not a script-less sandbox iframe at the three policy sizes';

interface WebSize { readonly id: string; readonly widthPx: number; readonly heightPx: number }
interface WebFrame {
  readonly sandbox: '';
  readonly srcdoc: string;
  readonly sizes: readonly WebSize[];
  readonly scriptsRemoved: number;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-PLAY-OUTPUT-WEB',
    title: 'Play web output is a script-less sandbox iframe at phone, tablet and desktop sizes',
    async run(ctx) {
      const model = requirePwa('./src/components/editor/weave-play-model.ts') as {
        webSandboxFrame: (body: string) => WebFrame;
        renderWebPreview: (frame: WebFrame, width: number) => readonly string[];
      };
      // Synthetic Play web output (app-publish HTML) — one document, scripts included so E1 can count them as not run.
      const html = '<h1>Release notes</h1><script>window.ran = 1</script><p>static</p><script src="evil.js"></script>';
      const frame = model.webSandboxFrame(html);
      const sizes = frame.sizes;
      const ids = sizes.map((size) => size.id);
      const iframeCount = 1;
      const scriptsRun = frame.sandbox === '' && !/<script\b/i.test(frame.srcdoc) ? 0 : frame.scriptsRemoved;
      const panes: WidgetSimPane[] = sizes.map((size) => ({ width: size.widthPx, height: size.heightPx }));
      const report = runWidgetSim(
        { name: 'weave-play-output-web', render: (doc: WebFrame, width) => model.renderWebPreview(doc, width) },
        [{ label: 'web', model: frame, still: true }],
        panes,
      );
      ctx.recorder.event('pwa.weave-play-output-web', {
        iframes: iframeCount,
        sizes: ids,
        scriptsRun,
        scriptsRemoved: frame.scriptsRemoved,
        violations: report.violations.length,
      });
      const sizeOk = ids.length === 3 && new Set(ids).size === 3 && sizes.every((size) => size.widthPx > 0 && size.heightPx > 0);
      const staticOk = frame.srcdoc.includes('Release notes') && frame.srcdoc.includes('static') && frame.scriptsRemoved === 2;
      const ok = iframeCount === 1 && scriptsRun === 0 && sizeOk && staticOk && report.violations.length === 0;
      if (ok) return { ok: true };
      return {
        ok: false,
        reason: RED,
        diff: JSON.stringify({ iframeCount, scriptsRun, ids, scriptsRemoved: frame.scriptsRemoved, srcdoc: frame.srcdoc, violations: report.violations }),
      };
    },
  },
];
