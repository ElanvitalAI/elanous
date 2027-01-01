// The real documents route over a made-up project; no document-history helper is called by the scene.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-VERSIONS-KEPT',
  title: 'Earlier document contents can be shown and restored without losing the other versions',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.history', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), path = 'docs/story.md';
    mkdirSync(join(folder, 'docs'), { recursive: true });
    writeFileSync(join(folder, path), 'original');
    const url = `http://pc/v1/design/docs?path=${encodeURIComponent(path)}`;
    const routeAt = async (address: string, suffix = '', init?: RequestInit): Promise<Record<string, any>> => {
      const response = await handleDesignDocs(new Request(address + suffix, init), {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null,
      });
      return await response.json() as Record<string, any>;
    };
    const route = (suffix = '', init?: RequestInit) => routeAt(url, suffix, init);
    const saveAt = async (address: string, text: string) => {
      const current = await routeAt(address);
      const result = await routeAt(address, '', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, version: current.version }) });
      check(`save ${text}`, result.ok, true);
    };
    await saveAt(url, 'first');
    await saveAt(url, 'second');
    await saveAt(url, 'third');
    const list = await route('&action=history');
    check('history is returned', Array.isArray(list.versions), true);
    const versions = Array.isArray(list.versions) ? list.versions : [];
    const currentBeforeRepeat = await route();
    await saveAt(url, 'third');
    const afterRepeat = await route('&action=history');
    check('saving unchanged content does not add another copy', Array.isArray(afterRepeat.versions) ? afterRepeat.versions.length : null, versions.length);
    const stale = await route('', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'stale write', version: 'not-the-current-version' }) });
    check('a stale save is refused', [stale.ok, stale.reason], [false, 'changed']);
    check('a stale save does not change the file', readFileSync(join(folder, path), 'utf8'), 'third');
    const afterStale = await route('&action=history');
    check('a stale save adds no history', Array.isArray(afterStale.versions) ? afterStale.versions.length : null, versions.length);
    check('an unchanged save preserves the current version', (await route()).version, currentBeforeRepeat.version);
    const contents: { id: string; text: string }[] = [];
    for (const entry of versions) {
      const id = entry.id;
      if (typeof id !== 'string') continue;
      const seen = await route(`&action=version&version=${encodeURIComponent(id)}`);
      if (seen.ok && typeof seen.text === 'string') contents.push({ id, text: seen.text });
    }
    check('the first two saved contents can be shown', ['first', 'second'].filter((text) => !contents.some((one) => one.text === text)), []);
    const first = contents.find((one) => one.text === 'first');
    if (first) {
      const current = await route();
      const refusedRestore = await route('&action=restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: first.id, currentVersion: 'stale' }) });
      check('a restore based on a stale file is refused', [refusedRestore.ok, refusedRestore.reason], [false, 'changed']);
      check('a stale restore does not change the file', readFileSync(join(folder, path), 'utf8'), 'third');
      const restored = await route('&action=restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: first.id, currentVersion: current.version }) });
      check('restore succeeds', restored.ok, true);
      check('the file contains the restored content', readFileSync(join(folder, path), 'utf8'), 'first');
      const after = await route('&action=history');
      const kept = Array.isArray(after.versions) ? after.versions : [];
      const shown: string[] = [];
      for (const entry of kept) {
        if (typeof entry.id !== 'string') continue;
        const seen = await route(`&action=version&version=${encodeURIComponent(entry.id)}`);
        if (seen.ok && typeof seen.text === 'string') shown.push(seen.text);
      }
      check('the other two saved contents remain', ['second', 'third'].filter((text) => !shown.includes(text)), []);
    } else {
      failures.push('restore: expected the first saved version to be available, got no version to restore');
    }
    // Move the outside clock, not a helper: the saves themselves still go through the shipped route.
    const NativeDate = globalThis.Date;
    let time = NativeDate.parse('2025-01-01T10:00:00.000Z');
    const Clock = class extends NativeDate {
      constructor(...args: ConstructorParameters<typeof Date>) { super(...(args.length ? args : [time]) as [number]); }
      static now() { return time; }
    };
    const dailyPath = 'docs/daily.md', dailyUrl = `http://pc/v1/design/docs?path=${encodeURIComponent(dailyPath)}`;
    writeFileSync(join(folder, dailyPath), 'day-one-early');
    try {
      globalThis.Date = Clock as DateConstructor;
      await saveAt(dailyUrl, 'day-one-late');
      time += 60 * 60 * 1000; // not-policy: one hour on the played clock
      await saveAt(dailyUrl, 'day-two-early');
      time += 24 * 60 * 60 * 1000; // not-policy: one day on the played clock
      await saveAt(dailyUrl, 'day-two-late');
      time += 60 * 60 * 1000; // not-policy: one hour on the played clock
      await saveAt(dailyUrl, 'later');
      time += 40 * 24 * 60 * 60 * 1000; // not-policy: make the recorded days old enough to be thinned
      await saveAt(dailyUrl, 'trigger thinning');
      const days = await routeAt(dailyUrl, '&action=history');
      const texts: string[] = [];
      for (const entry of Array.isArray(days.versions) ? days.versions : []) {
        if (typeof entry.id !== 'string') continue;
        const seen = await routeAt(dailyUrl, `&action=version&version=${encodeURIComponent(entry.id)}`);
        if (seen.ok && typeof seen.text === 'string') texts.push(seen.text);
      }
      check('thinning keeps the newest recorded version of each day', ['day-one-late', 'day-two-late'].filter((text) => !texts.includes(text)), []);
    } finally { globalThis.Date = NativeDate; }

    // A repeated embedded image is measured in the history store, not in the person's drawing.
    const drawingPath = 'docs/picture.excalidraw', drawingUrl = `http://pc/v1/design/docs?path=${encodeURIComponent(drawingPath)}`;
    const picture = 'a'.repeat(512 * 1024); // not-policy: a representative large embedded picture
    const drawing = (label: string) => JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: label, type: 'image', fileId: 'image' }], files: { image: { id: 'image', mimeType: 'image/png', dataURL: `data:image/png;base64,${picture}` } } });
    writeFileSync(join(folder, drawingPath), drawing('original'));
    for (const label of ['one', 'two', 'three', 'four']) await saveAt(drawingUrl, drawing(label));
    check('saving history leaves the drawing bytes alone', readFileSync(join(folder, drawingPath), 'utf8'), drawing('four'));
    const imageVersions = await routeAt(drawingUrl, '&action=history');
    const imageTexts: string[] = [];
    for (const entry of Array.isArray(imageVersions.versions) ? imageVersions.versions : []) {
      if (typeof entry.id !== 'string') continue;
      const seen = await routeAt(drawingUrl, `&action=version&version=${encodeURIComponent(entry.id)}`);
      if (seen.ok && typeof seen.text === 'string') imageTexts.push(seen.text);
    }
    check('the drawings including the picture can be shown exactly', ['original', 'one', 'two', 'three'].filter((label) => !imageTexts.includes(drawing(label))), []);
    const historyDir = join(folder, '.elanous/design/history');
    const bytesIn = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
      const file = join(dir, entry.name);
      return sum + (entry.isDirectory() ? bytesIn(file) : entry.isFile() ? statSync(file).size : 0);
    }, 0);
    let bytes = 0;
    try { bytes = bytesIn(historyDir); } catch { /* missing history is reported below */ }
    check('history stores the repeated large picture once, not once per version', bytes > 0 && bytes < picture.length * 2, true); // not-policy: permits metadata and one picture, not two copies
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
