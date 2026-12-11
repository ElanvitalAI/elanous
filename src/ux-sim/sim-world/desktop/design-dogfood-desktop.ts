// DESIGN-DOGFOOD-DESKTOP — apps/desktop is linked to Elanous Design, a desktop goal cites the Design link,
// and the running dev window (jsdom stand-in for the Electron webContents) gets the live preview.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { openLivePreview } from '../../../../apps/desktop/src/design/live-preview.js';
import { designEvidenceForGoal, linkProject } from '../../../../apps/desktop/src/design/project-link.js';
import type { SimWorldScenario } from '../types.js';

const desktopPackage = join(import.meta.dir, '../../../../apps/desktop/package.json');
const devServerUrl = 'http://dev.test/';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-DOGFOOD-DESKTOP',
  title: 'apps/desktop links to Design, a DESKTOP goal cites the link, and the running dev window previews the change',
  async run(ctx) {
    const folder = mkdtempSync(join(tmpdir(), 'design-dogfood-desktop-'));
    const dom = new JSDOM('<head><style>.rail { color: red }</style></head><body><nav class="rail">rail</nav></body>', { url: `${devServerUrl}index.html` });
    try {
      copyFileSync(desktopPackage, join(folder, 'package.json'));
      const link = linkProject(folder);
      const evidence = designEvidenceForGoal('DESKTOP-RAIL', link);
      const windows = [{ id: 'main', url: `${devServerUrl}index.html`, focused: true }];
      const patches = [{ selector: '.rail', properties: { color: 'blue' } }];
      const opened = openLivePreview({ designLink: link.designLink ?? null, devServerUrl, windows, patches }, id => id === 'main' ? dom.window.document : undefined);
      const rail = dom.window.document.querySelector('.rail')!;
      const previewColor = dom.window.getComputedStyle(rail).color;
      opened.preview?.revert();
      const revertedColor = dom.window.getComputedStyle(rail).color;
      const edge = openLivePreview({ designLink: null, devServerUrl, windows, patches }, () => { throw new Error('edge must not open a window'); });
      const observed = {
        linkStatus: link.status,
        projectRef: link.designLink?.ref ?? null,
        evidenceStatus: evidence.status,
        evidence: evidence.evidence,
        previewStatus: opened.status,
        previewWindow: opened.previewTarget?.windowId ?? null,
        previewColor,
        revertedColor,
        edgeStatus: edge.status,
        edgeReason: edge.reason,
      };
      ctx.recorder.event('design.dogfood.desktop.observed', observed);
      const expected = {
        linkStatus: 'linked',
        projectRef: 'elanous-design://project/%40elanous%2Fdesktop',
        evidenceStatus: 'evidence',
        evidence: 'elanous-design://project/%40elanous%2Fdesktop',
        previewStatus: 'preview',
        previewWindow: 'main',
        previewColor: 'rgb(0, 0, 255)',
        revertedColor: 'rgb(255, 0, 0)',
        edgeStatus: 'refused',
        edgeReason: 'No Design project link',
      };
      return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      dom.window.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
}];
