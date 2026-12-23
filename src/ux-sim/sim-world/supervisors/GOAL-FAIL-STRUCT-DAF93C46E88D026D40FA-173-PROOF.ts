import { strict as assert } from "node:assert";
import { failures } from "../../../kit/failure-inbox/index.js";
import { loadReadinessPolicy } from "../../../kit/host-readiness/index.js";
import { sweepReadiness } from "../../../kit/host-readiness/live.js";
import type { SimWorldScenario } from "../types.js";

export const simWorldScenarios: SimWorldScenario[] = [{
  id: "GOAL-FAIL-STRUCT-DAF93C46E88D026D40FA-173-PROOF",
  title: "A worker cannot heal a missing mirror by creating a native Codex login",
  async run({ universeRoot }) {
    const now = Date.now();
    let calls = 0, unreachable = false;
    const sweep = () => sweepReadiness({
      inboxRoot: universeRoot, policy: loadReadinessPolicy(), done: null, now: () => new Date(now),
      hosts: ["fixture-worker", "fixture-worker-two"].map(host => ({ host, state: "active" as const,
        roles: ["hand"], tags: ["body:codex=needs-login"], hq: false, paid: true, paidApproved: true,
        health: "healthy" as const, priority: 1, ncpu: null, note: null, source: "ledger" as const })),
      writeRows: rows => rows.length,
      ssh: async () => ({ status: unreachable ? null : 0, startMs: now, endMs: now, stderr: "",
        stdout: unreachable ? "" : "brain_mirror=ready\nbrain_login=missing\nbrain_copy=present\n" }),
      authDoor: async () => { calls++; return { result: "failed" }; },
    });
    for (let i = 0; i < 2; i++) {
      const report = await sweep();
      assert.equal(calls, 0);
      for (const result of report.results) {
        assert.ok(result.actions?.includes("brain_login:mirror-required"));
        assert.ok(!result.passed?.includes("brain_login"));
        assert.equal(result.brainCopyWatch, true);
      }
    }
    const warnings = failures(universeRoot).filter(row => row.line.startsWith("WATCH: native Codex login"));
    assert.equal(warnings.length, 2);
    for (const warning of warnings) {
      assert.equal(warning.count, 2);
      assert.equal(warning.handoff, "resource-lease");
    }
    unreachable = true;
    const lost = await sweep();
    assert.equal(calls, 0);
    assert.ok(lost.results.every(result => result.outcome === "unreachable"));
    assert.equal(failures(universeRoot).filter(row => row.line.startsWith("WATCH: native Codex login")).length, 2);
    return { ok: true };
  },
}];
