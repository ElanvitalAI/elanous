import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brainLoginProbe, CODEX_LEASE_REMOTE_DIR } from "./codex-cli-mirror.js";

test("only a validated selected OAuth lease is reported ready", () => {
  const home = mkdtempSync(join(tmpdir(), "lease-evidence-"));
  try {
    const dir = join(home, CODEX_LEASE_REMOTE_DIR), cli = join(dir, "codex-default"), bin = join(home, "bin");
    mkdirSync(cli, { recursive: true }); mkdirSync(bin);
    writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(cli, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "fake" } }));
    const now = Date.now(), tokens = { accessToken: "fake", expiresAt: now + 3600000 };
    const lease = { kind: "oauth", provider: "codex", leaseId: "fake", owner: "owner", issuedAt: now, expiresAt: now + 3600000 };
    const probe = (entry: unknown) => {
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ providers: { "openai-codex": entry } }));
      const out = spawnSync("sh", ["-c", brainLoginProbe], { encoding: "utf8", env: { ...process.env, HOME: home, ELANOUS_CODEX_ACCOUNT: "", PATH: `${bin}:${process.env.PATH}` } });
      expect(out.status).toBe(0);
      return out.stdout;
    };
    expect(probe({ tokens, lease })).toContain("brain_lease=ready\n");
    expect(probe({ tokens, source: "mirror" })).toContain("brain_lease=none\n");
    expect(probe({ tokens, lease: { ...lease, expiresAt: now } })).toContain("brain_lease=unverified\n");
    expect(probe({ tokens, lease: { ...lease, revokedAt: now } })).toContain("brain_lease=unverified\n");
    expect(probe({ tokens, lease: { ...lease, leaseId: "" } })).toContain("brain_lease=unverified\n");
    expect(probe({ tokens, lease: { ...lease, owner: "" } })).toContain("brain_lease=unverified\n");
    expect(probe({ tokens, lease: { ...lease, issuedAt: now + 3600000 } })).toContain("brain_lease=unverified\n");
    expect(probe({ tokens: { ...tokens, refreshToken: "fake" }, lease })).toContain("brain_lease=unverified\n");
    writeFileSync(join(dir, "auth.json"), "broken");
    const broken = spawnSync("sh", ["-c", brainLoginProbe], { encoding: "utf8", env: { ...process.env, HOME: home, ELANOUS_CODEX_ACCOUNT: "", PATH: `${bin}:${process.env.PATH}` } });
    expect(broken.stdout).toContain("brain_lease=unverified\n");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
