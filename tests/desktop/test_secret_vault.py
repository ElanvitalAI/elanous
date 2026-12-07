import concurrent.futures
import inspect
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from desktop.secret_vault import MASK, SecretVault


class SecretVaultTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.universe = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_secret_injection_masked_record_and_retrievable(self):
        vault = SecretVault(self.universe)
        raw_secret = "eln-live-token-9f8e7d6c5b"

        res = vault.inject_eln_secret("OPENAI_API_KEY", raw_secret, source="eln secret")
        self.assertTrue(res.ok)
        self.assertEqual(res.status, "success")
        self.assertEqual(res.masked_value, MASK)
        self.assertEqual(res.record.masked_value, MASK)

        records = vault.get_execution_records()
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0].operation, "inject_secret")
        self.assertEqual(records[0].target, "OPENAI_API_KEY")
        self.assertEqual(records[0].masked_value, MASK)

        serialized_records = json.dumps([r.to_dict() for r in records])
        self.assertNotIn(raw_secret, serialized_records)
        records_file = (self.universe / "execution_records.json").read_text(encoding="utf-8")
        self.assertNotIn(raw_secret, records_file)

        self.assertEqual(vault.retrieve_secret("OPENAI_API_KEY"), raw_secret)

    def test_member_login_and_vault_sync_preserve_original_values(self):
        vault = SecretVault(self.universe)
        api_secret = "sk-elanus-member-alpha-1234"
        member_token = "mbr-jwt-secret-xyz-999"

        vault.inject_eln_secret("ELANUS_API_KEY", api_secret)
        login_res = vault.store_member_login(
            member_id="member-42",
            subscription_tier="pro",
            token=member_token,
            email="member42@elanous.example",
        )
        self.assertTrue(login_res.ok)
        self.assertEqual(login_res.masked_value, MASK)

        sync_res = vault.sync_member_vault(
            "member-42",
            remote_secrets={
                "ELANUS_API_KEY": "stale-remote-should-not-overwrite",
                "REMOTE_ONLY_KEY": "remote-secret-val-777",
            },
        )
        self.assertTrue(sync_res.ok)
        self.assertEqual(sync_res.status, "success")
        self.assertEqual(sorted(sync_res.synced_keys), ["ELANUS_API_KEY", "REMOTE_ONLY_KEY"])

        self.assertEqual(vault.retrieve_secret("ELANUS_API_KEY"), api_secret)
        self.assertEqual(vault.retrieve_secret("REMOTE_ONLY_KEY"), "remote-secret-val-777")
        synced_vault = vault.get_member_vault("member-42")
        self.assertEqual(synced_vault["ELANUS_API_KEY"], api_secret)
        self.assertEqual(synced_vault["REMOTE_ONLY_KEY"], "remote-secret-val-777")

        records_text = (self.universe / "execution_records.json").read_text(encoding="utf-8")
        self.assertNotIn(api_secret, records_text)
        self.assertNotIn(member_token, records_text)
        self.assertNotIn("remote-secret-val-777", records_text)

    def test_restart_retains_login_and_vault_data(self):
        first_boot = SecretVault(self.universe)
        first_boot.inject_eln_secret("PERSIST_KEY", "persist-secret-001")
        first_boot.store_member_login(
            member_id="member-restart",
            subscription_tier="enterprise",
            token="restart-session-token-abc",
            email="restart@elanous.example",
        )
        first_boot.sync_member_vault("member-restart", remote_secrets={"CLOUD_KEY": "cloud-val-002"})

        second_boot = SecretVault(self.universe)
        login = second_boot.get_member_login("member-restart")
        self.assertIsNotNone(login)
        assert login is not None
        self.assertEqual(login.member_id, "member-restart")
        self.assertEqual(login.subscription_tier, "enterprise")
        self.assertEqual(login.token, "restart-session-token-abc")
        self.assertEqual(login.email, "restart@elanous.example")
        self.assertTrue(login.active)

        self.assertEqual(second_boot.retrieve_secret("PERSIST_KEY"), "persist-secret-001")
        self.assertEqual(second_boot.retrieve_secret("CLOUD_KEY"), "cloud-val-002")
        self.assertEqual(
            second_boot.get_member_vault("member-restart"),
            {"PERSIST_KEY": "persist-secret-001", "CLOUD_KEY": "cloud-val-002"},
        )

    def test_storage_read_and_write_failures_record_failure_and_keep_existing_values(self):
        base = SecretVault(self.universe)
        base.inject_eln_secret("KEEP_KEY", "original-immutable-secret")
        base.store_member_login("member-fail", "pro", "original-login-token")
        base.sync_member_vault("member-fail")

        def failing_write(path: Path, data: str) -> None:
            if path.name in ("vault.json", "member_vaults.json"):
                raise OSError("injected disk write failure")
            path.write_text(data, encoding="utf-8")

        write_fail_vault = SecretVault(self.universe, write_hook=failing_write)
        fail_inject = write_fail_vault.inject_eln_secret("KEEP_KEY", "new-overwritten-secret")
        self.assertFalse(fail_inject.ok)
        self.assertEqual(fail_inject.status, "failed")
        self.assertEqual(fail_inject.reason, "storage_write_error")
        self.assertEqual(fail_inject.record.status, "failed")

        fail_sync = write_fail_vault.sync_member_vault("member-fail", remote_secrets={"NEW_KEY": "new-val"})
        self.assertFalse(fail_sync.ok)
        self.assertEqual(fail_sync.status, "failed")
        self.assertEqual(fail_sync.reason, "storage_write_error")

        reloaded = SecretVault(self.universe)
        self.assertEqual(reloaded.retrieve_secret("KEEP_KEY"), "original-immutable-secret")
        self.assertIsNone(reloaded.retrieve_secret("NEW_KEY"))
        self.assertEqual(reloaded.get_member_vault("member-fail"), {"KEEP_KEY": "original-immutable-secret"})

        records = reloaded.get_execution_records()
        failed_ops = [r for r in records if r.status == "failed"]
        self.assertGreaterEqual(len(failed_ops), 2)
        records_raw = json.dumps([r.to_dict() for r in records])
        self.assertNotIn("new-overwritten-secret", records_raw)
        self.assertNotIn("original-immutable-secret", records_raw)

        def failing_read(path: Path) -> str:
            if path.name == "vault.json":
                raise OSError("injected disk read failure")
            return path.read_text(encoding="utf-8")

        read_fail_vault = SecretVault(self.universe, read_hook=failing_read)
        read_fail_sync = read_fail_vault.sync_member_vault("member-fail")
        self.assertFalse(read_fail_sync.ok)
        self.assertEqual(read_fail_sync.status, "failed")
        self.assertEqual(read_fail_sync.reason, "storage_read_error")

        after_read_fail = SecretVault(self.universe)
        self.assertEqual(after_read_fail.retrieve_secret("KEEP_KEY"), "original-immutable-secret")
        self.assertTrue(any(r.reason == "storage_read_error" for r in after_read_fail.get_execution_records()))

        def fail_all_writes(path: Path, data: str) -> None:
            raise OSError("injected readonly filesystem")

        readonly_vault = SecretVault(self.universe, write_hook=fail_all_writes)
        ro_inject = readonly_vault.inject_eln_secret("KEEP_KEY", "never-persisted-secret")
        self.assertFalse(ro_inject.ok)
        self.assertEqual(ro_inject.status, "failed")
        self.assertEqual(ro_inject.reason, "storage_write_error")
        self.assertTrue(any(r.id == ro_inject.record.id for r in readonly_vault.get_execution_records()))
        self.assertEqual(SecretVault(self.universe).retrieve_secret("KEEP_KEY"), "original-immutable-secret")

    def test_sync_member_vault_write_failure_on_member_vaults_rolls_back_vault_json(self):
        base = SecretVault(self.universe)
        base.inject_eln_secret("KEEP_KEY", "original-immutable-secret")
        base.store_member_login("member-atomic", "pro", "atomic-login-token")
        base.sync_member_vault("member-atomic")

        def fail_member_vaults_only(path: Path, data: str) -> None:
            if path.name == "member_vaults.json":
                raise OSError("injected member_vaults write failure")
            path.write_text(data, encoding="utf-8")

        partial_fail_vault = SecretVault(self.universe, write_hook=fail_member_vaults_only)
        res = partial_fail_vault.sync_member_vault(
            "member-atomic",
            remote_secrets={"NEW_REMOTE_KEY": "should-not-persist"},
        )
        self.assertFalse(res.ok)
        self.assertEqual(res.status, "failed")
        self.assertEqual(res.reason, "storage_write_error")

        reloaded = SecretVault(self.universe)
        self.assertEqual(reloaded.retrieve_secret("KEEP_KEY"), "original-immutable-secret")
        self.assertIsNone(reloaded.retrieve_secret("NEW_REMOTE_KEY"))
        self.assertEqual(reloaded.get_member_vault("member-atomic"), {"KEEP_KEY": "original-immutable-secret"})

        records_raw = (self.universe / "execution_records.json").read_text(encoding="utf-8")
        self.assertNotIn("should-not-persist", records_raw)
        self.assertNotIn("original-immutable-secret", records_raw)

        with tempfile.TemporaryDirectory() as fresh_dir:
            fresh_path = Path(fresh_dir)
            fresh_base = SecretVault(fresh_path)
            fresh_base.store_member_login("member-new", "pro", "new-login-token")

            fresh_partial = SecretVault(fresh_path, write_hook=fail_member_vaults_only)
            fresh_res = fresh_partial.sync_member_vault(
                "member-new",
                remote_secrets={"ONLY_REMOTE": "only-remote-secret"},
            )
            self.assertFalse(fresh_res.ok)
            self.assertEqual(fresh_res.status, "failed")
            self.assertEqual(fresh_res.reason, "storage_write_error")
            self.assertIsNone(SecretVault(fresh_path).retrieve_secret("ONLY_REMOTE"))
            self.assertFalse((fresh_path / "vault.json").exists())

        real_replace = os.replace

        def fail_replace_member_vaults(src, dst):
            if Path(dst).name == "member_vaults.json":
                raise OSError("injected replace failure")
            return real_replace(src, dst)

        with mock.patch("desktop.secret_vault.os.replace", side_effect=fail_replace_member_vaults):
            replace_fail_res = SecretVault(self.universe).sync_member_vault(
                "member-atomic",
                remote_secrets={"REPLACE_FAIL_KEY": "must-not-stick"},
            )
        self.assertFalse(replace_fail_res.ok)
        self.assertEqual(replace_fail_res.status, "failed")
        self.assertEqual(replace_fail_res.reason, "storage_write_error")
        self.assertIsNone(SecretVault(self.universe).retrieve_secret("REPLACE_FAIL_KEY"))
        self.assertEqual(SecretVault(self.universe).retrieve_secret("KEEP_KEY"), "original-immutable-secret")
        self.assertEqual(SecretVault(self.universe).get_member_vault("member-atomic"), {"KEEP_KEY": "original-immutable-secret"})
        self.assertNotIn("remote_sync_hook", inspect.signature(SecretVault.__init__).parameters)

    def test_concurrent_synchronization_outcomes_and_final_vault_contents(self):
        vault = SecretVault(self.universe)
        vault.inject_eln_secret("BASE_KEY", "base-secret-value")
        vault.store_member_login("member-concurrent", "pro", "concurrent-token-1")

        def run_worker(idx: int):
            worker = SecretVault(self.universe)
            return worker.sync_member_vault(
                "member-concurrent",
                remote_secrets={f"WORKER_KEY_{idx}": f"worker-secret-{idx}"},
            )

        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(run_worker, range(6)))

        self.assertEqual(len(results), 6)
        for res in results:
            self.assertTrue(res.ok)
            self.assertEqual(res.status, "success")

        final = SecretVault(self.universe)
        self.assertEqual(final.retrieve_secret("BASE_KEY"), "base-secret-value")
        synced = final.get_member_vault("member-concurrent")
        expected = {"BASE_KEY": "base-secret-value"}
        for idx in range(6):
            expected[f"WORKER_KEY_{idx}"] = f"worker-secret-{idx}"
            self.assertEqual(final.retrieve_secret(f"WORKER_KEY_{idx}"), f"worker-secret-{idx}")
        self.assertEqual(synced, expected)

        sync_records = [r for r in final.get_execution_records() if r.operation == "sync_vault" and r.status == "success"]
        self.assertEqual(len(sync_records), 6)

    def test_empty_input_handling_produces_verified_rejected_outcome(self):
        vault = SecretVault(self.universe)
        vault.inject_eln_secret("EXISTING", "keep-me")

        empty_name = vault.inject_eln_secret("", "some-secret")
        empty_val = vault.inject_eln_secret("SOME_KEY", "   ")
        empty_login = vault.store_member_login("", "pro", "tok")
        empty_sync = vault.sync_member_vault("  ")

        for res in (empty_name, empty_val, empty_login, empty_sync):
            self.assertFalse(res.ok)
            self.assertEqual(res.status, "rejected")
            self.assertEqual(res.reason, "empty_input")
            self.assertEqual(res.record.status, "rejected")

        self.assertEqual(vault.retrieve_secret("EXISTING"), "keep-me")
        self.assertIsNone(vault.retrieve_secret(""))
        self.assertIsNone(vault.retrieve_secret("SOME_KEY"))

    def test_large_input_handling(self):
        vault = SecretVault(self.universe)
        large_secret = "L" * (256 * 1024)
        res = vault.inject_eln_secret("LARGE_SECRET", large_secret)
        self.assertTrue(res.ok)
        self.assertEqual(res.masked_value, MASK)
        self.assertEqual(vault.retrieve_secret("LARGE_SECRET"), large_secret)
        records_raw = (self.universe / "execution_records.json").read_text(encoding="utf-8")
        self.assertNotIn(large_secret, records_raw)


if __name__ == "__main__":
    unittest.main()
