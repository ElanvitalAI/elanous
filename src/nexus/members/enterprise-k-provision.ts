// ENT-K-PROVISION (0.4.18 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §7):
// Idempotent provisioning of an enterprise workshop space:
// - Creates/ensures the enterprise org record (zero price figures; plan catalog key only).
// - Issues workshop signup code(s) bound to the org with usage cap.
// - Seeds verified internal enterprise market plugins (2-3 curated plugins, static-safe only).
// - Renders a 1-page Korean workshop onboarding guide (signup code -> market install -> BYOK -> Desktop app tab -> bucket share).

import type { Database } from 'bun:sqlite';
import { migrateOrgLedger } from './org-ledger.js';
import { createHash } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';

export interface EnterpriseSeedPluginSpec {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly license: string;
  readonly securityScan: 'safe' | 'blocked';
  readonly summary: string;
}

export interface EnterpriseWorkshopProvisionInput {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly orgDisplayName: string;
  readonly planKey: string;
  readonly trialEndsAtIso: string;
  readonly quotaBytes: number;
  readonly signupCode: string;
  readonly signupMaxUses: number;
  readonly seedPlugins: readonly EnterpriseSeedPluginSpec[];
  readonly workspaceUrl: string;
  readonly nowIso: string;
}

export interface EnterpriseProvisionReceipt {
  readonly schemaVersion: 'enterprise-workshop-provision@1';
  readonly orgId: string;
  readonly orgSlug: string;
  readonly orgCreated: boolean;
  readonly signupCode: string;
  readonly signupCodeCreated: boolean;
  readonly signupMaxUses: number;
  readonly seededPluginIds: readonly string[];
  readonly totalListedPlugins: number;
  readonly guideMarkdown: string;
  readonly digestSha256: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9-]{3,47}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/;

export function ensureEnterpriseProvisionSchema(db: Database): void {
  migrateOrgLedger(db);
  // Seed metadata has no artifact digest or storage key. The signed index serves uploaded artifacts.
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_workshop_seed_plugins (
      org_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      title TEXT NOT NULL,
      version TEXT NOT NULL,
      license TEXT NOT NULL,
      visibility TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      listed_at TEXT NOT NULL,
      PRIMARY KEY (org_id, item_id)
    );
  `);
}

export function renderEnterpriseWorkshopGuide(opts: {
  readonly orgDisplayName: string;
  readonly workspaceUrl: string;
  readonly signupCode: string;
  readonly seedPlugins: readonly EnterpriseSeedPluginSpec[];
}): string {
  const pluginBullets = opts.seedPlugins
    .map((p, idx) => `${idx + 1}. **${p.title}** (\`${p.id}\` v${p.version} · ${p.license}) — ${p.summary}`)
    .join('\n');

  return [
    `# ${opts.orgDisplayName} — Elanous 기업 공간 실습 안내 (1-Page Guide)`,
    '',
    '## 1. 기업 코드 가입 및 소속 동의',
    `- 접속 주소: \`${opts.workspaceUrl}/signup?code=${opts.signupCode}\``,
    `- 가입 코드: \`${opts.signupCode}\` (코드 가입 화면에서 기업 소속 및 개인정보 열람 범위(이름·이메일·소속일) 동의 후 합류)`,
    '',
    '## 2. 내 프로필 BYOK 키 등록',
    '- 우측 상단 **내 프로필 → AI 키 설정**에서 본인 API 키를 등록합니다.',
    '- 키는 회원 본인 금고에만 보관되며, 기업 마켓 앱 번들에는 키가 포함되지 않습니다.',
    '',
    '## 3. 기업 내부 마켓 시드 앱 1-클릭 설치',
    pluginBullets,
    '',
    '## 4. 데스크톱 앱 탭 실습 흐름',
    '1. Elanous Desktop에서 기업 마켓 앱을 엽니다(권한 동의 카드 확인).',
    '2. 프로젝트 폴더에서 이미지를 끌어 놓아 편집 → 미리보기/3D 확인.',
    '3. 결과를 프로젝트 폴더에 저장하고 기업 공유 버킷에 업로드합니다.',
    '',
    '## 5. 데이터 소유 및 보안 안내',
    '- 기업 공유 버킷 파일은 기업 공간에 귀속되며, 개인 앱·개인 파일은 본인 계정에 보존됩니다.',
    '- 퇴사·소속 해제 시 기업 버킷·내부 앱 접근만 즉시 차단됩니다.',
    '',
  ].join('\n');
}

