// A made-up booking project: the document set of the DOCS scenes, and the page's own door to it.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DocsClient } from '../../../../apps/pwa/src/lib/design/design-docs-client.js';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';

const box = (text: string, ref?: string) => ({ type: 'text', text, ...(ref ? { customData: { ref } } : {}) });

export const SET: Readonly<Record<string, string>> = {
  'docs/01-requirements.md': '# 요구사항\n\n## REQ-3 예약\n손님이 휴대폰으로 예약합니다.\n',
  'docs/02-ux.md': '# 화면\n\n## SCR-book 시간 고르기\nREQ-3 을 위한 화면.\n',
  'docs/ux-flow.excalidraw': JSON.stringify({ type: 'excalidraw', elements: [box('REQ-3 시간 고르기'), box('첫 화면')] }),
  'docs/03-frontend.md': '# 프런트\n\nSCR-book 은 API-book 을 부릅니다.\n',
  'docs/04-backend.md': '# 백엔드\n\n| API | 하는 일 |\n|---|---|\n| API-book | 예약을 받는다 |\n\n```sh\ncurl API-shellonly REQ-99\n```\n',
  'docs/sequence.mmd': 'sequenceDiagram\n  participant App\n  participant API-book\n  App->>API-book: REQ-3 예약\n',
  'docs/05-data.md': '# 데이터\n\n## TBL-booking\nREQ-3 의 예약 한 건. SVC-ghost 에 둡니다.\n',
  'docs/06-runs.md': '# 돌아가는 곳\n\n## SVC-api\nAPI-book 이 도는 곳.\n',
  'docs/07-deploy.md': '# 배포\n\nSVC-api 를 올립니다.\n',
};

export function madeUp(folder: string, files: Readonly<Record<string, string>> = SET): DocsClient & { readonly put: (path: string, text: string) => void } {
  const put = (path: string, text: string) => { mkdirSync(join(folder, path, '..'), { recursive: true }); writeFileSync(join(folder, path), text); };
  mkdirSync(folder, { recursive: true });
  for (const [path, text] of Object.entries(files)) put(path, text);
  return { put, fetchResponse: async (path, init) =>
    handleDesignDocs(new Request(`http://pc${path}`, init), { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), projectFolder: () => null }) };
}
