import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function packageFixture(destination: string, version: string): string {
  const pkg = join(destination, 'package');
  mkdirSync(join(pkg, 'bin'), { recursive: true });
  mkdirSync(join(pkg, 'apps', 'pwa', 'out'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version, bin: { elanous: './bin/elanous.cjs', eln: './bin/elanous.cjs' } }));
  writeFileSync(join(pkg, 'bin', 'elanous.mjs'), fakeCliSource());
  writeFileSync(join(pkg, 'apps', 'pwa', 'out', 'index.html'), '<!doctype html><title>elanous</title>\n');
  const archive = join(destination, 'elanous-fixture.tgz');
  const packed = spawnSync('tar', ['-czf', archive, '-C', destination, 'package'], { encoding: 'utf8' });
  if (packed.status !== 0) throw new Error(`could not create fake installer package: ${packed.stderr}`);
  return archive;
}

export function packageVersionFromSource(source: string | undefined, fallback: string): string {
  if (!source || /^https?:/.test(source)) return fallback;
  const result = spawnSync('tar', ['-xzOf', source, 'package/package.json'], { encoding: 'utf8' });
  try { return JSON.parse(result.stdout).version ?? fallback; } catch { return fallback; }
}

function fakeCliSource(): string {
  return [
    'const version = JSON.parse(await Bun.file(new URL("../package.json", import.meta.url)).text()).version;',
    'const args = process.argv.slice(2);',
    'if (args[0] === "brain" && args[1] === "relay") { const fs = require("node:fs"); if (process.env.RELAY_TEST_LOG) fs.appendFileSync(process.env.RELAY_TEST_LOG, `${args.slice(2).join(" ")} ${version}\\n`); if (args[2] === "resident") console.log(process.env.RELAY_TEST_RESIDENT ?? "resident=yes · current"); }',
    'else if (args[0] === "--version") console.log(`elanous ${version}`);',
    'else if (args[0] === "where" && args.includes("--json")) console.log(JSON.stringify({ kind: "prod", layer: "installed" }));',
    'else if (args[0] === "argv-probe") console.log(JSON.stringify({ entry: process.argv[1], args: args.slice(1) }));',
    'else if (args[0] === "setup") console.log("Setup: external command check");',
    'else if (args[0] === "doctor") { const pending = process.env.ELANOUS_INSTALL_TEST_BOOTSTRAP_PENDING || (process.env.ELANOUS_INSTALL_TEST_PYTHON_REPAIR && !(await Bun.file(`${process.env.HOME}/python-repaired`).exists()) ? "python-env" : ""); console.log(JSON.stringify({ ok: true, readiness: { items: pending ? [{ id: pending, status: "fixable" }] : [] } })); }',
    'else if (args[0] === "python" && args[1] === "setup" && args.includes("--yes")) { if (!process.env.ELANOUS_INSTALL_TEST_BOOTSTRAP_PENDING) await Bun.write(`${process.env.HOME}/python-repaired`, "yes"); }',
  ].join('\n') + '\n';
}
