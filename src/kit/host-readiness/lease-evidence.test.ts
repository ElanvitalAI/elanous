import { expect, test } from "bun:test";
import { loadReadinessPolicy } from "./index.js";
import { sweepHost } from "./live.js";
import type { HostFact } from "../resource-facts/types.js";

test("untrusted or failed probe answers never certify a mirror lease", async () => {
  const host: HostFact = { host: "worker-a", roles: ["hand"], hq: false, paid: true, paidApproved: true, health: "healthy", priority: 1, ncpu: null, note: null, source: "ledger" };
  const now = Date.now();
  const run = (status: number | null, value: string) => sweepHost({ policy: loadReadinessPolicy(), done: null, hosts: [host], now: () => new Date(now), writeRows: rows => rows.length,
    ssh: async () => ({ status, startMs: now, endMs: now, stderr: "", stdout: `os=Linux\nbrain_copy=present\nbrain_mirror=ready\n${value}` }) }, host);
  expect((await run(0, "brain_lease=ready\n")).brainLease).toBe("ready");
  expect((await run(0, "brain_lease=none\n")).brainLease).toBe("none");
  for (const value of ["", "brain_lease=unknown\n", "brain_lease=\n", "brain_lease ready\n", "brain_lease=0\n"]) expect((await run(0, value)).brainLease).toBe("unverified");
  expect((await run(0, "brain_mirror=invalid\nbrain_lease=ready\n")).brainLease).toBe("unverified");
  expect((await run(1, "brain_lease=ready\n")).brainLease).toBe("unverified");
  expect((await run(null, "brain_lease=ready\n")).outcome).toBe("unreachable");
});

test("relay authentication is not overridden by an invalid unused mirror", async () => {
  const base: HostFact = { host: "worker-a", roles: ["hand"], hq: false, paid: true, paidApproved: true, health: "healthy", priority: 1, ncpu: null, note: null, source: "ledger" };
  const run = (host: HostFact) => sweepHost({ policy: loadReadinessPolicy(), done: null, hosts: [host], now: () => new Date(0), writeRows: rows => rows.length,
    ssh: async () => ({ status: 0, startMs: 0, endMs: 0, stderr: "", stdout: "os=Linux\nbrain_mirror=invalid\nbrain_auth=ok\n" }) }, host);
  const relay = await run({ ...base, tags: ["billing:spot"] });
  expect(relay.mirrorFailure).toBeUndefined();
  expect(relay.brainAuth).toBe("ok");
  const fixed = await run({ ...base, tags: ["billing:fixed"] });
  expect(fixed.mirrorFailure).toBe("invalid");
  expect(fixed.brainAuth).toBe("missing");
});
