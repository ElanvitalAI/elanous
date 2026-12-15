import { basename, isAbsolute } from 'node:path';
import { appPolicy, defineAppCommand } from '../app-bridge.js';

export function isSafePsdName(name: string): boolean {
  const nameRules = {
    forbiddenChars: /[\\/:\0?*<>"|\u0000-\u001f\u007f]/u,
    trailingDotOrSpace: /[.\s]$/u,
    leadingDot: /^\.+/u,
    reservedDevice: /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu,
  };
  const maxLength = Math.max(1, Math.floor(appPolicy.psd.max_name_length));
  if (typeof name !== 'string' || !name || name !== name.trim() || name.length > maxLength) return false;
  if (name === '.' || name === '..' || name.includes('..')) return false;
  if (isAbsolute(name) || nameRules.forbiddenChars.test(name) || nameRules.trailingDotOrSpace.test(name)) return false;
  if (basename(name) !== name) return false;
  const ext = appPolicy.psd.extension.toLowerCase();
  const stem = name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name;
  if (!stem || nameRules.leadingDot.test(stem) || nameRules.trailingDotOrSpace.test(stem) || nameRules.reservedDevice.test(stem)) {
    return false;
  }
  return true;
}

export const exportPsd = defineAppCommand({
  id: appPolicy.psd.command,
  title: appPolicy.titles.psd,
  input: {
    type: 'object',
    properties: {
      panel: { type: 'string', enum: appPolicy.panels },
      name: { type: 'string', maxLength: Math.max(1, Math.floor(appPolicy.psd.max_name_length)) },
    },
  },
  output: {
    type: 'object',
    required: ['psd_path'],
    properties: {
      psd_path: { type: 'string' },
    },
  },
  check: args => args.name === undefined || isSafePsdName(args.name as string),
});
