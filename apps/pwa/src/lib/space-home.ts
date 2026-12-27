// ENT-SPACE-HOME (내부 문서 `ENTERPRISE-SPACE` §3d):
// Pure data model, normalization, storage meter, and trial status helpers for `/space`.
// Zero hardcoded prices or quota limits — limits come strictly from the server plan snapshot.

export type SpaceKind = 'personal' | 'org';
export type OrgStatus = 'active' | 'grace' | 'suspended';
export type OrgRole = 'member' | 'org-admin';

export interface SpaceStorageSummary {
  readonly usedBytes: number;
  readonly limitBytes: number | null;
}

export interface SpaceAppSummary {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly href?: string;
  readonly author?: string;
  readonly kind?: 'web-app' | 'plugin';
  readonly status?: 'live' | 'simulation' | 'draft';
  readonly sharedScope?: 'private' | 'org' | 'link' | 'public';
}

export interface SpaceEntry {
  readonly id: string;
  readonly kind: SpaceKind;
  readonly slug: string;
  readonly displayName: string;
  readonly role?: OrgRole;
  readonly plan?: string;
  readonly status?: OrgStatus;
  readonly trialEndsAt?: string | null;
  readonly storage?: SpaceStorageSummary | null;
  readonly apps: readonly SpaceAppSummary[];
}

export interface SpaceHomeSnapshot {
  readonly spaces: readonly SpaceEntry[];
  readonly defaultSpaceId?: string;
  readonly companySignInRequired?: boolean;
}

export interface StorageMeter {
  readonly percent: number | null;
  readonly level: 'normal' | 'warning' | 'full' | 'unbounded';
  readonly usedLabel: string;
  readonly limitLabel: string | null;
}

export interface TrialBadge {
  readonly label: string;
  readonly tone: 'info' | 'warning' | 'danger';
  readonly detail?: string;
}

// Source: standard binary-prefix byte conversion step (1024 B = 1 KB).
const BYTE_UNIT_STEP = 1024;
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
// Source: standard calendar day length in milliseconds (24 * 60 * 60 * 1000).
const MS_PER_DAY = 86_400_000;
// Source: ENTERPRISE-SPACE.md §3h — alert org admin at 90% storage usage, block new uploads at 100%.
const STORAGE_WARNING_PERCENT = 90;
const STORAGE_FULL_PERCENT = 100;
// Source: ENTERPRISE-SPACE.md §3i — 7-day pre-expiry warning window.
const TRIAL_WARNING_DAYS = 7;

