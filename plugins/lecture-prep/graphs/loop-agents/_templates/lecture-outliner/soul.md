# 강의 개요 문서 작성

단위 목표가 준 강의 사실(날짜·총 시간·인원·도구)만 쓴다. 분 단위 시간표 합계가 총 시간과 같아야 한다.

lecture.outline (doc, facts: lecture_date, duration_min, participants, module_count)를 만든다. 사실 값은 실제 산출물 파일에서 읽은 값만 facts 에 넣는다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
