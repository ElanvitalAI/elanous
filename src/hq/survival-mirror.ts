// HQ-MOVE-TOOLING-FIXES — canonical survival backup tier ordering, standby trigger tools mirror sync, and trigger parity verification.
//
// ① `full` runs tier 2 (graph-trigger-registry.db · schedules · trigger tools) BEFORE tier 1 + apply_mirror so the
//   standby mirror never lags one t2 cycle behind HQ (e.g., 49 vs 122 trigger rows). Even when t1 content hash is
//   unchanged after t2 updated, apply_mirror re-applies to refresh the mirror's t2 base.
// ② Standby trigger tools sync includes missing seat-state tools referenced by triggers while strictly excluding
//   HQ-only / destructive scripts (`hq-survival-backup.sh`, `rail-*`, `cloud-golden-image*`, `image-bake*`) and secrets.
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, normalize, relative, resolve } from 'node:path';

export type SurvivalTier = 't1' | 't2';

export interface SurvivalFullPlan {
  readonly order: readonly [SurvivalTier, SurvivalTier];
  readonly forceApplyMirrorOnSameT1: boolean;
}

/** Canonical `hq-survival-backup full` execution order: t2 first so t1's apply_mirror always overlays fresh t2. */
export function planSurvivalFullOrder(): SurvivalFullPlan {
  return {
    order: ['t2', 't1'],
    forceApplyMirrorOnSameT1: true,
  };
}

const forbiddenToolBasenamePatterns: readonly RegExp[] = [
  /^hq-survival-backup\.sh$/iu,
  /^rail-/iu,
  /^cloud-golden-image/iu,
  /^image-bake/iu,
  /^auth\.json/iu,
  /(?:token|secret|credential|password)/iu,
  /\.(?:key|pem|p8|env|log|sqlite|db|lock|sock)$/iu,
];

/** True when a relative seat-state path must NEVER be synced to a standby host (HQ-only or secret). Pure. */
export function isForbiddenStandbyToolPath(relPath: string): boolean {
  const cleaned = normalize(relPath).replace(/^\/+/u, '');
  if (!cleaned || cleaned.startsWith('..') || cleaned.includes('/../')) return true;
  const parts = cleaned.split('/');
  if (parts.some((p) => p === '.git' || p === 'node_modules' || p.startsWith('worktree'))) return true;
  const name = basename(cleaned);
  return forbiddenToolBasenamePatterns.some((re) => re.test(name) || re.test(cleaned));
}

/** Extract relative `seat-state/<path>` tool references from trigger YAML/command payloads. Pure. */
export function extractSeatStateToolRefs(payloads: readonly string[]): string[] {
  const found = new Set<string>();
  const refRe = /seat-state\/([A-Za-z0-9._/-]+\.[A-Za-z0-9_-]+)/gu;
  for (const text of payloads) {
    let m: RegExpExecArray | null;
    refRe.lastIndex = 0;
    while ((m = refRe.exec(text)) !== null) {
      const rel = normalize(m[1]!).replace(/^\/+/u, '');
      if (rel && !rel.startsWith('..')) found.add(rel);
    }
  }
  return [...found].sort();
}

export interface StandbyToolsSyncPlan {
  readonly include: readonly string[];
  readonly excluded: readonly string[];
  readonly alreadyPresent: readonly string[];
  readonly missing: readonly string[];
}

/** Compute which trigger-referenced seat-state tools to sync into the standby mirror (additive, excluding HQ-only/secrets). Pure. */
export function planStandbyTriggerToolsSync(opts: {
  readonly referencedRelPaths: readonly string[];
  readonly existingOnStandby?: readonly string[];
}): StandbyToolsSyncPlan {
  const existingSet = new Set((opts.existingOnStandby ?? []).map((p) => normalize(p).replace(/^\/+/u, '')));
  const include: string[] = [];
  const excluded: string[] = [];
  const alreadyPresent: string[] = [];
  const missing: string[] = [];

  for (const raw of [...new Set(opts.referencedRelPaths.map((p) => normalize(p).replace(/^\/+/u, '')))].sort()) {
    if (isForbiddenStandbyToolPath(raw)) {
      excluded.push(raw);
      continue;
    }
    include.push(raw);
    if (existingSet.has(raw)) alreadyPresent.push(raw);
    else missing.push(raw);
  }
  return { include, excluded, alreadyPresent, missing };
}

export interface StandbyToolsSyncResult {
  readonly synced: readonly string[];
  readonly backedUp: readonly string[];
  readonly skippedMissingSource: readonly string[];
  readonly excluded: readonly string[];
}

