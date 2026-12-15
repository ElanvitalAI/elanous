import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const directory = import.meta.dir;
const policyPath = join(directory, "../../../graphs/policies/booth-worker-parts.yaml");

function dockerInstructions(docker: string) {
  const lines = docker.split(/\r?\n/);
  const instructions = [];
  for (let index = 0; index < lines.length; index++) {
    let line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    while (line.endsWith("\\")) {
      const next = lines[++index];
      if (next === undefined) throw new Error("Unterminated Dockerfile continuation");
      line = line.slice(0, -1) + next.trim();
    }
    const [instruction, ...words] = line.split(/\s+/);
    let body = words.join(" ");
    const delimiter = body.match(/(?:^|\s)<<'?(\w+)'?$/)?.[1];
    if (delimiter) {
      while (++index < lines.length && lines[index] !== delimiter) body += "\n" + lines[index];
      if (index === lines.length) throw new Error(`Unterminated Dockerfile heredoc: ${delimiter}`);
    }
    instructions.push({ instruction: instruction.toUpperCase(), words, body });
  }
  return instructions;
}

export function checkPublicBuild(docker: string, policySource: string): void {
  const { cudaImage, binarySource, dinoRepo, dinoSecret, dinoLicense } = parse(policySource).publicBuild;
  const instructions = dockerInstructions(docker);
  const bases = instructions.filter(item => item.instruction === "FROM");
  const image = (item: typeof bases[number] | undefined) => item?.words.find(word => !word.startsWith("--"));
  const final = image(bases.at(-1));
  if (!final?.startsWith(cudaImage + ":") || !/^[^:]+:[\d.]+-runtime-ubuntu[\d.]+(?:@sha256:[a-f0-9]+)?$/.test(final)
    || !bases.slice(0, -1).some(item => image(item)?.split("@")[0] === binarySource)) {
    throw new Error("Public worker requires the private v3 binary source and a CUDA runtime final stage");
  }
  const finalStage = instructions.slice(instructions.lastIndexOf(bases.at(-1)!));
  if (!finalStage.some(item => item.instruction === "ENV" && item.words.includes(`DINOV3_REPO=${dinoRepo}`)
    && item.words.includes("HF_HUB_OFFLINE=1"))) {
    throw new Error("Final stage must load the official DINOv3 checkpoint offline");
  }
  const fetch = instructions.find(item => item.instruction === "RUN"
    && item.words.includes(`--mount=type=secret,id=${dinoSecret},required=true`));
  if (!fetch?.body.includes(`/run/secrets/${dinoSecret}`) || !fetch.body.includes(dinoLicense)
    || !fetch.body.includes("snapshot_download(") || !fetch.body.includes('snapshot / "LICENSE.md"')
    || !instructions.some(item => item.instruction === "ENV" && item.words.includes(`DINOV3_REPO=${dinoRepo}`))
    || !finalStage.some(item => item.instruction === "COPY" && item.words.slice(-2).join(" ") === "/licenses /licenses")) {
    throw new Error("Official DINOv3 needs a required build secret and an accompanying contract");
  }
}

