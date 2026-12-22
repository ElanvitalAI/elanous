/** The picture route of a relay surface, or null when the policy value is not a plain /v1 path. Kept free of imports: the desktop's
 *  studio-mcp bundle calls it on the student's PC, where policy.ts (catalog files read at load) is left out. */
export function surfaceImagePath(value: unknown): string | null {
  const path = typeof value === 'string' ? value.trim() : '';
  return /^v1\/[a-z][a-z0-9/_-]{0,60}$/.test(path) ? path : null;
}
