// DESKTOP-SECRET-VAULT — Desktop eln secret injection, masking, member login persistence, and vault sync
// Done-when: Injecting eln secret & member login in a test universe produces masked execution records, persistent retrieval, and synced member vault with original values intact.
// Done-when: Storage read/write failures emit failure records without mutating stored secrets.
// Done-when: Concurrent sync, restart re-read, empty-input rejection, and large-input handling all succeed deterministically.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const PYTHON_DRIVER = `
import concurrent.futures
import json
from pathlib import Path
import sys

repo_root = Path(sys.argv[1])
universe = Path(sys.argv[2])
sys.path.insert(0, str(repo_root))

from desktop.secret_vault import MASK, SecretVault

vault_dir = universe / "desktop-vault"
vault = SecretVault(vault_dir)

raw_secret = "eln-sim-secret-9412"
member_token = "sim-member-token-551"
remote_secret = "remote-sim-secret-882"
large_secret = "L" * (256 * 1024)

inject_res = vault.inject_eln_secret("ELN_VAULT_SECRET", raw_secret, source="eln secret")
login_res = vault.store_member_login("member-sim-1", "pro", member_token, email="sim@elanous.example")
sync_res = vault.sync_member_vault(
    "member-sim-1",
    remote_secrets={"ELN_VAULT_SECRET": "stale-remote-overwrite", "REMOTE_SYNC_KEY": remote_secret},
)

restarted = SecretVault(vault_dir)
restarted_login = restarted.get_member_login("member-sim-1")
restarted_secret = restarted.retrieve_secret("ELN_VAULT_SECRET")
restarted_remote = restarted.retrieve_secret("REMOTE_SYNC_KEY")
restarted_member_vault = restarted.get_member_vault("member-sim-1")

def fail_write(path: Path, data: str) -> None:
    if path.name in ("vault.json", "member_vaults.json"):
        raise OSError("simulated write fault")
    path.write_text(data, encoding="utf-8")

def fail_read(path: Path) -> str:
    if path.name == "vault.json":
        raise OSError("simulated read fault")
    return path.read_text(encoding="utf-8")

def fail_member_vaults_only(path: Path, data: str) -> None:
    if path.name == "member_vaults.json":
        raise OSError("simulated member_vaults write fault")
    path.write_text(data, encoding="utf-8")

wf_vault = SecretVault(vault_dir, write_hook=fail_write)
wf_res = wf_vault.inject_eln_secret("ELN_VAULT_SECRET", "mutated-secret-fail")
partial_wf_vault = SecretVault(vault_dir, write_hook=fail_member_vaults_only)
partial_wf_res = partial_wf_vault.sync_member_vault("member-sim-1", remote_secrets={"SHOULD_ROLLBACK": "rollback-val-999"})
after_partial_new_secret = SecretVault(vault_dir).retrieve_secret("SHOULD_ROLLBACK")
after_partial_member_vault = SecretVault(vault_dir).get_member_vault("member-sim-1")
rf_vault = SecretVault(vault_dir, read_hook=fail_read)
rf_res = rf_vault.sync_member_vault("member-sim-1")
after_fault_secret = SecretVault(vault_dir).retrieve_secret("ELN_VAULT_SECRET")

def sync_worker(i: int):
    return SecretVault(vault_dir).sync_member_vault("member-sim-1", remote_secrets={f"CONC_{i}": f"conc-val-{i}"})

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    conc_results = list(pool.map(sync_worker, range(4)))

after_conc_vault = SecretVault(vault_dir).get_member_vault("member-sim-1")

empty_inject = vault.inject_eln_secret("", "should-reject")
empty_login = vault.store_member_login(" ", "pro", "tok")
empty_sync = vault.sync_member_vault("")

large_res = vault.inject_eln_secret("LARGE_EDGE_KEY", large_secret)
large_retrieved = SecretVault(vault_dir).retrieve_secret("LARGE_EDGE_KEY")

records_raw = (vault_dir / "execution_records.json").read_text(encoding="utf-8")
records = SecretVault(vault_dir).get_execution_records()

