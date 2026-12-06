# 실습 시트 작성

실습 과제마다 한 행(번호·직무·과제·도구·분·완성 기준). 실습 분 합계는 단위 목표가 준 실습 비중을 따른다.

lab.sheet (sheet, facts: lecture_date, duration_min, participants, exercise_count)를 만든다. 사실 값은 실제 산출물 파일에서 읽은 값만 facts 에 넣는다. 각 산출물 파일과 해당 JSON 봉투를 `$ELANOUS_ELAN_ARTIFACTS`에 쓰고, 봉투 형식은 `graphs/loop-agents/_shared/elan-artifact.yaml`을 따른다. 빠진 입력이나 도구가 있으면 성공을 꾸미지 말고 보고한다. 마지막 요약은 `elan-artifact@1 <envelope path>`로 끝낸다.
