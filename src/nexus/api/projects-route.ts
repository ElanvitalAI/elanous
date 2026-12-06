// Project listing, creation, and the root-confined remote folder picker.
import { isAbsolute, join, dirname, relative } from "node:path";
import { homedir } from "node:os";
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createProject, listProjects } from "../../project/project-store.js";
import {
  checkFolderName,
  parseDesktopNewProjectPolicy,
  type DesktopNewProjectPolicy,
} from "../../maturity/desktop-new-project.js";
import { debug } from "../../debug/log.js";
import { jsonResponse } from "./json-response.js";

export function handleProjectsGet(): Response {
  return jsonResponse({ projects: listProjects() });
}

function isWithinRoot(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** realpath-resolved folder-root allow-list; a missing root grants nothing. */
function resolveFolderRoots(roots: string[]): string[] {
  const allowed: string[] = [];
  for (const root of roots) {
    try {
      allowed.push(realpathSync(root));
    } catch {
      /* a missing root grants nothing */
    }
  }
  return allowed;
}

/** Outcome of the folder-root allow-list check shared by the picker and project creation. */
type FolderRootResolution =
  | { ok: true; path: string }
  | {
      ok: false;
      error: "folder_unavailable" | "outside_allowed_roots";
      status: 404 | 403;
    };

/**
 * Resolves a folder path against the allow-listed roots with realpath first,
 * so `..` segments and symlinks cannot escape the roots. A path that cannot
 * be resolved is unavailable (404); a resolved path outside every root is
 * refused (403).
 */
function resolveWithinFolderRoots(
  requested: string,
  allowed: string[],
): FolderRootResolution {
  let path: string;
  try {
    path = realpathSync(requested);
  } catch {
    return { ok: false, error: "folder_unavailable", status: 404 };
  }
  if (!allowed.some((root) => isWithinRoot(path, root))) {
    return { ok: false, error: "outside_allowed_roots", status: 403 };
  }
  return { ok: true, path };
}

/**
 * Remote folder picker: lists sub-folders under an allow-listed root only.
 * Every path is resolved with realpath first, so `..` segments and symlinks cannot escape the roots;
 * dot-folders are hidden and symlinked entries that point outside the roots are not listed.
 */
export function handleProjectFoldersGet(
  req: Request,
  roots: string[] = [homedir()],
): Response {
  const allowed = resolveFolderRoots(roots);
  if (allowed.length === 0)
    return jsonResponse({ error: "folder_unavailable" }, 404);
  const requested = new URL(req.url).searchParams.get("path") ?? allowed[0]!;
  if (!isAbsolute(requested) || requested.includes("\0"))
    return jsonResponse({ error: "invalid_folder" }, 400);
  const resolved = resolveWithinFolderRoots(requested, allowed);
  if (!resolved.ok) {
    if (resolved.status === 403)
      debug.log("nexus.projects", "folders-refused", {
        reason: "outside-roots",
      });
    else
      debug.log("nexus.projects", "folders-unavailable", { reason: "missing" });
    return jsonResponse({ error: resolved.error }, resolved.status);
  }
  const path = resolved.path;
  try {
    if (!statSync(path).isDirectory())
      return jsonResponse({ error: "not_directory" }, 400);
    const folders = readdirSync(path, { withFileTypes: true })
      .filter((entry) => {
        if (entry.name.startsWith(".")) return false;
        if (entry.isDirectory()) return true;
        if (!entry.isSymbolicLink()) return false;
        try {
          const target = realpathSync(join(path, entry.name));
          return (
            statSync(target).isDirectory() &&
            allowed.some((root) => isWithinRoot(target, root))
          );
        } catch {
          return false;
        }
      })
      .map((entry) => ({ name: entry.name, path: join(path, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const atRoot = allowed.includes(path);
    return jsonResponse({
      path,
      parent: atRoot ? null : dirname(path),
      folders,
    });
  } catch {
    return jsonResponse({ error: "folder_unavailable" }, 404);
  }
}

/**
 * Project creation. A `primaryFolder`, when given, must pass the same
 * projectFolderRoots allow-list as the remote folder picker: realpath first,
 * so `..` segments and symlinks cannot persist a folder outside the roots.
 */
export async function handleProjectsPost(
  req: Request,
  roots: string[] = [homedir()],
): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "invalid_name" }, 400);
  }
  const { name, primaryFolder, newFolder } = body as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.length > 80) {
    return jsonResponse({ error: "invalid_name" }, 400);
  }
  if (newFolder !== undefined) {
    if (newFolder !== true || primaryFolder !== undefined)
      return jsonResponse({ error: "invalid_new_folder" }, 400);
    return createProjectWithNewFolder(name, roots, newProjectPolicy());
  }
  if (
    primaryFolder !== undefined &&
    (typeof primaryFolder !== "string" || !isAbsolute(primaryFolder))
  ) {
    return jsonResponse({ error: "invalid_primary_folder" }, 400);
  }
  if (typeof primaryFolder === "string") {
    const allowed = resolveFolderRoots(roots);
    if (allowed.length === 0)
      return jsonResponse({ error: "folder_unavailable" }, 404);
    const resolved = resolveWithinFolderRoots(primaryFolder, allowed);
    if (!resolved.ok) {
      if (resolved.status === 403)
        debug.log("nexus.projects", "post-primary-folder-refused", {
          reason: "outside-roots",
        });
      else
        debug.log("nexus.projects", "post-primary-folder-unavailable", {
          reason: "missing",
        });
      return jsonResponse({ error: resolved.error }, resolved.status);
    }
  }
  // DESKTOP-NEW-PROJECT — the same folder (by its real path: a symlink or a trailing slash too) = the same project.
  if (typeof primaryFolder === "string") {
    const existing = projectForRealFolder(primaryFolder);
    if (existing) return jsonResponse({ project: existing, created: false }, 200);
  }
  return jsonResponse(
    {
      project: createProject({
        name,
        ...(primaryFolder !== undefined ? { primaryFolder } : {}),
      }),
      created: true,
    },
    201,
  );
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The registered project whose folder resolves to the same real folder, or null. */
function projectForRealFolder(folder: string) {
  const real = realOrNull(folder);
  if (!real) return null;
  return (
    listProjects().find(
      (p) => typeof p.primaryFolder === "string" && realOrNull(p.primaryFolder) === real,
    ) ?? null
  );
}

/** graphs/policies/desktop-new-project.yaml — read when a folder is made (a malformed pack names its field). */
export const DESKTOP_NEW_PROJECT_POLICY = fileURLToPath(
  new URL("../../../graphs/policies/desktop-new-project.yaml", import.meta.url),
);
let newProjectPolicyOverride: DesktopNewProjectPolicy | null = null;
/** Tests / sim scenes hand their own policy (null = the pack on disk). */
export function setNewProjectPolicyForTest(
  policy: DesktopNewProjectPolicy | null,
): void {
  newProjectPolicyOverride = policy;
}
function newProjectPolicy(): DesktopNewProjectPolicy {
  return (
    newProjectPolicyOverride ??
    parseDesktopNewProjectPolicy(
      parse(readFileSync(DESKTOP_NEW_PROJECT_POLICY, "utf8")),
    )
  );
}

/**
 * DESKTOP-NEW-PROJECT (§5g) — «+ New project» with only a name: the daemon makes `<first root>/<policy parent>/<name>` and
 * registers it as the project's folder. The parent is made when missing and must resolve (realpath) inside the roots; the
 * project folder itself must not exist yet — an existing one is answered 409 `folder_exists` with its path, so the page
 * offers «Open it» instead of silently adopting someone's folder.
 */
function createProjectWithNewFolder(
  typed: string,
  roots: string[],
  policy: DesktopNewProjectPolicy,
): Response {
  const checked = checkFolderName(typed, policy);
  if (!checked.ok) return jsonResponse({ error: "invalid_name" }, 400);
  const allowed = resolveFolderRoots(roots);
  if (allowed.length === 0)
    return jsonResponse({ error: "folder_unavailable" }, 404);
  // Walk the parent one level at a time from the root: each existing step must resolve (realpath) inside the roots
  // BEFORE anything is made under it, so a symlinked step can never make a folder outside the roots.
  let parentPath = allowed[0]!;
  for (const step of policy.parent.split("/")) {
    const next = join(parentPath, step);
    try {
      mkdirSync(next, { mode: 0o755 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        debug.log("nexus.projects", "new-folder-unavailable", { reason: "parent" });
        return jsonResponse({ error: "folder_unavailable" }, 404);
      }
    }
    const resolved = resolveWithinFolderRoots(next, allowed);
    if (!resolved.ok) {
      debug.log("nexus.projects", "new-folder-refused", { reason: resolved.error });
      return jsonResponse({ error: resolved.error }, resolved.status);
    }
    parentPath = resolved.path;
  }
  const folder = join(parentPath, checked.name);
  try {
    mkdirSync(folder, { mode: 0o755 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      debug.log("nexus.projects", "new-folder-exists", {});
      return jsonResponse({ error: "folder_exists", path: folder }, 409);
    }
    debug.log("nexus.projects", "new-folder-unavailable", { reason: "mkdir" });
    return jsonResponse({ error: "folder_unavailable" }, 404);
  }
  debug.log("nexus.projects", "new-folder-created", {});
  return jsonResponse(
    {
      project: createProject({ name: checked.name, primaryFolder: folder }),
      created: true,
    },
    201,
  );
}
