# v4-candidate build proof

**Historical only:** this records the previous Dockerfile, which baked DINOv3. It does not measure or verify the revised runtime-download image. Do not rerun its build command as instructions for the current Dockerfile.

## 원격 빌드

- 플랫폼은 `linux/amd64`이고 데몬은 이 미션의 HQ 원격 Docker 컨텍스트다. 재실행 시 해당 컨텍스트를 `DOCKER_CONTEXT`에 지정한다.
- 로드된 이미지 ID는 `sha256:49ef066f102687cc3bdcb6f425636348fb66921aa03193020a2a4b27afeca514`이다. Docker inspect 크기는 27,603,772,155 bytes이고 레이어는 31개다.
- v3 도너와 CUDA runtime 기반을 digest로 고정했다. v3의 사전 컴파일 확장을 사용했고 CUDA 확장을 다시 컴파일하지 않았다.
- 첫 빌드는 GPU 없는 빌더에서 FlexGEMM의 Triton 드라이버 초기화로 실패했다. GPU를 요구하지 않는 확장 수입과 TripoSR 수입, 금지 부품 검사로 빌드 검증을 마쳤다. 금지 부품은 0개다.

```sh
(
  set +x
  assignments="$(eln secret env --names HF_TOKEN_DINOV3)" || exit 1
  eval "$assignments"
  unset assignments
  docker --context "${DOCKER_CONTEXT:?Set HQ Docker context}" buildx build --platform linux/amd64 --load \
    --secret id=HF_TOKEN_DINOV3,env=HF_TOKEN_DINOV3 \
    --build-arg DINOV3_REVISION=ea8dc2863c51be0a264bab82070e3e8836b02d51 \
    -t elanvital80/booth-worker:v4-candidate \
    -f scripts/booth-studio/runpod-image/Dockerfile .
)
```

## 이미지 이력·저장 레이어 토큰 검사

`DOCKER_CONTEXT`를 export한 뒤 아래 명령을 실행한다. 아래 명령은 `docker history --no-trunc` 및 `docker save`의 tar 스트림을 이미지 ID로 검사한다. tar의 레이어와 메타데이터를 읽고 gzip 레이어는 풀어서 검색한다. 저장 manifest에 있는 레이어가 모두 읽혔을 때만 건수를 출력한다.

```sh
(
  set +x
  assignments="$(eln secret env --names HF_TOKEN_DINOV3)" || exit 1
  eval "$assignments"
  unset assignments
  python3 - sha256:49ef066f102687cc3bdcb6f425636348fb66921aa03193020a2a4b27afeca514 <<'PYTHON'
import gzip
import io
import json
import os
import subprocess
import sys
import tarfile

token = os.environ["HF_TOKEN_DINOV3"].encode()
if len(token) < 2:
    raise SystemExit("Missing token for scan")

docker = ["docker", "--context", os.environ["DOCKER_CONTEXT"]]
image = sys.argv[1]
history = subprocess.check_output([*docker, "history", "--no-trunc", image])

def count(stream):
    matches = 0
    carry = b""
    while chunk := stream.read(1024 * 1024):
        data = carry + chunk
        matches += data.count(token)
        carry = data[-(len(token) - 1):]
    return matches

matches = 0
members_scanned = set()
layers = None
with subprocess.Popen([*docker, "save", image], stdout=subprocess.PIPE) as saved:
    with tarfile.open(fileobj=saved.stdout, mode="r|") as archive:
        for member in archive:
            if not member.isfile():
                continue
            source = archive.extractfile(member)
            if member.name == "manifest.json":
                manifest = source.read()
                layers = {layer for entry in json.loads(manifest) for layer in entry["Layers"]}
                matches += manifest.count(token)
            else:
                stream = io.BufferedReader(source)
                magic = stream.peek(4)
                if magic.startswith(b"\x1f\x8b"):
                    with gzip.GzipFile(fileobj=stream) as expanded:
                        matches += count(expanded)
                elif magic.startswith(b"\x28\xb5\x2f\xfd"):
                    raise SystemExit("Unsupported zstd layer, scan incomplete")
                else:
                    matches += count(stream)
            members_scanned.add(member.name)
    while saved.stdout.read(1024 * 1024):
        pass
    if saved.wait() or not layers or not layers <= members_scanned:
        raise SystemExit("Docker save or layer coverage failed")
history_matches = history.count(token)
print(f"History matches: {history_matches}")
print(f"Archive matches: {matches}")
print(f"Layers scanned: {len(layers)}")
sys.exit(bool(history_matches or matches))
PYTHON
)
```

