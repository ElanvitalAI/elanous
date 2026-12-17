import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleSiteFixtureEvent, siteFixtureFromClone } from '../../site-fixtures/site-fixture.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-SITE-FIXTURES-FROM-CLONE',
  title: 'Local webclone and project capture feed an inert SimKit site',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const root = ctx.universeRoot;
    const mirror = join(root, 'mirror');
    const asset = join(mirror, '_a', 'img', 'sample.png');
    mkdirSync(join(mirror, '_a', 'img'), { recursive: true });
    writeFileSync(join(mirror, 'index.html'), '<h1>Local demo</h1><script src="https://remote.test/app.js"></script>');
    writeFileSync(asset, 'image');
    writeFileSync(join(mirror, 'MIRROR.json'), JSON.stringify({ items: [
      { kind: 'page', localPath: 'index.html', status: 200 },
      { kind: 'image', localPath: '_a/img/sample.png', status: 200 },
    ] }));
    const output = join(root, 'site');
    const saved = siteFixtureFromClone(mirror, output);
    if (saved.status !== 'saved') return { ok: false, reason: saved.reason, diff: saved.reason };
    const loaded = handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: output });
    const html = readFileSync(join(output, 'index.html'), 'utf8');
    const capture = join(root, 'capture.png');
    writeFileSync(capture, 'capture');
    const captured = siteFixtureFromClone(capture, join(root, 'capture-site'));
    const rejected = siteFixtureFromClone(join(root, 'absent'), join(root, 'absent-site'));
    ctx.recorder.event('sim.fixture.site-saved', { saved: saved.status, loaded: loaded.status, captured: captured.status, rejected: rejected.status });
    const ok = loaded.status === 'loaded'
      && loaded.document.querySelector('h1')?.textContent === 'Local demo'
      && loaded.document.querySelector('img')?.getAttribute('src') === '_a/img/sample.png'
      && !html.includes('remote.test')
      && captured.status === 'saved'
      && rejected.status === 'rejected'
      && !existsSync(join(root, 'absent-site'));
    return ok ? { ok: true } : { ok: false, reason: 'site fixture conversion or edge behavior differs', diff: 'site fixture conversion or edge behavior differs' };
  },
}];
