/** The doors of members' published pages exist only on a server that was told their bucket. Everywhere else the addresses answer as before. */
export const PUBLISHED_PAGE_DOOR = /^\/v1\/(?:members\/)?sites(?:\/|$)/;
export const publishedPagesSet = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.MEMBER_SITES_BUCKET?.trim());
