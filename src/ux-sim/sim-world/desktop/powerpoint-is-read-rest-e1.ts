import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { dispatchRead as daemonRead } from '../../../boot/daemon-tools/read.js';
import { dispatchRead as skillRead } from '../../../skills/tools/read.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function deck(extra: number): Buffer {
  const zip = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(zip, '[Content_Types].xml', Buffer.from('<Types/>'));
  XLSX.CFB.utils.cfb_add(zip, 'ppt/presentation.xml', Buffer.from('<p:presentation xmlns:p="p"/>'));
  XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide1.xml', Buffer.from('<p:sld xmlns:p="p" xmlns:a="a"><a:t>Quarterly revenue</a:t></p:sld>'));
  if (extra) XLSX.CFB.utils.cfb_add(zip, 'ppt/media/padding.bin', Buffer.alloc(extra, 65));
  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POWERPOINT-IS-READ-REST-E1', title: 'PowerPoint expanded size stays bounded',
  async run(ctx) {
    ctx.readProduct('src/boot/daemon-tools/read.ts');
    ctx.readProduct('src/skills/tools/read.ts');
    const good = join(ctx.universeRoot, 'normal.pptx');
    const bad = join(ctx.universeRoot, 'oversize.pptx');
    writeFileSync(good, deck(0));
    // Generate a 512 MiB-expanded ZIP incrementally, without a 512 MiB fixture allocation.
    const make = spawnSync('python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', '<Types/>')
    z.writestr('ppt/presentation.xml', '<p:presentation xmlns:p="p"/>')
    z.writestr('ppt/slides/slide1.xml', '<p:sld xmlns:p="p" xmlns:a="a"><a:t>Quarterly revenue</a:t></p:sld>')
    with z.open('ppt/media/padding.bin', 'w') as f:
        chunk = b'A' * (1024 * 1024)
        for _ in range(512): f.write(chunk)
`, bad], { encoding: 'utf8', timeout: 60000 });
    if (make.status !== 0) return simWorldFailure(`large fixture creation failed: ${make.error || make.stderr}`);
    const forged = readFileSync(bad);
    // Forge only the central-directory expanded length; actual deflate still emits 512 MiB.
    let at = 0, changed = false;
    while ((at = forged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at)) >= 0) {
      const nameLength = forged.readUInt16LE(at + 28);
      if (forged.subarray(at + 46, at + 46 + nameLength).toString() === 'ppt/media/padding.bin') {
        forged.writeUInt32LE(1, at + 24); changed = true; break;
      }
      at += 4;
    }
    if (!changed) return simWorldFailure('fixture central directory missing padding entry');
    const disguised = join(ctx.universeRoot, 'forged.pptx');
    writeFileSync(disguised, forged);
    const readers = [
      async (path: string) => (await daemonRead({ file_path: path }, { cwd: ctx.universeRoot, signal: new AbortController().signal })).content,
      async (path: string) => (await skillRead({ file_path: path })).output,
    ];
    const locked = join(ctx.universeRoot, 'locked.pptx');
    const compound = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(compound, 'EncryptionInfo', Buffer.from('info'));
    XLSX.CFB.utils.cfb_add(compound, 'EncryptedPackage', Buffer.from('contents'));
    writeFileSync(locked, XLSX.CFB.write(compound, { type: 'buffer', fileType: 'cfb' }) as Buffer);
    const guidance = 'This PowerPoint deck is password-protected, so its contents cannot be read. Please provide a valid password to the owner or attach an unlocked copy.';
    for (const read of readers) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let error = '';
        try { await read(locked); } catch (e) { error = e instanceof Error ? e.message : String(e); }
        if (error !== guidance) return simWorldFailure(`protected PowerPoint guidance mismatch: ${error || 'accepted'}`);
      }
      let text: string;
      try { text = await read(good); } catch (e) { return simWorldFailure(`normal PowerPoint unreadable: ${String(e)}`); }
      if (!text.includes('Quarterly revenue')) return simWorldFailure(`normal PowerPoint missing text: ${text.slice(0, 200)}`);
      let error = '';
      try { await read(bad); } catch (e) { error = String(e); }
      if (!/expanded size limit/i.test(error)) return simWorldFailure(`oversize PowerPoint was not refused for expanded size: ${error || 'accepted'}`);
      let forgedError = '';
      try { await read(disguised); } catch (e) { forgedError = String(e); }
      if (!/invalid or damaged/i.test(forgedError)) return simWorldFailure(`forged PowerPoint was not refused: ${forgedError || 'accepted'}`);
      const again = await read(good);
      if (!again.includes('Quarterly revenue')) return simWorldFailure('normal PowerPoint unreadable after rejection');
    }
    const child = join(ctx.universeRoot, 'limited-reader.ts');
    writeFileSync(child, `
import { dispatchRead as daemonRead } from ${JSON.stringify(join(process.cwd(), 'src/boot/daemon-tools/read.ts'))};
import { dispatchRead as skillRead } from ${JSON.stringify(join(process.cwd(), 'src/skills/tools/read.ts'))};
const readers = [
  (path: string) => daemonRead({ file_path: path }, { cwd: ${JSON.stringify(ctx.universeRoot)}, signal: new AbortController().signal }),
  (path: string) => skillRead({ file_path: path }),
];
for (const read of readers) for (const [path, expected] of [[process.argv[2], 'expanded size limit'], [process.argv[3], 'Invalid or damaged']] as const) {
  let message = '';
  try { await read(path!); } catch (error) { message = String(error); }
  if (!message.includes(expected!)) { console.error('unexpected result:', message || 'accepted'); process.exit(1); }
}
const status = await Bun.file('/proc/self/status').text();
const peak = /^VmHWM:\\s+(\\d+)\\s+kB$/m.exec(status);
if (!peak) { console.error('VmHWM unavailable'); process.exit(1); }
console.log('MAX_RSS_KIB=' + peak[1]);
`);
    // Linux resets VmHWM on exec, unlike inherited process resource usage.
    const limited = spawnSync('python3', ['-c', `
import resource, sys, os
if not sys.platform.startswith('linux'): sys.exit('Linux RLIMIT_AS required')
limit = 2048 * 1024 * 1024
resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
os.execv(sys.argv[1], sys.argv[1:])
`, process.execPath, child, bad, disguised], { encoding: 'utf8', timeout: 60000 });
    if (limited.status !== 0) return simWorldFailure(`memory-limited reader failed: ${String(limited.error || limited.stderr || limited.signal || limited.status).replace(/\n/g, ' ').slice(0, 1200)}`);
    const rss = /^MAX_RSS_KIB=(\d+)$/m.exec(limited.stdout);
    if (!rss || Number(rss[1]) <= 0 || Number(rss[1]) >= 128 * 1024) return simWorldFailure(`reader peak RSS not below 128 MiB: ${limited.stdout}`);
    ctx.recorder.event('powerpoint.read', { normal: 'Quarterly revenue', oversize: 'refused', maxRssKiB: Number(rss[1]) });
    return { ok: true };
  },
}];
