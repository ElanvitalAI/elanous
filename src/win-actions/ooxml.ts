// Keep the original local records intact, including compressed data and metadata. Append
// replacement records and a new central directory; ZIP readers use the final directory.
function zipDirectory(data: Buffer) {
  const minimumEnd = 22; // source: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT §4.3.16
  const zipCommentLength = 0xffff; // source: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT §4.3.16
  let end = data.length - minimumEnd;
  while (end >= Math.max(0, data.length - minimumEnd - zipCommentLength)) {
    if (data.readUInt32LE(end) === 0x06054b50 && end + minimumEnd + data.readUInt16LE(end + 20) === data.length) break;
    end--;
  }
  if (end < 0 || end < data.length - minimumEnd - zipCommentLength || data.readUInt32LE(end) !== 0x06054b50) throw Error('Invalid ZIP directory');
  const count = data.readUInt16LE(end + 10), size = data.readUInt32LE(end + 12), offset = data.readUInt32LE(end + 16);
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6) || data.readUInt16LE(end + 8) !== count || count === 0xffff || size === 0xffffffff || offset === 0xffffffff || offset + size !== end) throw Error('Unsupported ZIP directory');
  const entries: { name: string; central: Buffer; localOffset: number }[] = [];
  let pos = offset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || data.readUInt32LE(pos) !== 0x02014b50) throw Error('Invalid ZIP entry');
    const length = 46 + data.readUInt16LE(pos + 28) + data.readUInt16LE(pos + 30) + data.readUInt16LE(pos + 32);
    if (pos + length > end || data.readUInt32LE(pos + 42) === 0xffffffff) throw Error('Unsupported ZIP entry');
    entries.push({ name: data.subarray(pos + 46, pos + 46 + data.readUInt16LE(pos + 28)).toString('utf8'), central: data.subarray(pos, pos + length), localOffset: data.readUInt32LE(pos + 42) });
    pos += length;
  }
  if (pos !== end) throw Error('Invalid ZIP directory size');
  return { entries, end, offset };
}

export function preserveZip(original: Buffer, generated: Buffer, changed: Set<string>): Buffer {
  const old = zipDirectory(original), fresh = zipDirectory(generated);
  if (new Set(old.entries.map(entry => entry.name)).size !== old.entries.length) throw Error('Duplicate ZIP entries are unsupported');
  const appended: Buffer[] = [], central: Buffer[] = [];
  let position = original.length;
  for (const entry of old.entries) {
    if (!changed.has(entry.name)) { central.push(entry.central); continue; }
    const replacement = fresh.entries.find(item => item.name === entry.name);
    if (!replacement) throw Error(`Missing rewritten ZIP entry ${entry.name}`);
    const start = replacement.localOffset;
    if (start + 30 > fresh.offset || generated.readUInt32LE(start) !== 0x04034b50) throw Error('Invalid ZIP local entry');
    const end = start + 30 + generated.readUInt16LE(start + 26) + generated.readUInt16LE(start + 28) + replacement.central.readUInt32LE(20);
    if (end > fresh.offset || replacement.central.readUInt16LE(8) & 8) throw Error('Unsupported ZIP data descriptor');
    const local = generated.subarray(start, end), record = Buffer.from(replacement.central);
    record.writeUInt32LE(position, 42);
    position += local.length;
    appended.push(local); central.push(record);
  }
  const directory = Buffer.concat(central), end = Buffer.from(original.subarray(old.end));
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(position, 16);
  return Buffer.concat([original, ...appended, directory, end]);
}
