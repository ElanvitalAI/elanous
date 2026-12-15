import { expect, test } from "bun:test";
import { buildParts, checkPublicBuild, compareParts, staticAuditKeys } from "./sbom";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dockerfile = readFileSync(join(import.meta.dir, "Dockerfile"), "utf8");
const uvBake = readFileSync(join(import.meta.dir, "uv_bake.py"), "utf8");
const handler = readFileSync(join(import.meta.dir, "handler.py"), "utf8");
const partsReceipt = readFileSync(join(import.meta.dir, "forbidden_parts.py"), "utf8");

const policy = readFileSync(join(import.meta.dir, "../../../graphs/policies/booth-worker-parts.yaml"), "utf8");

function compareAudit(docker: string, audit: string): void {
  checkPublicBuild(docker, policy);
  compareParts(buildParts(docker, uvBake, handler, partsReceipt), staticAuditKeys(audit));
}

const auditFile = Bun.file(join(import.meta.dir, "LICENSE-AUDIT.md"));

test("audit covers the worker build and model entry points", async () => {
  compareAudit(dockerfile, await auditFile.exists() ? await auditFile.text() : "");
});

test("rejects an unaudited package added to a temporary Dockerfile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worker-license-audit-"));
  try {
    const copy = join(dir, "Dockerfile");
    writeFileSync(copy, `${dockerfile}\nRUN python -m pip install audit-fixture-package==1.0\n`);
    const audit = await auditFile.text();
    expect(() => compareAudit(readFileSync(copy, "utf8"), audit))
      .toThrow("Missing: pip:audit-fixture-package==1.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects a verdict outside the four allowed values", async () => {
  const audit = await auditFile.text();
  compareAudit(dockerfile, audit);
  expect(() => compareAudit(dockerfile, audit.replace(/\| (OK|조건부|막힘|미확인) \|(?=[^|]+\|[^|]+\|\s*$)/m, "| 승인 |")))
    .toThrow(/Invalid audit verdict.*승인/);
});

test("rejects a CUDA devel final stage in a temporary Dockerfile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worker-license-audit-"));
  try {
    const copy = join(dir, "Dockerfile");
    writeFileSync(copy, dockerfile.replace(/^(FROM .*?)-runtime-(.*)$/m, "$1-devel-$2"));
    const audit = await auditFile.text();
    expect(() => compareAudit(readFileSync(copy, "utf8"), audit)).toThrow("CUDA runtime final stage");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
