import { moveProject, projectOrder, snapshotProject, type Project, type ProjectHost } from '../../app-run/project-run.js';
import type { ProjectVersion, ProjectVersionStore } from './project-publish.js';

export async function rollbackProject(project: Project, host: ProjectHost, versions: ProjectVersionStore): Promise<ProjectVersion> {
  const order = projectOrder(project);
  const target = await versions.previous();
  if (!target || order.length === 0 || order.some(name => {
    if (!Object.hasOwn(target.apps, name)) return true;
    const version = target.apps[name];
    return version !== null && (typeof version !== 'string' || !version.trim());
  }))
    throw new Error('Expected a previous project version naming every app with a valid version; observed none, incomplete, or invalid version');
  const before = await snapshotProject(order, host);
  await moveProject(order, before, name => host.restore(name, target.apps[name]!), host);
  try { return await versions.record(before, target.apps); }
  catch (error) {
    const failures: string[] = [];
    for (const name of [...order].reverse()) {
      try { await host.restore(name, before[name] ?? null); } catch (e) { failures.push(`${name}: ${String(e)}`); }
    }
    throw new Error(`Expected project version recorded; observed ${String(error)}; ${failures.length ? `project may be partly restored; restore failures: ${failures.join('; ')}` : 'previous versions restored'}`);
  }
}
