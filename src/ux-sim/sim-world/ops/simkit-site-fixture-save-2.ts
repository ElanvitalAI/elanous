import { existsSync, mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleSiteFixtureEvent, saveSiteFixture } from '../../site-fixtures/site-fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SIMKIT-SITE-FIXTURE-SAVE-2',
    title: 'Verify site fixture saving, loading, and rejection',
    async run({ universeRoot, recorder }) {
      const source = join(universeRoot, 'source');
      const output = join(universeRoot, 'fixture');
      mkdirSync(source);
      writeFileSync(join(source, 'index.html'), '<link rel="stylesheet" href="site.css"><h1>Fixture sample</h1>');
      writeFileSync(join(source, 'site.css'), '@font-face { font-family: Sample; src: url(font.woff2) } h1 { color: red }');
      writeFileSync(join(source, 'font.woff2'), 'font');

      const saved = saveSiteFixture(source, output);
      recorder.event('site-fixture.save', { status: saved.status, reason: saved.reason });
      if (saved.status !== 'saved' || saved.manifest.files.length !== 3
        || saved.manifest.files.find(entry => entry.file === 'font.woff2')?.sha256 !== '795ea3efa43d0872b63bf0067be97553b46983e4f075097669391e9d15388ecc'
        || !existsSync(join(output, 'manifest.json'))) {
        return { ok: false, diff: 'Expected a fixture on disk with three manifest entries and the sample font digest' };
      }

      const loaded = handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: output });
      recorder.event('site-fixture.load', { status: loaded.status, reason: loaded.reason });
      if (loaded.status !== 'loaded' || loaded.document.querySelector('h1')?.textContent !== 'Fixture sample'
        || loaded.document.styleSheets[0]?.cssRules.length !== 2
        || !loaded.document.styleSheets[0]?.cssRules[0]?.cssText.includes('@font-face')) {
        return { ok: false, diff: 'Expected the fixture event to load the sample heading and both CSS rules' };
      }

      const empty = join(universeRoot, 'empty');
      const refused = join(universeRoot, 'refused');
      mkdirSync(empty);
      const emptyResult = saveSiteFixture(empty, refused);
      recorder.event('site-fixture.empty', { status: emptyResult.status, reason: emptyResult.reason });
      if (emptyResult.status !== 'rejected' || emptyResult.reason !== 'index.html required and manifest.json reserved' || existsSync(refused)) {
        return { ok: false, diff: 'Expected an empty project to be refused before creating output' };
      }

      const beforeMissing = readdirSync(universeRoot).sort().join('\n');
      let missingReason = '';
      try {
        handleSiteFixtureEvent({ type: 'sim.fixture.site-saved', dir: join(universeRoot, 'missing-fixture') });
      } catch (error) {
        const failure = error as NodeJS.ErrnoException;
        if (failure.code === 'ENOENT') missingReason = 'Fixture manifest does not exist';
      }
      recorder.event('site-fixture.missing', { reason: missingReason });
      if (!missingReason || readdirSync(universeRoot).sort().join('\n') !== beforeMissing) {
        return { ok: false, diff: 'Expected an absent fixture to fail with ENOENT and leave the universe unchanged' };
      }

      const remoteSource = join(universeRoot, 'remote');
      mkdirSync(remoteSource);
      const references = ['//example.invalid/image.png', 'https://example.invalid/app.js', 'https://example.invalid/site.css'];
      writeFileSync(join(remoteSource, 'index.html'),
        '<img src="//example.invalid/image.png"><script src="https://example.invalid/app.js"></script>'
        + '<style>@import "https://example.invalid/site.css";</style>');
      const remote = saveSiteFixture(remoteSource, refused);
      recorder.event('site-fixture.remote', { status: remote.status, reason: remote.reason });
      if (remote.status !== 'rejected' || remote.reason !== 'references cannot be made network-zero'
        || remote.references.join('\n') !== [...references, 'unsupported element: SCRIPT'].join('\n') || existsSync(refused)) {
        return { ok: false, diff: 'Expected all three remote references and the unsupported script to be reported before saving' };
      }

      const largeFile = join(source, 'large.bin');
      writeFileSync(largeFile, '');
      truncateSync(largeFile, 1024 ** 4);
      const oversized = saveSiteFixture(source, refused);
      recorder.event('site-fixture.oversized', { status: oversized.status, reason: oversized.reason });
      if (oversized.status !== 'rejected' || !oversized.reason.includes('max_bytes') || existsSync(refused)
        || readFileSync(join(output, 'font.woff2'), 'utf8') !== 'font') {
        return { ok: false, diff: 'Expected oversized input to leave no new fixture and preserve the saved font' };
      }
      return { ok: true };
    },
  },
];
