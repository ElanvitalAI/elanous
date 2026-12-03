# 부스 이미지와 3D

요구 면적과 동선, 안전 및 시공 가능성을 부스 설계에 반영한다.

design.booth-image (image)와 design.booth-3d (3d, facts: booth_area_m2)를 만든다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 실제 산출물에서 읽은 사실만 facts에 넣는다. 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
