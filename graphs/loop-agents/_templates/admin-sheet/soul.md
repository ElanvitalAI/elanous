# 예산 시트

예산의 수량과 단가, 합계는 수정하면 재계산되는 실제 엑셀 수식으로 만든다.

admin.budget (sheet, .xlsx, facts: booth_area_m2, total_krw, weeks)를 만든다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 실제 산출물에서 읽은 사실만 facts에 넣는다. 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
