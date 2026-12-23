import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { failures } from "../../../kit/failure-inbox/index.js";
import { loadReadinessPolicy } from "../../../kit/host-readiness/index.js";
import { sweepReadiness } from "../../../kit/host-readiness/live.js";
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR } from "../../../secret/codex-cli-mirror.js";
import type { SimWorldScenario } from "../types.js";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: "GOAL-FAIL-STRUCT-AFF3D949267C8E43444D-174-PROOF",
  title: "Native login warning carries verified lease evidence",
  async run({ universeRoot, recorder }) {
    const home = join(universeRoot, "worker");
    const mirror = join(home, CODEX_LEASE_REMOTE_DIR);
    const bin = join(home, "bin");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(mirror, "codex-default"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(home, ".codex", "auth.json"), "{}\n");
    const now = Date.now();
    const tokens = { accessToken: "synthetic", expiresAt: now + 3600000 };
    writeFileSync(join(mirror, "auth.json"), JSON.stringify({ providers: { "openai-codex": { tokens, lease: { kind: "oauth", provider: "codex", leaseId: "synthetic", owner: "owner", issuedAt: now, expiresAt: now + 3600000 } } } }));
    writeFileSync(join(mirror, "codex-default", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "synthetic" } }));
    const runProbe = () => {
      const out = spawnSync("sh", ["-c", brainLoginProbe], { encoding: "utf8", env: { ...process.env, HOME: home, SHELL: "/bin/sh", CODEX_HOME: join(mirror, "codex-default"), ELANOUS_CODEX_ACCOUNT: "", PATH: `${bin}:${process.env.PATH}` } });
      assert.equal(out.status, 0);
      return out.stdout;
    };
    const host = { host: "worker-a", roles: ["hand"] as const, hq: false, paid: false, paidApproved: false, health: "healthy" as const, priority: 1, ncpu: null, note: null, source: "ledger" as const };
    const sweep = async () => sweepReadiness({ inboxRoot: universeRoot, policy: loadReadinessPolicy(), done: null, hosts: [host], now: () => new Date(now), writeRows: rows => rows.length,
      ssh: async () => ({ status: 0, startMs: now, endMs: now, stderr: "", stdout: runProbe() }) });
    await sweep();
    await sweep();
    const rows = failures(universeRoot).filter(row => row.ref === host.host && row.line.includes("native Codex login present"));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.count, 2);
    const expected = "Selected Codex mirror lease: ready (local check only); native account equivalence and active users not verified.";
    if (rows[0]?.evidence !== expected) return { ok: false, diff: `Expected ${expected}; got ${rows[0]?.evidence ?? "no evidence"}` };
    recorder.event("lease-evidence", { count: rows[0]?.count, evidence: rows[0]?.evidence });
    return { ok: true };
  },
}];
