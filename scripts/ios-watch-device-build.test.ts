import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 와치 앱을 기기용으로 서명하면 Apple 팀에 새 앱 ID 가 등록된다. 설치·발행 스크립트는 모두 `-allowProvisioningUpdates` 로
// 돌기 때문에, 기본 기기용 빌드에는 와치가 들지 않아야 한다. 넣을 때만 `ELANOUS_WATCH_ON_DEVICE=YES` 를 준다.
const project = readFileSync(join(import.meta.dir, '../apps/ios/ElanousiOS/ElanousiOS.xcodeproj/project.pbxproj'), 'utf8');

function settingsOf(bundleId: string): string[] {
  return [...project.matchAll(/buildSettings = \{\n([\s\S]*?)\n\t\t\t\};/g)].map(m => m[1]!)
    .filter(body => body.includes(`PRODUCT_BUNDLE_IDENTIFIER = ${bundleId};`));
}

test('the watch app is neither signed nor embedded in a device build unless asked for', () => {
  const phone = settingsOf('com.elanvitalai.elanous.ios'), watch = settingsOf('com.elanvitalai.elanous.ios.watchkitapp');
  expect([phone.length, watch.length]).toEqual([2, 2]);
  for (const body of [...phone, ...watch]) expect(body).toContain('ELANOUS_WATCH_ON_DEVICE = NO;');
  for (const body of phone) {
    expect(body).toContain('"EXCLUDED_SOURCE_FILE_NAMES[sdk=iphoneos*]" = "$(ELANOUS_WATCH_LEFT_OUT_$(ELANOUS_WATCH_ON_DEVICE))";');
    expect(body).toContain('ELANOUS_WATCH_LEFT_OUT_NO = ElanousWatch.app;');
  }
  for (const body of watch) expect(body).toContain('"CODE_SIGNING_ALLOWED[sdk=watchos*]" = "$(ELANOUS_WATCH_ON_DEVICE)";');
});
