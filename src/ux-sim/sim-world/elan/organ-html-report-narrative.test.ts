import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { organHtmlReportHandler } from '../../../kit/elan-organ/html-report.js';

test('narrative output fills escaped slots without changing calculated numbers and table; invalid output fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-narrative-'));
  try {
    writeFileSync(join(root, 'page.html'), '<p>{{narrative.summary}}</p><p>{{narrative.recommendation}}</p><b data-fact="count">{{num sheet.count}}</b><table>{{#each rows}}<tr><td>{{name}}</td></tr>{{/each}}</table>');
    // 출처: #45289 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    const context = { nodeInput: { template: 'page.html', artifact: 'team.page', path: 'out.html', data: { sheet: { value: { count: 3 } }, rows: { value: [{ name: 'A' }] } }, narrative: { node: 'narrate', max_chars: 400 }, facts: { count: 'count' } }, input: { context: { packRoot: root, workdir: { runDir: root } } }, outputs: { narrate: { summary: 'Summary <safe>', recommendation: 'Act now' } } };
    const result = await organHtmlReportHandler(context as never);
    expect(result.outcome).toBe('ok');
    const html = readFileSync(join(root, 'bodies/html-report-1/artifacts/out.html'), 'utf8');
    expect(html).toBe('<p>Summary &lt;safe&gt;</p><p>Act now</p><b data-fact="count">3</b><table><tr><td>A</td></tr></table>');
    const bad = await organHtmlReportHandler({ ...context, outputs: { narrate: 'not json' } } as never);
    expect(bad.outcome).toBe('fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
