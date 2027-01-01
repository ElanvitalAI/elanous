// Inspect made-up project manifests through the local manifest command, not its helpers.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PACK-FORMAT',
  title: 'A project manifest survives a newer minor and explains what can be shown',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.pack-format', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const command = (request: unknown): Record<string, any> => {
      const result = spawnSync(process.execPath, [resolve('src/design/docs/pack/pack-format.ts')], { input: JSON.stringify(request), encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`manifest command: expected exit 0, got ${result.status}: ${result.stderr} ${result.stdout}`);
      try { return JSON.parse(result.stdout); } catch { throw new Error(`manifest command: expected JSON, got ${result.stdout}`); }
    };
    const manifest = { format: 'elanous-project', formatVersion: '1.0', needs: ['markdown', 'future'],
      project: { id: 'made-up', name: 'Made up', madeAt: '2026-01-01T00:00:00Z', madeBy: 'Person 1' },
      files: [{ path: 'docs/a.md', kind: 'markdown', bytes: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
        { path: 'docs/b.future', kind: 'future', bytes: 0, sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }],
      map: null, boards: [], structure: null, collaboration: [], state: {}, 'left out': [], thumbnail: null };
    const write = (m: unknown) => command({ action: 'write', manifest: m });
    const open = (m: unknown) => command({ action: 'open', text: JSON.stringify(m), version: '1.0' });
    const written = write(manifest);
    check('current manifest is written', written.ok, true);
    const current = command({ action: 'open', text: written.text, version: '1.0' });
    check('written manifest passes its own check', [current.ok, current.manifest], [true, manifest]);
    const description = readFileSync(resolve('docs/spec/ELANOUS-PROJECT-FILE.md'), 'utf8');
    const fields = [...Object.keys(manifest), ...Object.keys(manifest.project), ...Object.keys(manifest.files[0]!)];
    check('description names each written field', fields.filter((field) => !description.includes(`"${field}"`)), []);
    const future = { ...manifest, formatVersion: '1.9', unknown: { keep: 'untouched' } };
    const newer = open(future);
    check('newer minor opens and preserves the unknown field', [newer.ok, newer.manifest?.unknown, JSON.parse(write(newer.manifest).text).unknown], [true, future.unknown, future.unknown]);
    check('unknown parts name showable and unshowable documents', [newer.unknownNeeds, newer.canShow, newer.cannotShow], [['future'], ['docs/a.md'], ['docs/b.future']]);
    const major = open({ ...manifest, formatVersion: '2.0' });
    check('new major is refused with the needed version', [major.ok, major.message, major.neededVersion], [false, '이 파일은 더 새로운 엘라누스로 만든 것이에요', '2.0']);
    const { format: _format, ...withoutFormat } = manifest;
    for (const value of [withoutFormat, { ...manifest, format: 'other' }]) check('not our format', open(value).errors, ['Not an Elanous project manifest']);
    for (const path of ['docs/../bad', '/bad', 'C:/bad', 'C:bad']) {
      const result = open({ ...manifest, files: [{ ...manifest.files[0], path }] });
      check(`unsafe path ${path} is rejected`, [result.ok, result.errors], [false, ['Invalid file']]);
    }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
