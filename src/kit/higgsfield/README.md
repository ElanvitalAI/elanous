# Higgsfield client kit

## 공개 1차 출처 확인

| 항목 | 확인 결과 | 확인 날짜 · 출처 |
|---|---|---|
| 공개 API · 키 발급 | API 기본 URL은 `https://api.higgsfield.ai`. Open Higgsfield의 API keys에서 발급한 전체 값을 `Authorization: Key <api-key>`로 전달한다. 키는 워크스페이스 범위다. | 2026-12-14 · [Quick start](https://open.higgsfield.ai/quick-start), [인증](https://docs.higgsfield.ai/docs/authentication), [API 약관 §2](https://open.higgsfield.ai/terms-of-service) |
| 연결 확인 · 잔액 | `POST /estimate/higgsfield-ai/soul/v2/standard`는 작업을 제출하지 않고 USD 견적을 반환한다. 킷은 이 요청 한 건으로 API 키를 확인한다. 공개 잔액·플랜 조회 엔드포인트는 미확인이다. 견적 성공은 각 모델의 실행 권한이나 잔액을 보증하지 않는다. | 2026-12-14 · [과금·보존](https://docs.higgsfield.ai/내부 문서 `billing-and-retention`), [공개 문서 색인](https://docs.higgsfield.ai/docs/llms.txt) |
| Windows · 로그인 | 공식 CLI는 Windows를 포함해 `npm install -g @higgsfield/cli`로 설치할 수 있다. `higgsfield auth login`은 브라우저에서 OAuth 승인을 받는다. 공식 스킬 문서는 device-flow라고 부른다. 현행 Windows의 수동 장치 코드 입력 여부는 미확인이다. | 2026-12-14 · [공식 CLI](https://github.com/higgsfield-ai/cli#installation), [공식 스킬 설치](https://github.com/higgsfield-ai/skills/blob/main/INSTALL_FOR_AGENTS.md), [스킬 개발 문서](https://github.com/higgsfield-ai/skills/blob/main/CLAUDE.md) |
| 토큰 저장 · CLI 출력 | 공식 스킬 문서는 `~/.config/higgsfield/credentials.json`에 세션이 남는다고 명시한다. 구독 세션은 공식 CLI가 관리한다. 앱은 토큰을 인계받거나 KeyStore에 넣지 않는다. Windows 실제 저장 위치는 미확인이다. CLI의 `--json`은 기계용 JSON, 작업 목록은 배열이며 예제는 `status`와 `result_url`을 읽는다. `--wait`는 결과 URL을 기다린다. 인증·잔액·제출 응답의 버전별 JSON 스키마는 미확인이다. | 2026-12-14 · [스킬 개발 문서](https://github.com/higgsfield-ai/skills/blob/main/CLAUDE.md), [CLI 명령과 플래그](https://github.com/higgsfield-ai/cli#commands) |
| 이미지 생성·편집 | Grok Imagine 2.0의 `xai/grok-imagine-image-2.0`에서 프롬프트만 보내면 생성, `image_urls`를 추가하면 편집한다. 1K·2K를 지원한다. 목록 가격은 장당 $0.04–$0.08이다. | 2026-12-14 · [모델 API](https://open.higgsfield.ai/models/xai/grok-imagine-image-2.0/api-reference), [모델 가격](https://open.higgsfield.ai/models/xai/grok-imagine-image-2.0/playground) |
| 이미지→영상 (본인 키) | Seedance 2.0 의 `bytedance/seedance-2.0/image-to-video`. 시작 이미지 `image_url`과 모션 프롬프트를 보내며 4–15초다. 720p는 초당 $0.1735, 480p는 $0.0804다. 결과물의 상업 이용을 막지 않는다(이용약관 §4.4). | 2026-12-29 · [모델 API](https://open.higgsfield.ai/models/bytedance/seedance-2.0/image-to-video/api-reference), [모델 가격](https://open.higgsfield.ai/models/bytedance/seedance-2.0/image-to-video/playground), [이용약관](https://higgsfield.ai/terms-of-use-agreement) |
| 이미지→영상 (수업 좌석) | MiniMax H3 Highspeed의 `minimax/h3-highspeed/image-to-video`. 시작 이미지 `image_url`과 모션 프롬프트를 보내며 카탈로그에 4·5·10·15초가 나와 있다. 480P는 초당 $0.04, 768P는 $0.06이다. | 2026-12-14 · [모델 API](https://open.higgsfield.ai/models/minimax/h3-highspeed/image-to-video/api-reference), [모델 가격](https://open.higgsfield.ai/models/minimax/h3-highspeed/text-to-video/playground) |
| 작업·링크 만료 | 제출은 비동기다. 응답의 `request_id`와 `status_url`로 같은 API 오리진에서 폴링한다. `queued`·`in_progress`는 진행 중이고 `completed`·`failed`·`nsfw`·`canceled`는 종료 상태다. 결과는 `images[].url` 또는 `video.url`에 있다. 기본 보존은 완료 후 7일이며 응답의 `expires_at`을 확인한다. 서명 링크의 별도 TTL은 미확인이다. | 2026-12-14 · [요청 수명](https://docs.higgsfield.ai/내부 문서 `requests`), [과금·보존](https://docs.higgsfield.ai/내부 문서 `billing-and-retention`) |
| 이미지→3D GLB | 요청 문서에는 일부 3D 산출물 형식이 나온다. 공개 카탈로그와 CLI 공개 문서에서 이미지→GLB 모델 ID·입력 스키마·결과 경로는 미확인이다. 기본 정책은 `unsupported`를 반환한다. 장면의 3D 경로는 명시적으로 주입한 픽스처다. | 2026-12-14 · [공개 모델 탐색](https://open.higgsfield.ai/explore), [요청 수명](https://docs.higgsfield.ai/내부 문서 `requests`), [공식 CLI](https://github.com/higgsfield-ai/cli) |
| 구독·API 과금 | CLI는 연결한 구독 계정의 플랜 크레딧을 사용한다. CLI 작업별 비용은 `generate cost`로 확인하며 모델별 고정 환산은 미확인이다. 공개 API는 별도의 선불 잔액에서 성공 건을 차감한다. | 2026-12-14 · [CLI 도움말](https://higgsfield.ai/creator-hub/help-center/integrations/how-do-i-access-higgsfield-via-cli), [가격표](https://open.higgsfield.ai/pricing), [과금·보존](https://docs.higgsfield.ai/내부 문서 `billing-and-retention`) |
| 앱의 대리 호출 | API 약관 §3–4는 기능을 추가하는 개발자 앱을 통한 호출을 조건부 허용한다. 키를 공개 코드에 넣거나 API를 직접 노출하거나 독립 서비스로 재판매하는 것은 제한된다. 최종 사용자 계약과 공급자별 제한이 적용된다. 데스크톱 배포 방식의 적합성은 미확인이다. | 2026-12-14 · [API 약관](https://open.higgsfield.ai/terms-of-service), [이용약관 §11](https://higgsfield.ai/terms-of-use-agreement) |

## 킷 사용 범위

- API 키는 호출자가 주입한 `KeyStore`에 저장한다. 구독 세션은 공식 CLI가 직접 관리하며 KeyStore로 인계하지 않는다. 공식 문서가 자격 파일 저장을 명시하나 KeyStore 주입 계약은 확인되지 않았다 ([공식 스킬 문서](https://github.com/higgsfield-ai/skills/blob/main/CLAUDE.md)); 따라서 디스크 저장 없는 구독 인증을 보장하지 않는다. `mode: 'subscription'`을 명시하면 CLI를 실행한다.
- 대화형 터미널에서는 로그인 입출력을 사용자에게 직접 인계한다. 헤드리스에서는 `login-interaction-required`와 `loginCommand`를 반환한다. 사용자가 같은 계정·환경의 터미널에서 명령을 실행해 승인한 뒤 `check()`를 다시 호출한다. 코드를 앱 로그나 KeyStore에 전달하지 않는다.
- `HiggsfieldClient`에는 생성된 미디어를 저장할 기존 디렉터리를 전달한다. 참고 이미지는 HTTPS URL 또는 API 키 모드에서 MIME 타입이 지정된 Blob을 사용할 수 있다. Blob은 공식 서명 업로드를 거친다. 다운로드 요청에 API 키를 전달하지 않는다. [파일 업로드](https://docs.higgsfield.ai/내부 문서 `file-uploads`)
- 관측 이벤트에는 작업 종류와 단계만 들어간다. 공급자 오류 본문·결과 URL은 반환하지 않는다. 정책의 폴링 상한 안에서 작업을 조회하고 파일 크기와 헤더를 확인한 뒤 이름을 확정한다. 로컬 폴링이 끝나도 원격 작업은 계속될 수 있다.

## HQ Windows 실물 확인

저장소 루트의 PowerShell 7.2 이상에서 실행한다. HQ 검증용 키와 가상 이미지 프롬프트를 사용한다. `png/jpg/webp` 중 하나와 `mp4`를 임시 폴더에 각각 한 건 저장한다. 공개 단가 기준 1K 이미지 $0.04와 10초 720p 영상 약 $1.74, 합계 약 $1.78다. [이미지 단가](https://open.higgsfield.ai/models/xai/grok-imagine-image-2.0/playground), [영상 단가](https://open.higgsfield.ai/models/bytedance/seedance-2.0/image-to-video/playground)

```powershell
$env:HF_HQ_FIXTURE_KEY = Read-Host 'Higgsfield HQ test API key' -MaskInput
try {
  @'
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HiggsfieldAuth } from "./src/kit/higgsfield/auth.ts";
import { HiggsfieldClient } from "./src/kit/higgsfield/client.ts";
const key = process.env.HF_HQ_FIXTURE_KEY;
delete process.env.HF_HQ_FIXTURE_KEY;
const values = new Map();
const keyStore = { get: async slot => values.get(slot), set: async (slot, value) => { values.set(slot, value); } };
const auth = new HiggsfieldAuth({ keyStore });
const connection = await auth.connectApiKey(key);
console.log("check", connection);
if (!connection.ok) process.exit(1);
const client = new HiggsfieldClient(auth, await mkdtemp(join(tmpdir(), "higgsfield-hq-")));
const image = await client.generateImage({ prompt: "A fictional exhibition booth with a blue wall and white counter", size: "1k" });
console.log("image", image);
if (!image.ok) process.exit(1);
const mime = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" }[image.format];
const video = await client.imageToVideo({
  image: new Blob([await readFile(image.file)], { type: mime }),
  prompt: "Slowly tour this fictional booth", seconds: 10,
});
console.log("video", video);
if (!video.ok) process.exit(1);
'@ | bun run -
} finally {
  Remove-Item Env:HF_HQ_FIXTURE_KEY
}
```

Windows에서 공식 CLI의 설치만 확인하려면 `npm install -g @higgsfield/cli; higgsfield version`을 실행한다. 기대 출력은 CLI 버전이다. 구독 연결은 `higgsfield auth login`에서 브라우저 승인을 마친 뒤 `higgsfield account status --json`으로 확인한다. 앱의 구독 모드에서도 같은 CLI 세션을 사용한다. GLB 실물 검증은 공급자 확인이 먼저다.

### HQ Windows 구독 확인

HQ 검증용 구독 계정으로 브라우저에서 승인한다. 아래 코드는 임시 폴더에 이미지와 MP4를 한 건씩 저장하고 결과 요약만 출력한다. 로그인과 상태 확인에는 생성 크레딧이 들지 않는다. 유료 작업 전 `higgsfield generate cost nano_banana_2 --resolution 1k`와 `higgsfield generate cost kling3_0 --duration 10 --mode std --sound off`로 현재 계정의 예상 크레딧을 확인한다. [공식 CLI 명령](https://github.com/higgsfield-ai/cli#commands)

```powershell
@'
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HiggsfieldAuth } from "./src/kit/higgsfield/auth.ts";
import { HiggsfieldClient } from "./src/kit/higgsfield/client.ts";
const keyStore = {
  get: async () => { throw new Error("Unexpected KeyStore read"); },
  set: async () => { throw new Error("Unexpected KeyStore write"); },
};
const auth = new HiggsfieldAuth({ keyStore, mode: "subscription" });
const status = await auth.check();
const connected = status.ok ? status : await auth.connectSubscription();
console.log("check", connected);
if (!connected.ok) process.exit(1);
const client = new HiggsfieldClient(auth, await mkdtemp(join(tmpdir(), "higgsfield-subscription-hq-")));
const image = await client.generateImage({ prompt: "A fictional booth with a blue wall and white counter" });
console.log("image", image);
if (!image.ok) process.exit(1);
const mime = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" }[image.format];
const video = await client.imageToVideo({
  image: new Blob([await readFile(image.file)], { type: mime }),
  prompt: "Slowly tour this fictional booth",
});
console.log("video", video);
if (!video.ok) process.exit(1);
'@ | bun run -
```