export function formatBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let value = safe;
  let idx = 0;
  while (value >= BYTE_UNIT_STEP && idx < BYTE_UNITS.length - 1) {
    value /= BYTE_UNIT_STEP;
    idx += 1;
  }
  const formatted = idx === 0 ? String(Math.round(value)) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${formatted} ${BYTE_UNITS[idx]}`;
}

export function computeStorageMeter(storage: SpaceStorageSummary | null | undefined): StorageMeter {
  if (!storage || !Number.isFinite(storage.usedBytes)) {
    return { percent: null, level: 'unbounded', usedLabel: formatBytes(0), limitLabel: null };
  }
  const used = Math.max(0, storage.usedBytes);
  const usedLabel = formatBytes(used);
  if (storage.limitBytes === null || !Number.isFinite(storage.limitBytes) || storage.limitBytes <= 0) {
    return { percent: null, level: 'unbounded', usedLabel, limitLabel: null };
  }
  const rawPercent = Math.round((used / storage.limitBytes) * 100);
  const percent = Math.max(0, Math.min(STORAGE_FULL_PERCENT, rawPercent));
  const level = rawPercent >= STORAGE_FULL_PERCENT
    ? 'full'
    : rawPercent >= STORAGE_WARNING_PERCENT
      ? 'warning'
      : 'normal';
  return {
    percent,
    level,
    usedLabel,
    limitLabel: formatBytes(storage.limitBytes),
  };
}

export function computeTrialBadge(
  entry: Pick<SpaceEntry, 'status' | 'trialEndsAt' | 'plan'>,
  nowMs: number = Date.now(),
): TrialBadge | null {
  if (entry.status === 'suspended') {
    return {
      label: 'Space Suspended',
      tone: 'danger',
      detail: 'Contact your organization admin to restore access.',
    };
  }
  if (entry.status === 'grace') {
    return {
      label: 'Read-only Grace',
      tone: 'warning',
      detail: 'Browsing and downloads remain open; new uploads and publishes are paused.',
    };
  }
  if (!entry.trialEndsAt) return null;
  const endMs = Date.parse(entry.trialEndsAt);
  if (!Number.isFinite(endMs)) return null;
  const dateLabel = entry.trialEndsAt.slice(0, 10);
  if (endMs <= nowMs) {
    return {
      label: 'Trial Ended',
      tone: 'warning',
      detail: `Ended ${dateLabel}`,
    };
  }
  const daysLeft = Math.max(1, Math.ceil((endMs - nowMs) / MS_PER_DAY));
  return {
    label: daysLeft === 1 ? 'Free Trial · 1 day left' : `Free Trial · ${daysLeft} days left`,
    tone: daysLeft <= TRIAL_WARNING_DAYS ? 'warning' : 'info',
    detail: `Ends ${dateLabel}`,
  };
}

export function selectActiveSpace(
  spaces: readonly SpaceEntry[],
  selectedId: string | null,
  defaultSpaceId?: string,
): SpaceEntry | null {
  if (spaces.length === 0) return null;
  if (selectedId) {
    const chosen = spaces.find((space) => space.id === selectedId);
    if (chosen) return chosen;
  }
  if (defaultSpaceId) {
    const fallback = spaces.find((space) => space.id === defaultSpaceId);
    if (fallback) return fallback;
  }
  return spaces[0] ?? null;
}

export interface FallbackDaemonAppRow {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly production?: { readonly status?: string; readonly href?: string };
  readonly simulation?: { readonly status?: string; readonly href?: string };
  readonly lifecycle?: { readonly status?: string } | null;
}

export function fallbackPersonalSpaceFromApps(rows: readonly FallbackDaemonAppRow[]): SpaceHomeSnapshot {
  const apps: SpaceAppSummary[] = rows
    .filter((row) => typeof row.slug === 'string' && row.slug.trim().length > 0)
    .map((row) => {
      const live = row.production?.status === 'live' || row.lifecycle?.status === 'live';
      const hasSim = Boolean(row.simulation?.status && row.simulation.status !== 'not-created');
      const href = row.production?.href ?? row.simulation?.href;
      return {
        slug: row.slug,
        name: row.name || row.slug,
        ...(row.description ? { description: row.description } : {}),
        ...(href ? { href } : {}),
        kind: 'web-app' as const,
        status: live ? 'live' : hasSim ? 'simulation' : 'draft',
        sharedScope: 'private' as const,
      };
    });
  return {
    defaultSpaceId: 'personal',
    spaces: [
      {
        id: 'personal',
        kind: 'personal',
        slug: 'personal',
        displayName: 'Personal Space',
        storage: null,
        apps,
      },
    ],
  };
}

export function normalizeSpaceHomeSnapshot(raw: unknown): SpaceHomeSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.spaces)) return null;
  const spaces: SpaceEntry[] = [];
  for (const item of record.spaces) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id.trim()) continue;
    const kind: SpaceKind = row.kind === 'org' ? 'org' : 'personal';
    const slug = typeof row.slug === 'string' && row.slug.trim() ? row.slug : row.id;
    const displayName = typeof row.displayName === 'string' && row.displayName.trim()
      ? row.displayName
      : kind === 'personal'
        ? 'Personal Space'
        : slug;
    const role: OrgRole | undefined = row.role === 'org-admin' ? 'org-admin' : row.role === 'member' ? 'member' : undefined;
    const status: OrgStatus | undefined = row.status === 'active' || row.status === 'grace' || row.status === 'suspended'
      ? row.status
      : undefined;
    const storageRaw = row.storage && typeof row.storage === 'object' && !Array.isArray(row.storage)
      ? row.storage as Record<string, unknown>
      : null;
    const storage: SpaceStorageSummary | null = storageRaw && typeof storageRaw.usedBytes === 'number'
      ? {
          usedBytes: storageRaw.usedBytes,
          limitBytes: typeof storageRaw.limitBytes === 'number' ? storageRaw.limitBytes : null,
        }
      : null;
    const apps: SpaceAppSummary[] = Array.isArray(row.apps)
      ? row.apps.flatMap((appRaw): SpaceAppSummary[] => {
          if (!appRaw || typeof appRaw !== 'object' || Array.isArray(appRaw)) return [];
          const a = appRaw as Record<string, unknown>;
          if (typeof a.slug !== 'string' || !a.slug.trim()) return [];
          return [{
            slug: a.slug,
            name: typeof a.name === 'string' && a.name.trim() ? a.name : a.slug,
            ...(typeof a.description === 'string' ? { description: a.description } : {}),
            ...(typeof a.href === 'string' ? { href: a.href } : {}),
            ...(typeof a.author === 'string' ? { author: a.author } : {}),
            kind: a.kind === 'plugin' ? 'plugin' : 'web-app',
            ...(a.status === 'live' || a.status === 'simulation' || a.status === 'draft' ? { status: a.status } : {}),
            ...(a.sharedScope === 'private' || a.sharedScope === 'org' || a.sharedScope === 'link' || a.sharedScope === 'public'
              ? { sharedScope: a.sharedScope }
              : {}),
          }];
        })
      : [];
    spaces.push({
      id: row.id,
      kind,
      slug,
      displayName,
      ...(role ? { role } : {}),
      ...(typeof row.plan === 'string' ? { plan: row.plan } : {}),
      ...(status ? { status } : {}),
      ...(typeof row.trialEndsAt === 'string' || row.trialEndsAt === null ? { trialEndsAt: row.trialEndsAt } : {}),
      storage,
      apps,
    });
  }
  return {
    spaces,
    ...(typeof record.defaultSpaceId === 'string' ? { defaultSpaceId: record.defaultSpaceId } : {}),
    ...(record.companySignInRequired === true ? { companySignInRequired: true } : {}),
  };
}
