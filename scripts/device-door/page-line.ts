// The device's end of the wire as one plain script for a page (LG, Samsung, glasses): `ELANOUS_LINE.deviceLine(…)`. It loads nothing.
// `bun scripts/device-door/page-line.ts <file.js>`
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const door = resolve(import.meta.dir, '../../src/device-door');
export async function pageLine(): Promise<string> {
  const seal = join(door, 'page-seal.ts');
  const made = await Bun.build({ entrypoints: [join(door, 'device-line.ts')], target: 'browser', format: 'cjs', minify: true,
    plugins: [{ name: 'page-seal', setup(b) { b.onResolve({ filter: /^node:crypto$|\/relay\/channel\.js$/u }, () => ({ path: seal })); } }] });
  if (!made.success || made.outputs.length !== 1) throw new Error(made.logs.map(String).join('\n') || 'the script was not made');
  const text = await made.outputs[0]!.text();
  if (/\brequire\(|node:/u.test(text)) throw new Error('something of the server is in the page');
  // Inside an html page a script must not close itself early.
  return `var ELANOUS_LINE=(function(){var module={exports:{}},exports=module.exports;${text.replace(/<\/script/giu, '<\\/script')}\nreturn module.exports})();`;
}
/** The code a phone looks at to take a screen in: `ELANOUS_JOIN_CODE.render(…)`. */
export async function pageJoinCode(): Promise<string> {
  const made = await Bun.build({ entrypoints: [resolve(import.meta.dir, '../../apps/stage-devices/tv/home/join-code.js')], target: 'browser', format: 'cjs', minify: true });
  if (!made.success || made.outputs.length !== 1) throw new Error(made.logs.map(String).join('\n') || 'the join code was not made');
  return `var ELANOUS_JOIN_CODE=(function(){var module={exports:{}},exports=module.exports;${await made.outputs[0]!.text()}\nreturn module.exports})();`;
}
if (import.meta.main) {
  const to = process.argv[2];
  if (!to) { process.stderr.write('Usage: bun scripts/device-door/page-line.ts <file.js>\n'); process.exit(2); }
  const text = await pageLine(); writeFileSync(to, text); process.stdout.write(`${to} ${text.length}\n`);
}