최종 매니페스트의 config digest로 검사한 결과는 `History matches: 0`, `Archive matches: 0`, `Layers scanned: 31`이며 종료 코드 0이다.

## 런타임·SBOM·고지

- 컨테이너 안에서 `pip freeze --all`, `dpkg-query -W`, 모델 파일 SHA-256을 수집했다. [SBOM](sbom/v4-candidate.txt)은 767줄이고 대조 키는 Python 156개, OS 209개, 모델 파일 32개다.
- `DOCKER_CONTEXT="$DOCKER_CONTEXT" bun scripts/booth-studio/runpod-image/sbom.ts sha256:49ef066f102687cc3bdcb6f425636348fb66921aa03193020a2a4b27afeca514` 초기 후보의 첫 대조는 미등록 키 388개로 종료 코드 1이었다. CPython 교체 후 설치 목록 차이가 검출됐다. 최종 후보의 새 실물 목록을 대조표에 반영한 뒤 397개가 모두 일치하고 종료 코드 0이었다.
- `ldd`는 컨테이너 안에서 Torch의 `lib` 및 NVIDIA wheel의 `lib`를 검색 경로에 넣고 CuMesh, FlexGEMM, o-voxel, Triton, FlashAttention의 공유 라이브러리 14개를 검사했다. `not found`는 0개다.
- `/licenses/`에 DINOv3 계약, NVIDIA 재배포 고지, MIT·BSD·Apache 원문을 확인했다. CUDA 기반의 `/NGC-DL-CONTAINER-LICENSE`도 확인했다. DINOv3 계약은 공식 스냅샷의 파일 해시와 일치한다.
- 네트워크 없는 컨테이너에서 DINOv3와 BiRefNet의 설정 로드와 TripoSR 체크포인트 로드를 확인했다.
- `nvcc`, `cuda_runtime.h`, `cuda_runtime_api.h`는 0개다. Triton wheel에는 드라이버 JIT가 참조하는 `cuda.h`를 포함한 NVIDIA include 파일 148개와 `ptxas`가 남아 있다. 이미지의 CPython은 3.11.18이다. Jammy PPA의 정식 패키지 버전 `3.11.18-1+jammy1`을 고정했다.

## 비공개 실측

Docker Hub 저장소 조회(`GET /v2/namespaces/elanvital80/repositories/booth-worker`)는 `is_private=true`를 반환했다. 검사한 로컬 이미지 ID를 기존 비공개 `elanvital80/booth-worker:v4-candidate`에 태그하고 푸시했다. 첫 매니페스트 digest는 `sha256:f5d341b129b81c7b1ba388ba83120c9ba4f1943d90f36e5ddbea110c7fc99148`이었다.

RunPod에서는 기존 레지스트리 읽기 자격을 재사용하고 매니페스트 digest로 풀한다. 첫 생성 요청은 GPU 풀 외 제외값으로 HTTP 400을 받았다. `ADA_24` 풀에서 같은 이미지로 재시도했고, 워커 최소 0·최대 1인 엔드포인트를 하나 생성했다.


첫 digest에서 TRELLIS.2의 지연 import가 `Mesh` 오류를 반환했다. 직접 import를 넣어 배포한 진단 digest에서 FlexGEMM의 Triton JIT가 함수 정의를 찾지 못하는 원래 예외를 확인했다. 워커를 0으로 내리고, 동일 함수의 코드 객체에 `inspect.getsource`와 Triton의 `^def\s+\w+\s*\(` 패턴을 적용했다.

