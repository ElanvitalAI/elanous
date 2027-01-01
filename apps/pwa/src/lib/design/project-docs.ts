// DOCS-HOME-CARDS — the projects of this computer that have documents, for the Design home: the name, how many, the last change and the first
// lines of the first page. A project with documents and no drawing board was shown nowhere.
import type { DaemonClient } from '../daemon-client';

export interface ProjectDocsRow {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly more: boolean;
  readonly changedAt: string;
  /** The document a press opens: the overview, else a README, else the first. */
  readonly first: string;
  readonly preview: readonly string[];
}

type Client = Pick<DaemonClient, 'fetchResponse'>;
const PROJECTS_MOST = 24; // not-policy: more cards than a home page shows
const LINES = 5; // not-policy: a small look at a page
const FIRST = ['docs/00-overview.md', 'README.md', 'docs/README.md'];
const LAST_USED = 'elanous.design.docs.project';

export const rememberDocsProject = (id: string): void => { try { localStorage.setItem(LAST_USED, id); } catch { /* storage is optional */ } };
export const lastDocsProject = (): string | null => { try { return localStorage.getItem(LAST_USED); } catch { return null; } };
export const projectDocsHref = (id: string, path?: string): string => `/design/docs?project=${encodeURIComponent(id)}${path ? `&path=${encodeURIComponent(path)}` : ''}`;

/** The first lines of a page as words. */
export const firstLines = (text: string): readonly string[] => text.replace(/<!--[\s\S]*?-->/gu, '').split('\n')
  .filter((line) => !/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/u.test(line) && !/^\s*```/u.test(line))
  .map((line) => line.replace(/^\s*(?:#+|>|[-*]\s)\s*/u, '').replace(/^\s*\||\|\s*$/gu, '').replace(/\s*\|\s*/gu, ' · ').replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/\*\*|__|`/gu, '').trim())
  .filter(Boolean).slice(0, LINES);

const json = async <T>(client: Client, path: string): Promise<T | null> => {
  try {
    const response = await client.fetchResponse(path);
    return response.ok ? await response.json() as T : null;
  } catch { return null; }
};

export async function loadProjectDocs(client: Client): Promise<readonly ProjectDocsRow[]> {
  const known = (await json<{ projects?: readonly { id: string; name: string; primaryFolder?: string }[] }>(client, '/v1/projects'))?.projects ?? [];
  const rows = await Promise.all(known.filter((one) => one.primaryFolder).slice(-PROJECTS_MOST).map(async (project): Promise<ProjectDocsRow | null> => {
    const at = `/v1/design/docs?project=${encodeURIComponent(project.id)}`;
    const seen = await json<{ files?: readonly { path: string; kind: string; changedAt: string }[]; more?: boolean }>(client, at);
    const files = seen?.files ?? [];
    if (!files.length) return null;
    const written = files.filter((file) => file.kind === 'markdown').map((file) => file.path).sort();
    const page = FIRST.find((path) => written.includes(path)) ?? written.find((path) => path.startsWith('docs/')) ?? written[0];
    const text = page ? (await json<{ text?: string }>(client, `${at}&path=${encodeURIComponent(page)}`))?.text ?? '' : '';
    return { id: project.id, name: project.name, count: files.length, more: seen?.more === true, changedAt: files.reduce((last, file) => (file.changedAt > last ? file.changedAt : last), ''),
      first: page ?? files[0]!.path, preview: firstLines(text) };
  }));
  return rows.filter((row): row is ProjectDocsRow => row !== null).sort((a, b) => b.changedAt.localeCompare(a.changedAt));
}
