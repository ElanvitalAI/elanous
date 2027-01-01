import { moveProject, projectOrder, snapshotProject, type Project, type ProjectHost, type ProjectVersions } from '../../app-run/project-run.js';

export interface ProjectVersion { readonly id: string; readonly apps: ProjectVersions }
export interface ProjectVersionStore {
  /** Persist the previous and new project versions together, or throw without changing history. */
  record(previous: ProjectVersions, next: ProjectVersions): Promise<ProjectVersion>;
  previous(): Promise<ProjectVersion | undefined>;
}
export interface ProjectPublishDependencies {
  readonly host: ProjectHost;
  readonly versions: ProjectVersionStore;
  readonly confirm: (question: string) => Promise<boolean>;
}

/** One approval for the whole project; a separate approval is required for omissions. */
export async function publishProject(project: Project, deps: ProjectPublishDependencies): Promise<ProjectVersion | undefined> {
  const order = projectOrder(project);
  if (!await deps.confirm(`Publish project apps: ${order.join(', ')}?`)) return undefined;
  const away: string[] = [];
  for (const name of order) if (await deps.host.isPutAway(name)) away.push(name);
  if (away.length && !await deps.confirm(`Put away: ${away.join(', ')}. Publish the remaining apps only?`)) return undefined;
  const selected = order.filter(name => !away.includes(name));
  const before = await snapshotProject(order, deps.host);
  const next: Record<string, string | null> = { ...before };
  await moveProject(selected, before, async name => { next[name] = await deps.host.publish(name, project.apps[name]!); }, deps.host);
  try { return await deps.versions.record(before, next); }
  catch (error) {
    const failures: string[] = [];
    for (const name of [...selected].reverse()) {
      try { await deps.host.restore(name, before[name] ?? null); } catch (e) { failures.push(`${name}: ${String(e)}`); }
    }
    throw new Error(`Expected project version recorded; observed ${String(error)}; ${failures.length ? `project may be partly published; restore failures: ${failures.join('; ')}` : 'previous versions restored'}`);
  }
}