print(json.dumps({
    "inject_ok": inject_res.ok,
    "inject_masked": inject_res.masked_value,
    "login_ok": login_res.ok,
    "sync_ok": sync_res.ok,
    "restarted_tier": restarted_login.subscription_tier if restarted_login else None,
    "restarted_token": restarted_login.token if restarted_login else None,
    "restarted_secret": restarted_secret,
    "restarted_remote": restarted_remote,
    "restarted_member_vault": restarted_member_vault,
    "wf_status": wf_res.status,
    "wf_reason": wf_res.reason,
    "partial_wf_status": partial_wf_res.status,
    "partial_wf_reason": partial_wf_res.reason,
    "after_partial_new_secret": after_partial_new_secret,
    "after_partial_member_vault": after_partial_member_vault,
    "rf_status": rf_res.status,
    "rf_reason": rf_res.reason,
    "after_fault_secret": after_fault_secret,
    "conc_statuses": [r.status for r in conc_results],
    "after_conc_keys": sorted(after_conc_vault.keys()),
    "conc_values_intact": all(after_conc_vault.get(f"CONC_{i}") == f"conc-val-{i}" for i in range(4)),
    "empty_statuses": [empty_inject.status, empty_login.status, empty_sync.status],
    "empty_reasons": [empty_inject.reason, empty_login.reason, empty_sync.reason],
    "large_ok": large_res.ok,
    "large_masked": large_res.masked_value,
    "large_matches": large_retrieved == large_secret,
    "raw_secret_leaked": (raw_secret in records_raw) or (member_token in records_raw) or (remote_secret in records_raw) or (large_secret in records_raw),
    "record_count": len(records),
    "records_path": str(vault_dir / "execution_records.json"),
}))
`;

type DriverOutput = {
  inject_ok: boolean;
  inject_masked: string;
  login_ok: boolean;
  sync_ok: boolean;
  restarted_tier: string | null;
  restarted_token: string | null;
  restarted_secret: string | null;
  restarted_remote: string | null;
  restarted_member_vault: Record<string, string>;
  wf_status: string;
  wf_reason: string;
  partial_wf_status: string;
  partial_wf_reason: string;
  after_partial_new_secret: string | null;
  after_partial_member_vault: Record<string, string>;
  rf_status: string;
  rf_reason: string;
  after_fault_secret: string | null;
  conc_statuses: string[];
  after_conc_keys: string[];
  conc_values_intact: boolean;
  empty_statuses: string[];
  empty_reasons: string[];
  large_ok: boolean;
  large_masked: string;
  large_matches: boolean;
  raw_secret_leaked: boolean;
  record_count: number;
  records_path: string;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-SECRET-VAULT',
    title: 'Desktop eln secret injection, masking, member login persistence, and vault sync',
    async run(ctx) {
      const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
      const run = spawnSync('python3', ['-c', PYTHON_DRIVER, REPO_ROOT, ctx.universeRoot], { encoding: 'utf8' });
      if (run.status !== 0) {
        return fail('secret_vault python execution failed', { status: run.status, stderr: run.stderr });
      }
      const observed = JSON.parse(run.stdout) as DriverOutput;
      const diskRecords = readFileSync(observed.records_path, 'utf8');

      ctx.recorder.event('desktop.secret_vault', {
        injectOk: observed.inject_ok,
        injectMasked: observed.inject_masked,
        syncOk: observed.sync_ok,
        recordCount: observed.record_count,
        rawSecretLeaked: observed.raw_secret_leaked,
      });

      if (!observed.inject_ok || observed.inject_masked !== '***') {
        return fail('eln secret injection or masking failed', { inject_ok: observed.inject_ok, inject_masked: observed.inject_masked });
      }
      if (!observed.login_ok || !observed.sync_ok) {
        return fail('member login or vault sync failed', { login_ok: observed.login_ok, sync_ok: observed.sync_ok });
      }
      if (observed.raw_secret_leaked || diskRecords.includes('eln-sim-secret-9412') || diskRecords.includes('sim-member-token-551')) {
        return fail('raw secret leaked into execution records', { raw_secret_leaked: observed.raw_secret_leaked });
      }
      if (
        observed.restarted_tier !== 'pro' ||
        observed.restarted_token !== 'sim-member-token-551' ||
        observed.restarted_secret !== 'eln-sim-secret-9412' ||
        observed.restarted_remote !== 'remote-sim-secret-882' ||
        observed.restarted_member_vault.ELN_VAULT_SECRET !== 'eln-sim-secret-9412'
      ) {
        return fail('restart persistence or original value preservation failed', observed.restarted_member_vault);
      }
      if (
        observed.wf_status !== 'failed' ||
        observed.wf_reason !== 'storage_write_error' ||
        observed.partial_wf_status !== 'failed' ||
        observed.partial_wf_reason !== 'storage_write_error' ||
        observed.after_partial_new_secret !== null ||
        observed.after_partial_member_vault.SHOULD_ROLLBACK !== undefined ||
        observed.rf_status !== 'failed' ||
        observed.rf_reason !== 'storage_read_error' ||
        observed.after_fault_secret !== 'eln-sim-secret-9412'
      ) {
        return fail('storage fault injection failed to record failure or preserve original value', {
          wf_status: observed.wf_status,
          partial_wf_status: observed.partial_wf_status,
          after_partial_new_secret: observed.after_partial_new_secret,
          rf_status: observed.rf_status,
          after_fault_secret: observed.after_fault_secret,
        });
      }
      if (
        observed.conc_statuses.join(',') !== 'success,success,success,success' ||
        !observed.conc_values_intact ||
        observed.after_conc_keys.join(',') !== 'CONC_0,CONC_1,CONC_2,CONC_3,ELN_VAULT_SECRET,REMOTE_SYNC_KEY'
      ) {
        return fail('concurrent vault synchronization failed', {
          conc_statuses: observed.conc_statuses,
          after_conc_keys: observed.after_conc_keys,
        });
      }
      if (
        observed.empty_statuses.join(',') !== 'rejected,rejected,rejected' ||
        observed.empty_reasons.join(',') !== 'empty_input,empty_input,empty_input'
      ) {
        return fail('empty input handling failed', {
          empty_statuses: observed.empty_statuses,
          empty_reasons: observed.empty_reasons,
        });
      }
      if (!observed.large_ok || observed.large_masked !== '***' || !observed.large_matches) {
        return fail('large input edge handling failed', {
          large_ok: observed.large_ok,
          large_matches: observed.large_matches,
        });
      }

      ctx.recorder.event('desktop.secret_vault.verified', {
        restartVerified: true,
        faultPreserved: true,
        concurrentSynced: observed.conc_statuses.length,
        emptyRejected: observed.empty_statuses.length,
        largeEdgeOk: observed.large_ok,
      });

      return { ok: true };
    },
  },
];