export function buildParts(docker: string, ...pythonFiles: string[]): Set<string> {
  const parts = new Set<string>();
  const args = new Map<string, string>();
  const stages = new Set<string>();
  for (const { instruction, words, body } of dockerInstructions(docker)) {
    switch (instruction.toUpperCase()) {
      case "ARG": {
        const [name, ...value] = body.split("=");
        args.set(name, value.join("="));
        break;
      }
      case "FROM": {
        const [image, alias] = words.filter(word => !word.startsWith("--"));
        const reference = image.replace(/\$\{(\w+)\}|\$(\w+)/g, (match, braced, bare) =>
          args.get(braced ?? bare) || match);
        if (!stages.has(reference)) parts.add(`image:${reference}`);
        if (alias?.toUpperCase() === "AS") stages.add(words.at(-1)!);
        break;
      }
      case "COPY":
      case "ADD": {
        const inputs = body.replace(/^(?:--\S+\s+)*/, "");
        const paths: string[] = inputs.startsWith("[") ? JSON.parse(inputs) : inputs.split(" ");
        const sourceStage = words.find(word => word.startsWith("--from="));
        if (sourceStage && !stages.has(sourceStage.slice("--from=".length))) {
          parts.add(`image:${sourceStage.slice("--from=".length)}`);
        }
        for (const path of paths.slice(0, -1)) parts.add(`copy:${path}`);
        break;
      }
      case "RUN":
        // Hash the complete payload, including heredoc contents and Python indentation.
        parts.add(`run:${createHash("sha256").update(body).digest("hex")}`);
        const shell = body.replace(/\\\r?\n/g, " ");
        for (const match of shell.matchAll(/\b(apt-get|apt|pip\d*(?:\.\d+)?) install\s+([^;&|>\n]+)/g)) {
          const [, manager, packages] = match;
          for (const name of packages.trim().split(/\s+/).filter(word => !word.startsWith("-"))) {
            parts.add(`${manager.startsWith("apt") ? "apt" : "pip"}:${name.replace(/^['"]|['"]$/g, "")}`);
          }
        }
        for (const match of shell.matchAll(/\bgit clone[^\n]*? (https:\/\/[^\s]+) /g)) {
          parts.add(`source:${match[1]}`);
        }
        break;
      case "ENV":
        for (const match of body.matchAll(/\b(\w+_REPO)=([^\s]+)/g)) parts.add(`model:${match[2]}`);
        break;
    }
  }
  for (const python of pythonFiles) {
    for (const match of python.matchAll(/^\s*(?:from ([\w.]+) import |import ([^\n;#]+))/gm)) {
      const imports = match[1] ? [match[1]] : match[2].split(",");
      for (const entry of imports) parts.add(`import:${entry.trim().split(/[\s.]/)[0]}`);
    }
    for (const match of python.matchAll(/\.from_pretrained\(\s*["']([^"']+)["']/g)) {
      parts.add(`model:${match[1]}`);
    }
  }
  return parts;
}

export function auditKeys(audit: string): Set<string> {
  const table = audit.split("<!-- audit:start -->")[1]?.split("<!-- audit:end -->")[0];
  if (!table) throw new Error("Missing license audit table");

  const columnNames = ["부품", "버전/커밋", "종류", "라이선스", "1차 출처", "상업 사용",
    "공개 재배포", "고지/동의", "지역 제한", "판정", "처방", "정적 대조 키"];
  const [header, , ...rows] = table.trim().split("\n");
  if (header !== `| ${columnNames.join(" | ")} |` || !rows.length) throw new Error("Invalid audit table");
  const seen = new Set<string>();
  for (const row of rows) {
    if (!/^\|.*\|$/.test(row)) throw new Error("Invalid audit row");
    const cells = row.trim().slice(1, -1).split("|").map(cell => cell.trim());
    if (cells.length !== columnNames.length || !cells.every(Boolean)) throw new Error("Invalid audit cells");
    const verdict = cells[columnNames.indexOf("판정")];
    if (!["OK", "조건부", "막힘", "미확인"].includes(verdict)) {
      throw new Error(`Invalid audit verdict for ${cells[0]}: ${verdict}`);
    }
    const keys = cells[columnNames.indexOf("정적 대조 키")];
    if (keys === "—") continue;
    for (const key of keys.replaceAll("`", "").split("<br>")) {
      if (seen.has(key)) throw new Error(`Duplicate audit key: ${key}`);
      seen.add(key);
    }
  }
  return seen;
}

export function compareParts(observed: Set<string>, expected: Set<string>): void {
  const missing = [...observed].filter(part => !expected.has(part)).sort();
  const stale = [...expected].filter(part => !observed.has(part)).sort();
  if (missing.length || stale.length) {
    throw new Error(`Inventory mismatch\nMissing: ${missing.join(", ")}\nStale: ${stale.join(", ")}`);
  }
}

const artifactKey = /^(?:wheel:|deb:|snapshot:)/;

export function staticAuditKeys(audit: string): Set<string> {
  return new Set([...auditKeys(audit)].filter(key => !artifactKey.test(key)));
}

export function compareImageParts(parts: string[], audit: string): void {
  if (!["wheel:", "deb:", "snapshot:"].every(prefix => parts.some(part => part.startsWith(prefix)))
    || parts.some(part => !artifactKey.test(part)) || new Set(parts).size !== parts.length) {
    throw new Error("Incomplete or invalid image inventory");
  }
  compareParts(new Set(parts), new Set([...auditKeys(audit)].filter(key => artifactKey.test(key))));
}

const imageInventory = String.raw`
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys

cache, dino, license_path = sys.argv[1:]
result = []
python = json.loads(subprocess.check_output(
    [sys.executable, "-m", "pip", "list", "--format=json"], text=True))
for wheel in python:
    name = wheel["name"].lower().replace("_", "-").replace(".", "-")
    result.append(f'wheel:{name}=={wheel["version"]}')

packages = subprocess.check_output(
    ["dpkg-query", "-W", "-f=${'${db:Status-Status}'}\\t${'${Package}'}\\t${'${Architecture}'}\\t${'${Version}'}\\n"],
    text=True)
for line in packages.splitlines():
    status, name, arch, version = line.split("\t")
    if status == "installed":
        result.append(f"deb:{name}:{arch}={version}")

def sha256(file):
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(io.DEFAULT_BUFFER_SIZE), b""):
            digest.update(block)
    return digest.hexdigest()

root = Path(cache)
dino_license = None
referenced_blobs = set()
for repo in sorted(root.glob("models--*--*")):
    name = repo.name.removeprefix("models--").replace("--", "/")
    revision = (repo / "refs/main").read_text().strip()
    for snap in sorted((repo / "snapshots").iterdir()):
        for file in sorted(snap.rglob("*")):
            if file.is_dir():
                continue
            target = file.resolve(strict=True)
            if not target.is_relative_to(repo / "blobs"):
                raise SystemExit(f"Invalid model blob: {file}")
            referenced_blobs.add(target)
            path = file.relative_to(snap).as_posix()
            digest = sha256(file)
            result.append(f"snapshot:{name}@{snap.name}/{path}#sha256:{digest}")
            if name == dino and snap.name == revision and path == "LICENSE.md":
                dino_license = digest
    if not (repo / "snapshots" / revision).is_dir():
        raise SystemExit(f"Unresolved default model revision: {name}")

actual_blobs = {p for p in root.glob("*/blobs/*") if p.is_file()}
if actual_blobs != referenced_blobs:
    raise SystemExit("Model cache contains unreferenced blobs")
if dino_license is None or dino_license != sha256(Path(license_path)):
    raise SystemExit("Bundled DINOv3 contract differs from the official cached snapshot")

# Scan the merged filesystem. lstat also detects symlink names without following them.
for parent, dirs, files in os.walk("/"):
    dirs[:] = [name for name in dirs if parent != "/" or name not in {"dev", "proc", "sys"}]
    for name in files:
        if name in {"nvcc", "cuda_runtime.h", "cuda_runtime_api.h"}:
            mode = (Path(parent) / name).lstat().st_mode
            if stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                raise SystemExit(f"CUDA development artifact: {Path(parent) / name}")
print(json.dumps(sorted(result)))
`;

if (import.meta.main) {
  const [image, extra] = Bun.argv.slice(2);
  if (extra || image?.startsWith("-")) throw new Error("Usage: bun sbom.ts [local-image]");
  const read = (name: string) => readFileSync(join(directory, name), "utf8");
  const dockerfile = read("Dockerfile");
  const audit = read("LICENSE-AUDIT.md");
  const policy = readFileSync(policyPath, "utf8");
  checkPublicBuild(dockerfile, policy);
  const parts = buildParts(dockerfile, read("uv_bake.py"), read("handler.py"), read("forbidden_parts.py"));
  compareParts(parts, staticAuditKeys(audit));
  if (image) {
    const { modelCache, dinoRepo, dinoLicense } = parse(policy).publicBuild;
    const inspection = Bun.spawnSync(["docker", "image", "inspect", "--format={{.Id}}", image]);
    if (inspection.exitCode !== 0) throw new Error(inspection.stderr.toString());
    const imageId = inspection.stdout.toString().trim();
    const inventory = Bun.spawnSync([
      "docker", "run", "--rm", "--pull=never", "--network=none",
      "--entrypoint=/opt/venv/bin/python", imageId, "-c", imageInventory, modelCache, dinoRepo, dinoLicense,
    ], { stderr: "inherit" });
    if (inventory.exitCode !== 0) throw new Error("Could not inventory the worker image");
    const artifacts: string[] = JSON.parse(inventory.stdout.toString());
    console.log(JSON.stringify({ imageId, parts: artifacts }, null, 2));
    compareImageParts(artifacts, audit);
  } else {
    console.log(JSON.stringify({ parts: [...parts].sort() }, null, 2));
  }
}
