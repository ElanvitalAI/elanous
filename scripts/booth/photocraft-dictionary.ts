import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import policy from '../../graphs/policies/booth-studio-photo-editor.yaml';

export function generateDictionary(fullDump: unknown, include: readonly string[], source: typeof policy.dictionary.source): string {
  if (!Array.isArray(fullDump)) throw new Error('PhotoCraft dump must be an array');
  const byId = new Map<string, unknown>();
  for (const entry of fullDump) {
    if (typeof entry?.id !== 'string' || typeof entry.label !== 'string' || typeof entry.params !== 'string') {
      throw new Error('Invalid command in PhotoCraft dump');
    }
    if (byId.has(entry.id)) throw new Error(`Duplicate PhotoCraft command ${entry.id}`);
    byId.set(entry.id, entry);
  }
  const commands = [...include].sort().map(id => {
    if (!byId.has(id)) throw new Error(`PhotoCraft dump missing included command ${id}`);
    return byId.get(id);
  });
  return JSON.stringify({ source, commands }, null, 2) + '\n';
}

async function main() {
  const { values } = parseArgs({
    options: { from: { type: 'string' }, cli: { type: 'string' }, check: { type: 'boolean' } },
  });
  if (Boolean(values.from) === Boolean(values.cli)) throw new Error('Specify exactly one of --from <dump.json> or --cli <photocraft-cli>');
  const { include, source } = policy.dictionary;
  let bytes: Uint8Array;
  if (values.from) {
    bytes = await Bun.file(values.from).bytes();
  } else {
    const run = Bun.spawnSync([values.cli!, 'commands', '--json'], { stdout: 'pipe', stderr: 'inherit' });
    if (run.exitCode !== 0) throw new Error(`PhotoCraft CLI failed (exit ${run.exitCode})`);
    bytes = run.stdout;
  }
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== source.full_dump_sha256) throw new Error(`PhotoCraft dump SHA-256 mismatch: got ${hash}, expected ${source.full_dump_sha256}`);
  const json = generateDictionary(JSON.parse(new TextDecoder().decode(bytes)), include, source);
  const output = Bun.file(new URL('../../apps/desktop/src/booth-studio/photocraft/commands.json', import.meta.url));
  if (values.check) {
    if (!await output.exists() || !Buffer.from(await output.bytes()).equals(Buffer.from(json))) {
      throw new Error('Generated PhotoCraft dictionary differs from commands.json');
    }
    console.log(`PhotoCraft dictionary verified (${include.length} commands)`);
  } else {
    await Bun.write(output, json);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