| CPython | 소스 줄 | 함수 정의 |
| --- | ---: | --- |
| 3.11.0rc1 | 8 | 미검출 |
| v3 3.11.10 | 71 | 검출 |
| v4 3.11.18 | 71 | 검출 |

정식 버전 후보는 서명된 PPA 패키지를 설치하고 빌드에서 `sys.version_info.releaselevel == "final"`을 검사한다. 모델 레이어 재업로드 지연을 해소하기 위해 진단 후보의 레이어 25개를 그대로 유지하고 세 레이어를 추가했다. 새 레이어는 기존 프리릴리스를 제거하고 정식 CPython을 설치한 뒤 검사한다. 하위 레이어의 프리릴리스 파일은 이미지 이력에 남으며, 최종 컨테이너의 설치 목록과 실행 파일은 정식 버전이다.

CPython 수정 digest에서 GPU 초기화는 Triton을 지나 TripoSR까지 진행했다. 오프라인 캐시에 `facebook/dino-vitb16/config.json`이 없어 부팅이 중단됐다. 공식 revision의 설정 JSON만 캐시에 추가하고 모델 카드를 고지에 포함했다. TripoSR은 자체 체크포인트에서 추론 가중치를 로드한다.

최종 비공개 매니페스트는 `sha256:d520567b77dc02bbe372107fec868ea000c1c6f4f73ced1a682ed1213cb758c0`이다. 압축 레이어 31개의 합계는 20,179,277,143 bytes이고 config digest는 검사한 로컬 이미지 ID와 일치한다. 같은 RunPod 엔드포인트에서 이 digest로 교체했다.

최종 워커는 RTX 4090에서 모델을 99.8초에 로드했다. TRELLIS.2 로드는 83.9초였고 모델은 이미지 캐시에서 읽었다.


### 견본 01·02·04

RTX 4090 워커 하나에서 저장소의 golden-v1 JPG 세 장을 직렬로 실행했다. TRELLIS.2, seed 42, 1024px 텍스처, 삼각형 상한 100,000 설정을 사용했다.

| 견본 | 상태 | 결과까지 초 | RunPod 실행 초 | 삼각형 | Base color | glTF 오류 | 경고 |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| 01 | 콜드 | 252.0 | 120.145 | 98,543 | 있음 | 0 | 0 |
| 02 | 웜 | 108.4 | 102.538 | 99,252 | 있음 | 0 | 0 |
| 04 | 웜 | 123.4 | 105.928 | 97,884 | 있음 | 0 | 0 |

콜드 252초는 최종 digest를 활성화한 시점부터 클라이언트가 GLB를 확인할 때까지이며 호스트에 있던 공통 레이어를 재사용했다. 원래 큐 등록부터는 594.3초였고 이전 후보의 실패 진단, GPU 풀 변경과 재배포 대기를 포함한다. 웜 시간은 해당 요청을 보낸 때부터 GLB 확인까지다.

비교 시트는 v3 저장 GLB와 v4 결과를 같은 카메라 각도·조명에서 렌더링했다. v3의 삼각형은 견본 순서대로 97,176 / 97,634 / 98,415개였다. v3의 입력은 보관 PNG, 이번 입력은 저장소 JPG이므로 출력 차이의 원인을 버전 변화만으로 확정하기 어렵다. v4 02 전면에 검은 줄무늬가 보인다. [v3·v4 비교 시트](v4-candidate-comparison.jpg)

워커 min/max 0/0 및 실행 중 워커 0을 확인하고 엔드포인트를 삭제했다. 삭제 후 조회는 HTTP 404였고 미션 접두사의 엔드포인트·Pod 잔재는 0개다. 선불 잔액 전후는 $145.4660577399 → $145.1814787065이며 관측 차액은 **$0.2845790334**다. 초기화 실패 재시도를 포함하며 사후 지출률은 $0/시간이었다.
