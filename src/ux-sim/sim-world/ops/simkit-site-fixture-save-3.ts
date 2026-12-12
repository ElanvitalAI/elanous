import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleSiteFixtureEvent, saveSiteFixture } from '../../site-fixtures/site-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-SITE-FIXTURE-SAVE-3',
  title: 'Synthetic site fixture event retains CSS and fonts',
  async run({ universeRoot }) {
    const src = join(universeRoot, 'site'), out = join(universeRoot, 'saved');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'index.html'), '<link rel="stylesheet" href="site.css"><h1>Fixture</h1>');
    writeFileSync(join(src, 'site.css'), '@font-face { font-family: Example; src: url(font.woff2); } h1 { color: red; }');
    writeFileSync(join(src, 'font.woff2'), 'fake font');
    const saved = saveSiteFixture(src, out);
    if (saved.status !== 'saved') return { ok: false, diff: `Fixture save rejected: ${saved.reason}` };
    const before = readdirSync(out).sort().map(name => [name, readFileSync(join(out, name)).toString('base64')]);
    const result = handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: out });
    if (result.status !== 'loaded') return { ok: false, diff: 'Synthetic event did not load fixture' };
    const rules = Array.from(result.document.styleSheets[0]?.cssRules ?? []).map(rule => rule.cssText);
    if (result.document.querySelector('h1')?.textContent !== 'Fixture' || rules.length !== 2 || !rules[0]?.includes('font-family: Example') || !rules[0]?.includes('font.woff2') || !rules[1]?.includes('color: red')) return { ok: false, diff: 'Event-loaded document lost CSS rules or font declarations' };
    const missing = join(universeRoot, 'missing');
    let missingReason = '';
    try { handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: missing }); }
    catch (error) { missingReason = String(error); }
    if (!missingReason.includes('ENOENT') || existsSync(missing)) return { ok: false, diff: 'Missing fixture was not rejected without writes' };
    const ignored = handleSiteFixtureEvent({ type: 'sim.fixture.unknown', dir: out });
    if (ignored.status !== 'ignored' || ignored.reason !== 'unsupported event') return { ok: false, diff: 'Unknown event was not rejected with reason' };
    const empty = join(universeRoot, 'empty'), emptyOut = join(universeRoot, 'empty-out');
    mkdirSync(empty);
    const emptyResult = saveSiteFixture(empty, emptyOut);
    if (emptyResult.status !== 'rejected' || emptyResult.reason !== 'index.html required and manifest.json reserved' || existsSync(emptyOut)) return { ok: false, diff: 'Empty project was not rejected without writes' };
    const remote = join(universeRoot, 'remote'), remoteOut = join(universeRoot, 'remote-out');
    mkdirSync(remote);
    writeFileSync(join(remote, 'index.html'), '<img src="https://example.com/image.png">');
    const remoteResult = saveSiteFixture(remote, remoteOut);
    if (remoteResult.status !== 'rejected' || !remoteResult.reason || !remoteResult.references.includes('https://example.com/image.png') || existsSync(remoteOut)) return { ok: false, diff: 'Network reference was not rejected without writes' };
    const after = readdirSync(out).sort().map(name => [name, readFileSync(join(out, name)).toString('base64')]);
    if (JSON.stringify(before) !== JSON.stringify(after)) return { ok: false, diff: 'Event changed saved fixture state' };
    return { ok: true };
  },
}];
