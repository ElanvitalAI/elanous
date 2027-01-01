import { readProject } from './project.js';

export interface ProjectApp { readonly folder: string; readonly kind: string; readonly needs: readonly string[]; readonly values: readonly string[] }
export interface Project { readonly apps: Record<string, ProjectApp>; readonly order?: readonly string[] }
export type ProjectVersions = Readonly<Record<string, string | null>>;

/** The host must resolve only after the requested version is serving and healthy. */
export interface ProjectHost {
  current(app: string): Promise<string | null>;
  start(app: string, definition: ProjectApp): Promise<void>;
  healthy(app: string): Promise<void>;
  stop(app: string): Promise<void>;
  publish(app: string, definition: ProjectApp): Promise<string>;
  restore(app: string, version: string | null): Promise<void>;
  isPutAway(app: string): Promise<boolean>;
}

/** Validate the explicit order as well as the dependency graph before touching the host. */
export function projectOrder(project: Project): string[] {
  const names = Object.keys(project.apps);
  const order = project.order ? [...project.order] : [];
  if (!project.order) {
    const visited = new Set<string>();
    const active = new Set<string>();
    const visit = (name: string) => {
      if (active.has(name)) throw new Error(`Expected acyclic dependencies; observed cycle at ${name}`);
      if (visited.has(name)) return;
      const app = project.apps[name];
      if (!app) throw new Error(`Expected existing dependency; observed ${name}`);
      active.add(name);
      for (const dep of app.needs) visit(dep);
      active.delete(name); visited.add(name); order.push(name);
    };
    for (const name of names) visit(name);
  }
  if (order.length !== names.length || new Set(order).size !== names.length || order.some(name => !Object.hasOwn(project.apps, name)))
    throw new Error(`Expected each project app once in order; observed ${JSON.stringify(order)}`);
  const seen = new Set<string>();
  for (const name of order) {
    for (const dep of project.apps[name]!.needs) if (!seen.has(dep))
      throw new Error(`Expected ${dep} before ${name}; observed ${JSON.stringify(order)}`);
    seen.add(name);
  }
  return order;
}

export function loadProject(root: string): Project {
  return readProject(root) as Project;
}

export async function projectUp(project: Project, host: ProjectHost): Promise<void> {
  for (const name of projectOrder(project)) {
    await host.start(name, project.apps[name]!);
    await host.healthy(name);
  }
}

export async function projectDown(project: Project, host: ProjectHost): Promise<void> {
  for (const name of projectOrder(project).reverse()) await host.stop(name);
}

/** Compensation includes the failing app: a host can fail after changing its pointer. */
export async function moveProject(order: readonly string[], before: ProjectVersions, move: (name: string) => Promise<void>, host: ProjectHost): Promise<void> {
  const attempted: string[] = [];
  try {
    for (const name of order) { attempted.push(name); await move(name); await host.healthy(name); }
  } catch (error) {
    const failures: string[] = [];
    for (const name of attempted.reverse()) {
      try { await host.restore(name, before[name] ?? null); }
      catch (restoreError) { failures.push(`${name}: ${String(restoreError)}`); }
    }
    throw new Error(`Expected all project apps moved; observed ${String(error)}; ${failures.length ? `project may be partly changed; restore failures: ${failures.join('; ')}` : 'previous versions restored'}`);
  }
}

export async function snapshotProject(order: readonly string[], host: ProjectHost): Promise<Record<string, string | null>> {
  const versions: Record<string, string | null> = Object.create(null);
  for (const name of order) versions[name] = await host.current(name);
  return versions;
}
