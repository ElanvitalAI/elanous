import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  resolveStaticLeaseCopy, StaticLeaseExpiredError, STATIC_LEASE_COPY_FORMAT,
} from '../../../secret/static-lease-consumer.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = Bun.YAML.parse(readFileSync(new URL(
  '../../worlds/packs/supervisors/SPOT-ZERO-LONG-SECRETS.yaml', import.meta.url,
), 'utf8')) as { fixture: { cacheName: string; cacheFileName: string; leaseId: string } };

/**
 * SPOT-ZERO-LONG-SECRETS — 스팟(단명) 인스턴스가 장기(정적) 비밀을 남기지 않는다는 계약의
 * 소비자 쪽 장면. 회수·만료된 정적 임대의 잔재(메타)가 남아 있으면 resolver 가 «조용한 폴백»
 * 없이 던져야 하고(수리 끄면 RED), 잔재가 정리되면 `null`(키 없음)이어야 한다.
 */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SPOT-ZERO-LONG-SECRETS',
  title: 'A revoked spot lease remnant fails loudly and its cleanup restores the no-lease contract',
  async run({ universeRoot, recorder }) {
    const { cacheName, cacheFileName, leaseId } = fixture;
    const root = join(universeRoot, '.elanous');
    const metaDir = join(root, 'secrets-lease', 'meta');
    const copiesDir = join(root, 'secrets-lease', 'copies');
    const cacheFilePath = join(universeRoot, cacheFileName);
    const now = Date.UTC(2026, 11, 21);
    const deps = {
      roots: [root],
      cacheFilePath,
      now: () => now,
      readFile: (path: string) => readFileSync(path, 'utf8'),
      exists: (path: string) => existsSync(path),
      log: () => {},
    };

    // 1) 수리 전 — 회수된 정적 임대의 잔재(0600 메타, 사본은 이미 소거)가 남아 있으면
    //    resolver 는 «키 없음»으로 접지 않고 revoked 로 던져야 한다.
    mkdirSync(metaDir, { recursive: true, mode: 0o700 });
    mkdirSync(copiesDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(metaDir, `${cacheName}.json`), JSON.stringify({
      format: STATIC_LEASE_COPY_FORMAT, leaseId, kind: 'static', id: 'openrouter',
      cacheName, target: 'spot-instance',
      issuedAt: new Date(now - 86_400_000).toISOString(),
      expiresAt: new Date(now - 3_600_000).toISOString(),
      revokedAt: new Date(now - 1_800_000).toISOString(),
      copyPath: join(copiesDir, cacheName),
    }), { mode: 0o600 });
    let thrown: unknown;
    try { resolveStaticLeaseCopy(cacheName, deps); } catch (error) { thrown = error; }
    if (!(thrown instanceof StaticLeaseExpiredError) || thrown.reason !== 'revoked'
      || thrown.leaseId !== leaseId) {
      return { ok: false, diff: 'A revoked spot-lease remnant did not fail loudly with reason revoked' };
    }

    // 2) 수리 ON/OFF 선택 경로 — OFF 면 잔재가 남아 동일 시뮬이 RED 여야 한다.
    const repair = process.env.ELANOUS_SPOT_ZERO_LONG_SECRETS_REPAIR !== '0';
    if (repair) rmSync(join(metaDir, `${cacheName}.json`));
    let after: ReturnType<typeof resolveStaticLeaseCopy>;
    try {
      after = resolveStaticLeaseCopy(cacheName, deps);
    } catch (error) {
      return {
        ok: false,
        diff: repair
          ? `After remnant cleanup the resolver threw: ${String(error)}`
          : `Repair disabled: revoked spot-lease remnant still present (${String(error)})`,
      };
    }
    if (after !== null) {
      return { ok: false, diff: 'After remnant cleanup the resolver still returned a lease instead of null' };
    }
    recorder.event('spot.long-secrets.zero', { cacheName, leaseId, repair, remnant: 'revoked-then-cleaned' });
    return { ok: true };
  },
}];
