import { createHash, generateKeyPairSync, sign } from 'node:crypto';
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const der = keys.publicKey.export({ type: 'spki', format: 'der' });
const id = createHash('sha256').update(der).digest().subarray(0, 16);
export const fixtureId = id.toString('hex').replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16)));
const uint = (value: number): Buffer => {
  const bytes: number[] = [];
  do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value);
  return Buffer.from(bytes);
};
const field = (tag: number, value: Buffer) => Buffer.concat([uint(tag * 8 + 2), uint(value.length), value]);
export function crxOf(zip: Buffer, rsa = false): Buffer {
  const signing = rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : keys;
  const der = signing.publicKey.export({ type: 'spki', format: 'der' });
  const id = createHash('sha256').update(der).digest().subarray(0, 16);
  const signed = field(1, id), length = Buffer.alloc(4); length.writeUInt32LE(signed.length);
  const signature = sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\0'), length, signed, zip]), signing.privateKey);
  const header = Buffer.concat([field(rsa ? 2 : 3, Buffer.concat([field(1, der), field(2, signature)])), field(10000, signed)]);
  const prefix = Buffer.alloc(12); prefix.write('Cr24'); prefix.writeUInt32LE(3, 4); prefix.writeUInt32LE(header.length, 8);
  return Buffer.concat([prefix, header, zip]);
}
/** A small stored (uncompressed) zip; `claim` overrides the unpacked size the central directory states (a zip bomb). */
export function makeZip(files: Record<string, string>, claim?: number): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(claim ?? data.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