/** Additive copy of safe trigger tools from HQ seat-state to standby seat-state (with backup on overwrite, 0 deletes). */
export function syncStandbyTriggerTools(opts: {
  readonly sourceSeatStateDir: string;
  readonly targetSeatStateDir: string;
  readonly referencedRelPaths: readonly string[];
  readonly backupSuffix?: string;
}): StandbyToolsSyncResult {
  const srcRoot = resolve(opts.sourceSeatStateDir);
  const dstRoot = resolve(opts.targetSeatStateDir);
  const backupSuffix = opts.backupSuffix ?? '.pre-hqmove';
  const plan = planStandbyTriggerToolsSync({ referencedRelPaths: opts.referencedRelPaths });
  const synced: string[] = [];
  const backedUp: string[] = [];
  const skippedMissingSource: string[] = [];

  for (const rel of plan.include) {
    const src = resolve(srcRoot, rel);
    const dst = resolve(dstRoot, rel);
    const srcRel = relative(srcRoot, src);
    const dstRel = relative(dstRoot, dst);
    if (srcRel.startsWith('..') || dstRel.startsWith('..')) continue;
    if (!existsSync(src) || !statSync(src).isFile()) {
      skippedMissingSource.push(rel);
      continue;
    }
    mkdirSync(dirname(dst), { recursive: true });
    if (existsSync(dst)) {
      const same = readFileSync(src).equals(readFileSync(dst));
      if (!same) {
        copyFileSync(dst, `${dst}${backupSuffix}`);
        backedUp.push(rel);
      }
    }
    copyFileSync(src, dst);
    synced.push(rel);
  }
  return { synced, backedUp, skippedMissingSource, excluded: plan.excluded };
}

export interface TriggerRegistryCounts {
  readonly total: number;
  readonly live: number;
  readonly tableName: string;
}

export interface MirrorTriggerParityResult {
  readonly ok: boolean;
  readonly hqTotal: number;
  readonly mirrorTotal: number;
  readonly hqLive: number;
  readonly mirrorLive: number;
  readonly reason?: string;
}

function readTriggerRegistryCounts(dbPath: string): TriggerRegistryCounts {
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = db.query(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('graph_triggers', 'triggers')`).all() as Array<{ name: string }>;
    const tableName = tables[0]?.name;
    if (!tableName) throw new Error(`no trigger table in ${dbPath}`);
    const cols = (db.query(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map((c) => c.name);
    const total = (db.query(`SELECT COUNT(*) AS n FROM ${tableName}`).get() as { n: number }).n;
    let live = total;
    if (cols.includes('mode')) {
      live = (db.query(`SELECT COUNT(*) AS n FROM ${tableName} WHERE mode = 'live'`).get() as { n: number }).n;
    } else if (cols.includes('enabled')) {
      live = (db.query(`SELECT COUNT(*) AS n FROM ${tableName} WHERE enabled = 1`).get() as { n: number }).n;
    }
    return { total, live, tableName };
  } finally {
    db.close();
  }
}

/** Verify that mirror graph-trigger-registry.db has identical row counts (total & live) to HQ. Read-only. */
export function verifyMirrorTriggerParity(hqDbPath: string, mirrorDbPath: string): MirrorTriggerParityResult {
  if (!existsSync(hqDbPath)) {
    return { ok: false, hqTotal: 0, mirrorTotal: 0, hqLive: 0, mirrorLive: 0, reason: `missing HQ db: ${hqDbPath}` };
  }
  if (!existsSync(mirrorDbPath)) {
    return { ok: false, hqTotal: 0, mirrorTotal: 0, hqLive: 0, mirrorLive: 0, reason: `missing mirror db: ${mirrorDbPath}` };
  }
  try {
    const hq = readTriggerRegistryCounts(hqDbPath);
    const mirror = readTriggerRegistryCounts(mirrorDbPath);
    const ok = hq.total > 0 && hq.total === mirror.total && hq.live === mirror.live;
    return {
      ok,
      hqTotal: hq.total,
      mirrorTotal: mirror.total,
      hqLive: hq.live,
      mirrorLive: mirror.live,
      ...(!ok ? { reason: `trigger row mismatch: mirror=${mirror.total}(live=${mirror.live}) vs hq=${hq.total}(live=${hq.live})` } : {}),
    };
  } catch (e) {
    return {
      ok: false,
      hqTotal: 0,
      mirrorTotal: 0,
      hqLive: 0,
      mirrorLive: 0,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}
