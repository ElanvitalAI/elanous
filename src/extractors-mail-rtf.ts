import { decodeMailBytes } from './extractors-mail.js';
import { ATTACHMENT_MAX_BYTES } from './boot/attachment-policy.js';

const INITIAL_DICTIONARY = '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';

export function decompressMailRtf(input: Buffer): Buffer {
  if (input.length < 16) throw new Error('Invalid compressed rich text header');
  const compressedSize = input.readUInt32LE(0);
  const rawSize = input.readUInt32LE(4);
  const magic = input.readUInt32LE(8);
  if (rawSize > ATTACHMENT_MAX_BYTES || compressedSize + 4 > input.length || compressedSize < 12) throw new Error('Invalid compressed rich text size');
  const end = compressedSize + 4;
  if (magic === 0x414c454d) {
    if (end - 16 < rawSize) throw new Error('Truncated uncompressed rich text');
    return input.subarray(16, 16 + rawSize);
  }
  if (magic !== 0x75465a4c) throw new Error('Unknown compressed rich text format');
  const dictionary = Buffer.alloc(4096);
  dictionary.write(INITIAL_DICTIONARY, 'ascii');
  let position = Buffer.byteLength(INITIAL_DICTIONARY, 'ascii');
  let offset = 16;
  const output: number[] = [];
  while (offset < end && output.length < rawSize) {
    const flags = input[offset++]!;
    for (let bit = 0; bit < 8 && output.length < rawSize; bit++) {
      if ((flags & (1 << bit)) === 0) {
        if (offset >= end) throw new Error('Truncated compressed rich text literal');
        const byte = input[offset++]!;
        output.push(byte); dictionary[position] = byte; position = (position + 1) & 4095;
      } else {
        if (offset + 1 >= end) throw new Error('Truncated compressed rich text reference');
        const token = input.readUInt16BE(offset); offset += 2;
        let source = token >> 4;
        if (source === position) break;
        const length = (token & 15) + 2;
        for (let i = 0; i < length && output.length < rawSize; i++) {
          const byte = dictionary[source]!;
          output.push(byte); dictionary[position] = byte;
          source = (source + 1) & 4095; position = (position + 1) & 4095;
        }
      }
    }
  }
  if (output.length !== rawSize) throw new Error('Truncated compressed rich text body');
  return Buffer.from(output);
}

export function mailRtfText(input: Buffer): string {
  const text = input.toString('latin1');
  const stack: { skip: boolean; uc: number }[] = [{ skip: false, uc: 1 }];
  const out: string[] = [];
  let fallback = 0;
  let codepage = 'cp1252';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    let state = stack[stack.length - 1]!;
    if (c === '{') { stack.push({ ...state }); continue; }
    if (c === '}') { if (stack.length <= 1) throw new Error('Malformed rich text groups'); stack.pop(); continue; }
    if (c !== '\\') {
      if (fallback > 0) { fallback--; continue; }
      if (!state.skip && c !== '\r' && c !== '\n') out.push(decodeMailBytes(Buffer.from(c, 'latin1'), codepage));
      continue;
    }
    const next = text[++i];
    if (next === undefined) throw new Error('Malformed rich text escape');
    if (next === '*') { state.skip = true; continue; }
    if (next === "'") {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[\da-f]{2}$/i.test(hex)) throw new Error('Malformed rich text hex escape');
      i += 2;
      const bytes = [parseInt(hex, 16)];
      while (text.slice(i + 1, i + 3) === "\\'" && /^[\da-f]{2}$/i.test(text.slice(i + 3, i + 5))) {
        bytes.push(parseInt(text.slice(i + 3, i + 5), 16));
        i += 4;
      }
      const skipped = Math.min(fallback, bytes.length);
      fallback -= skipped;
      if (!state.skip && skipped < bytes.length) out.push(decodeMailBytes(Buffer.from(bytes.slice(skipped)), codepage));
      continue;
    }
    if (!/[a-z]/i.test(next)) { if (!state.skip && /[\\{}]/.test(next)) out.push(next); continue; }
    const match = /^[a-z]+-?\d* ?/i.exec(text.slice(i))!;
    i += match[0].length - 1;
    const command = /^([a-z]+)(-?\d+)?/i.exec(match[0])!;
    const word = command[1]!.toLowerCase();
    const number = command[2] === undefined ? undefined : Number(command[2]);
    if (['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer'].includes(word)) state.skip = true;
    if (word === 'ansicpg' && number) codepage = `cp${number}`;
    if (word === 'uc' && number !== undefined) state.uc = Math.max(0, number);
    if (!state.skip && word === 'u' && number !== undefined) { out.push(String.fromCharCode(number & 65535)); fallback = state.uc; }
    if (!state.skip && (word === 'par' || word === 'line')) out.push('\n');
    if (!state.skip && word === 'tab') out.push('\t');
  }
  if (stack.length !== 1) throw new Error('Malformed rich text groups');
  return out.join('').trim();
}
