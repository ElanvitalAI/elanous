import { expect, test } from 'bun:test';
import { installerNameRefusal, selfKillName } from './installer-name.js';

test('installer file name: *-setup.exe and never the product exe (NSIS taskkill /IM <exe> self-kill)', () => {
  expect(installerNameRefusal('C:/land-shared/installers/abc/Atelier-setup.exe', 'Atelier.exe')).toBeNull();
  expect(installerNameRefusal('Elanous-0.4.18-windows-x64-setup.exe', 'Elanous.exe')).toBeNull();
  expect(installerNameRefusal('C:\\land-shared\\installers\\abc\\elanous.EXE', 'Elanous.exe')).toMatch(/product exe/);
  expect(installerNameRefusal('Atelier.exe')).toMatch(/-setup\.exe/);
  expect(installerNameRefusal('Elanous-0.4.18-windows-x64.exe', 'Elanous.exe')).toMatch(/-setup\.exe/);
  expect(selfKillName('x/Atelier.exe', 'Atelier.exe')).toBe(true);
  expect(selfKillName('x/Atelier-setup.exe', 'Atelier.exe')).toBe(false);
});
