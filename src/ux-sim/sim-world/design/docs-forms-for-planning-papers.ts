import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newDocument } from '../../../design/docs/doc-new.js';
import { listDocForms } from '../../../design/docs/doc-forms.js';
import { readRefs } from '../../../design/docs/doc-refs.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-FORMS-FOR-PLANNING-PAPERS',
  title: 'Document forms are localized, overridable, and discoverable',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('docs.forms', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    mkdirSync(join(folder, 'docs', '_forms'), { recursive: true });
    writeFileSync(join(folder, 'docs', '_forms', 'ux-requirements.md'), '# UX 요구서 (프로젝트 양식)\n\n## 사용자와 목표\n\n## 시나리오\n\n### SCR-custom 예시\n\n사용자는 예약합니다.\n');
    writeFileSync(join(folder, 'docs', '_forms', 'ux-requirements.txt'), '무시할 양식');
    const made = await newDocument(folder, 'ux', '사용자 경험', 'ko');
    check('Korean UX form is created', made.ok && made.path, 'docs/사용자 경험.md');
    check('project form wins and keeps Korean headings', made.ok && readFileSync(join(folder, made.path), 'utf8'), '# UX 요구서 (프로젝트 양식)\n\n## 사용자와 목표\n\n## 시나리오\n\n### SCR-custom 예시\n\n사용자는 예약합니다.\n');
    check('readRefs finds the example SCR id', (await readRefs(folder)).ids.some((id) => id.id === 'SCR-custom' && id.defined.length > 0), true);
    const forms = await listDocForms(folder);
    check('forms are discoverable in both languages with override', forms.forms.filter((form) => form.name === 'ux-requirements').map((form) => [form.language, form.source]), [['ko', 'project'], ['en', 'project']]);
    check('non-markdown project form is ignored with one sentence', forms.ignored, ['Ignored form docs/_forms/ux-requirements.txt: forms must be Markdown.']);
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
