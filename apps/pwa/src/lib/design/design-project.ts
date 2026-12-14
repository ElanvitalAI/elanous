// DESIGN-ELEMENT-MENU-COMPONENT — which project the Design screens read and write.
// The page's own address carries it (`?project=<id>`, the rule the desktop uses for Files and for the browser element
// menu's «Save Component» / «Screenshot» · apps/desktop/src/features/browser/shown-project.ts). Every Design call to
// /v1/design/boards and every Design link keeps it, so what the desktop saved is what the Design home lists.
// No `?project=` → the daemon's default Design repository (unchanged).

/** `?project=<id>` of the page address · null outside a browser page or when absent. */
export function pageProjectId(): string | null {
  try {
    const search = (globalThis as { location?: { search?: string } }).location?.search;
    return search ? new URLSearchParams(search).get('project') || null : null;
  } catch {
    return null;
  }
}

/** `path` with `project=<id>` added (as-is when there is no project). */
export function withProject(path: string, project: string | null = pageProjectId()): string {
  if (!project) return path;
  return `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(project)}`;
}
