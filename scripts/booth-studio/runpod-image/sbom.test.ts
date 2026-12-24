import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { buildParts, checkPublicBuild, compareImageParts, compareParts, staticAuditKeys } from "./sbom";

const read = (name: string) => readFileSync(join(import.meta.dir, name), "utf8");
const dockerfile = read("Dockerfile");
const policy = read("../../../graphs/policies/booth-worker-parts.yaml");
const audit = read("LICENSE-AUDIT.md");
const { dinoRepo, dinoSecret } = parse(policy).publicBuild;
const sources = ["uv_bake.py", "handler.py", "forbidden_parts.py"].map(read);

test("checks runtime base and user-account gated staging", () => {
  expect(dinoSecret).toBe("HF_TOKEN_DINOV3");
  expect(dockerfile.replace(/\\\r?\n/g, " ")).not.toMatch(/^\s*(?:ENV|ARG)\s+[^\r\n]*\b(?:HF_TOKEN(?:_DINOV3)?|HUGGING_FACE_HUB_TOKEN)\b/im);
  checkPublicBuild(dockerfile, policy);
  expect(() => checkPublicBuild(dockerfile.replaceAll(dinoRepo, "fixture/mirror"), policy)).toThrow("official DINOv3");
  expect(() => checkPublicBuild(dockerfile + `\nRUN --mount=type=secret,id=${dinoSecret},required=true true\n`, policy)).toThrow("runtime");
  expect(() => checkPublicBuild(dockerfile.replace("scripts/booth-studio/runpod-image/stage.py", "fixture.py"), policy)).toThrow("runtime");
});

test("tracks opaque heredoc changes, even when a package is not named in an install command", () => {
  const changed = dockerfile.replace("DOWNLOAD_PUBLIC'\nset -eu", "DOWNLOAD_PUBLIC'\nset -eu\npython /tmp/fixture.py");
  expect(() => compareParts(buildParts(changed, ...sources), staticAuditKeys(audit))).toThrow(/Missing: run:/);
});

test("requires exact versions and hashes in both directions for the candidate SBOM", () => {
  const parts = read("sbom/v4-candidate.txt").split("\n")
    .filter(line => /^(?:wheel|deb|snapshot):/.test(line));
  compareImageParts(parts, audit);
  expect(() => compareImageParts([...parts, "wheel:unaudited==1.0"], audit)).toThrow("Missing: wheel:unaudited");
  const snapshot = parts.find(part => part.startsWith(`snapshot:${dinoRepo}@`) && part.includes("/model.safetensors#"))!;
  const changed = snapshot.slice(0, -1) + (snapshot.endsWith("0") ? "1" : "0");
  expect(() => compareImageParts(parts.map(part => part === snapshot ? changed : part), audit))
    .toThrow(`Stale: ${snapshot}`);
});

test("uses the private v3 binaries without compiling CUDA extensions", () => {
  expect(dockerfile).toMatch(/^FROM .*elanvital80\/booth-worker:v3-commercial(?:@sha256:[a-f0-9]+)? AS /m);
  expect(dockerfile).not.toMatch(/FLASH_ATTENTION_FORCE_BUILD|CMAKE_CUDA_ARCHITECTURES|pip install --no-build-isolation/);
});