export function provisionEnterpriseWorkshopSpace(
  db: Database,
  input: EnterpriseWorkshopProvisionInput,
): EnterpriseProvisionReceipt {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new Error(`invalid orgSlug: ${input.orgSlug}`);
  }
  if (!CODE_RE.test(input.signupCode)) {
    throw new Error(`invalid signupCode: ${input.signupCode}`);
  }
  if (!Number.isInteger(input.signupMaxUses) || input.signupMaxUses < 1) {
    throw new Error('signupMaxUses must be a positive integer');
  }
  if (!Number.isInteger(input.quotaBytes) || input.quotaBytes < 1) {
    throw new Error('quotaBytes must be a positive integer');
  }
  if (input.seedPlugins.length < 2) {
    throw new Error('at least 2 verified seed plugins are required for workshop provisioning');
  }

  for (const plugin of input.seedPlugins) {
    if (!SLUG_RE.test(plugin.id) || !SEMVER_RE.test(plugin.version)) {
      throw new Error(`invalid seed plugin spec: ${plugin.id}@${plugin.version}`);
    }
    if (plugin.securityScan !== 'safe') {
      throw new Error(`seed plugin failed static security scan: ${plugin.id}`);
    }
    if (redactSecretText(plugin.summary) !== plugin.summary || redactSecretText(plugin.title) !== plugin.title) {
      throw new Error(`seed plugin metadata contains secret-shaped content: ${plugin.id}`);
    }
  }

  const guideMarkdown = renderEnterpriseWorkshopGuide({
    orgDisplayName: input.orgDisplayName,
    workspaceUrl: input.workspaceUrl,
    signupCode: input.signupCode,
    seedPlugins: input.seedPlugins,
  });

  if (redactSecretText(guideMarkdown) !== guideMarkdown) {
    throw new Error('rendered workshop guide contains secret-shaped text');
  }

  ensureEnterpriseProvisionSchema(db);

  const { orgCreated, signupCodeCreated, seededPluginIds, totalListedPlugins } =
    db.transaction(() => writeWorkshopSpace(db, input)).immediate();

  const payload = {
    schemaVersion: 'enterprise-workshop-provision@1' as const,
    orgId: input.orgId,
    orgSlug: input.orgSlug,
    signupCode: input.signupCode,
    signupMaxUses: input.signupMaxUses,
    totalListedPlugins,
    guideHash: createHash('sha256').update(guideMarkdown).digest('hex'),
  };
  const digestSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return {
    schemaVersion: 'enterprise-workshop-provision@1',
    orgId: input.orgId,
    orgSlug: input.orgSlug,
    orgCreated,
    signupCode: input.signupCode,
    signupCodeCreated,
    signupMaxUses: input.signupMaxUses,
    seededPluginIds,
    totalListedPlugins,
    guideMarkdown,
    digestSha256,
  };
}

function writeWorkshopSpace(db: Database, input: EnterpriseWorkshopProvisionInput) {
  const existingOrg = db.prepare('SELECT id FROM orgs WHERE id = ?').get(input.orgId) as { id: string } | null;
  let orgCreated = false;
  if (!existingOrg) {
    db.prepare(
      "INSERT INTO orgs (id, slug, display_name, plan, trial_ends_at, quota_bytes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)",
    ).run(
      input.orgId,
      input.orgSlug,
      input.orgDisplayName,
      input.planKey,
      input.trialEndsAtIso,
      input.quotaBytes,
      input.nowIso,
      input.nowIso,
    );
    orgCreated = true;
  }

  db.prepare(`
    INSERT OR IGNORE INTO org_bucket_quotas (org_id, max_bytes, max_files, max_file_bytes, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(input.orgId, input.quotaBytes, input.quotaBytes, input.quotaBytes, input.nowIso);

  const existingCode = db
    .prepare('SELECT code, org_id FROM org_signup_codes WHERE code = ? COLLATE NOCASE')
    .get(input.signupCode) as { code: string; org_id: string } | null;
  let signupCodeCreated = false;
  if (existingCode) {
    if (existingCode.org_id !== input.orgId) {
      throw new Error(`signupCode ${input.signupCode} is already bound to another org`);
    }
  } else {
    db.prepare(
      "INSERT INTO org_signup_codes (code, org_id, starts_at, max_uses, created_at, created_by) VALUES (?, ?, ?, ?, ?, '')",
    ).run(input.signupCode, input.orgId, input.nowIso, input.signupMaxUses, input.nowIso);
    signupCodeCreated = true;
  }

  const seededPluginIds: string[] = [];
  for (const plugin of input.seedPlugins) {
    const existingItem = db
      .prepare('SELECT item_id FROM org_workshop_seed_plugins WHERE org_id = ? AND item_id = ?')
      .get(input.orgId, plugin.id) as { item_id: string } | null;
    if (!existingItem) {
      db.prepare(
        'INSERT INTO org_workshop_seed_plugins (org_id, item_id, title, version, license, visibility, status, summary, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        input.orgId,
        plugin.id,
        plugin.title,
        plugin.version,
        plugin.license,
        'internal',
        'listed',
        plugin.summary,
        input.nowIso,
      );
      seededPluginIds.push(plugin.id);
    }
  }

  const totalListedPlugins = (
    db
      .prepare("SELECT COUNT(*) AS c FROM org_workshop_seed_plugins WHERE org_id = ? AND visibility = 'internal' AND status = 'listed'")
      .get(input.orgId) as { c: number }
  ).c;

  return { orgCreated, signupCodeCreated, seededPluginIds, totalListedPlugins };
}
