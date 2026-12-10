import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleSiteFixtureEvent, loadSiteFixture, saveSiteFixture } from '../../site-fixtures/site-fixture.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import type { SimWorldScenario } from '../types.js';

function pack(root: string) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'index.html'), '<link rel="stylesheet" href="site.css"><img src="image.png"><h1>Example</h1>');
  writeFileSync(join(root, 'site.css'), '@font-face { font-family: Example; src: url(font.woff2); } h1 { color: red; }');
  writeFileSync(join(root, 'font.woff2'), 'example-font');
  writeFileSync(join(root, 'image.png'), 'example-image');
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SIMKIT-SITE-FIXTURE-SAVE', title: 'Save and load a local site', async run({ universeRoot }) {
    const src = join(universeRoot, 'source'), out = join(universeRoot, 'fixture'); pack(src);
    const saved = saveSiteFixture(src, out);
    if (saved.status !== 'saved' || saved.manifest.files.length !== 4) return { ok: false, diff: 'Asset pack was not saved with four manifest entries' };
    const doc = loadSiteFixture(out).document;
    const rules = Array.from(doc.styleSheets[0]?.cssRules ?? []).map(rule => rule.cssText).join('\n');
    if (!rules.includes('@font-face') || !rules.includes('h1')) return { ok: false, diff: 'CSS rules or font declaration missing' };
    const dataSrc = join(universeRoot, 'data-source'), dataOut = join(universeRoot, 'data-fixture');
    mkdirSync(dataSrc);
    const href = 'data:text/plain,h1%7Bcolor:red%7D';
    writeFileSync(join(dataSrc, 'index.html'), `<link rel="stylesheet" href="${href}">`);
    const dataResult = saveSiteFixture(dataSrc, dataOut);
    return loadSimKitPolicy().siteFixture.schemes.includes('data') && dataResult.status === 'rejected' && dataResult.references.includes(href) && !existsSync(dataOut)
      ? { ok: true } : { ok: false, diff: 'Data stylesheet was not rejected before saving' };
  } },
  { id: 'SIMKIT-SITE-FIXTURE-OVERSIZE', title: 'Reject oversized pack before writing', async run({ universeRoot }) {
    const src = join(universeRoot, 'source'), out = join(universeRoot, 'fixture'); pack(src);
    writeFileSync(join(src, 'large.bin'), Buffer.alloc(loadSimKitPolicy().siteFixture.maxBytes + 1));
    const result = saveSiteFixture(src, out);
    return result.status === 'rejected' && result.reason.includes('max_bytes') && !existsSync(out) ? { ok: true } : { ok: false, diff: 'Oversized pack was not rejected before writing' };
  } },
  { id: 'SIMKIT-SITE-FIXTURE-REMOTE-LEFT', title: 'Report remote references', async run({ universeRoot }) {
    const src = join(universeRoot, 'source'), out = join(universeRoot, 'fixture'); pack(src);
    writeFileSync(join(src, 'index.html'), '<script src="https://example.com/app.js"></script>');
    const result = saveSiteFixture(src, out);
    return result.status === 'rejected' && result.references.includes('https://example.com/app.js') && !existsSync(out) ? { ok: true } : { ok: false, diff: 'Remote script was not reported' };
  } },
  { id: 'SIMKIT-SITE-FIXTURE-EVENT', title: 'Load fixture through event entry', async run({ universeRoot }) {
    const src = join(universeRoot, 'source'), out = join(universeRoot, 'fixture'); pack(src);
    if (saveSiteFixture(src, out).status !== 'saved') return { ok: false, diff: 'Could not save event fixture' };
    const result = handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: out });
    return result.status === 'loaded' && result.document.querySelector('h1')?.textContent === 'Example' ? { ok: true } : { ok: false, diff: 'Event did not load browser document' };
  } },
];
