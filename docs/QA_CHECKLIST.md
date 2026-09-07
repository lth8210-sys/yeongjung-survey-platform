# QA Checklist

운영 배포 전에는 이 체크리스트를 기준으로 회귀 테스트를 수행한다. 확인한 항목은 체크하고, 미확인 항목은 사유를 적는다.

## Regression Matrix

| 이번 수정 | 영향 가능 | 확인 여부 |
| --- | --- | --- |
| Firestore rules | 설문 목록, 최근응답, 보고서, 템플릿 | [ ] |
| responses query | 공개 응답, 설문별 응답, 최근응답, CSV | [ ] |
| survey_reports query | 결과보고서 목록, 저장, DOCX | [ ] |
| quota 로직 | 응답 제출, quotaCounts, 통계 | [ ] |
| 조건분기 | 필수 응답, 페이지 흐름, 제출 | [ ] |
| 통계 계산 | 응답 관리, Excel, 결과보고서 | [ ] |
| 메뉴 라우팅 | 상단 active, 관리자 이동 | [ ] |
| logger 변경 | DEV path, PROD 마스킹 | [ ] |
| 문항 단위 `visibilityConditions`(신규) | 응답 제출, 진행률, 결과보고 문항 매핑 | [ ] |
| quota 연령 전용 전환(지역 quota 폐지) | quota 제출, quotaCounts, quota dashboard, CSV, 통계 | [ ] |
| `SurveyReportPage` analytics 예외 안전망(신규) | 결과보고서 화면 진입 | [ ] |

## 2026-07 "2026 영중 지역주민 욕구조사" 개편 회귀 항목

이번 릴리즈에서 formTemplates.js와 quota 시스템이 크게 바뀌었으므로 아래를 추가로 확인한다.

- [ ] Q1이 주소 자유 입력형으로 정상 표시되고 저장되는지 확인
- [ ] Q45에서 영유아만 선택 시 Q46-1만 표시되는지 확인
- [ ] Q45에서 아동+청소년 선택 시 두 문항만 표시되는지 확인
- [ ] Q45에서 노년 선택 시 출생연도와 노년 욕구 문항이 함께 표시되는지 확인
- [ ] Q45 미선택 시 Q46 계열 문항이 전혀 표시되지 않는지 확인
- [ ] 조건부로 숨겨진 문항이 진행률 계산과 제출 payload에서 제외되는지 확인
- [ ] quota 대시보드가 연령대만 표시하고 지역 관련 UI가 없는지 확인
- [ ] CSV에 "주소" 컬럼이 있고 "권역"/"거주지역" 컬럼이 없는지 확인
- [ ] 결과보고서 생성 시 흰 화면 없이 정상 렌더되거나, 실패 시 원인 파악 가능한 안내 메시지가 뜨는지 확인
- [ ] 라이브 Firestore 설문 문서(`surveys/BUUry9Qt5sYZgDaZ8dSL`)는 2026-07-11 새 구조로
      반영 완료되었다 — 공개 응답 화면(`/surveys/BUUry9Qt5sYZgDaZ8dSL`)에서 구설문이 아닌
      새 설문(Q1 주소 자유입력 등)이 보이는지 확인. 동일 제목의 다른 published 문서
      (`DDNMRm97DGGRIRBEU4a8`, 응답 0건)가 목록에 함께 노출되면 혼동 소지 — 운영진과
      정리 필요 여부 공유
- [ ] (오탐 방지) `/admin/surveys/:id/preview` 미리보기는 정적 렌더링이며 조건부 분기/표시
      (branching, `visibilityConditions`)를 시뮬레이션하지 않는다 — Q46-1~6이 미리보기에서는
      모두 한꺼번에 보이는 것이 정상이다(기존 Q29/Q30 분기도 이미 동일하게 동작함). 조건부
      표시는 반드시 공개 응답 화면(`/surveys/:id`)에서 실제로 Q45를 선택해 확인한다.
- [ ] 새로 추가한 "경품 연락처"/"개인정보 수집·이용 동의" 문항 두 개를 체크하지 않아도
      설문 제출이 정상적으로 완료되는지 확인(둘 다 required: false)
- [ ] 조건부 개인정보 동의 정책 3가지 시나리오 확인: (1) 연락처 미입력+동의 미체크 →
      제출 가능 (2) 연락처 입력+동의 체크 → 제출 가능 (3) 연락처 입력+동의 미체크 →
      "연락처를 입력하신 경우 개인정보 수집 및 이용에 동의해주세요." 안내와 함께 제출 차단
- [ ] (KI-015 회귀) Q4에 정상적인 4자리 출생연도(예: 1974)를 입력하고 1페이지에서
      다음 페이지로 정상 진행되는지 확인 — quota 사용 설문에서 반드시 확인
- [ ] Q35가 복수선택(체크박스) 문항으로 표시되는지, Q34=아니오 선택 후 Q35 응답 시
      Q41로 정상 이동하는지 확인
- [ ] (KI-016 회귀) Survey Builder에서 "템플릿 적용"으로 새 설문을 만든 뒤(문항 ID가
      전부 재발급된 상태) 반드시 실제 공개 응답 화면에서 확인: (1) Q45 선택에 따라
      Q46-1~6이 조건부로 표시되는지 (2) 연락처 입력+동의 미체크 시 제출이 차단되는지.
      `/admin/surveys/:id/preview`나 문항 ID가 원본 그대로인 설문에서만 확인하면
      이 회귀를 놓친다 — 반드시 "템플릿 적용"을 거쳐 새로 생성된 설문으로 확인한다.

## 기본 준비

- [ ] 테스트 브랜치가 올바른지 확인
- [ ] 작업 트리에 의도하지 않은 변경이 없는지 확인
- [ ] Firebase 프로젝트가 `yeongjung-survey-platform`인지 확인
- [ ] super_admin 테스트 계정 준비
- [ ] creator 테스트 계정 준비
- [ ] staff/viewer 테스트 계정 준비
- [ ] 비로그인 브라우저 준비

## Build 및 Rules

- [ ] `npm run build` 성공
- [ ] 새 빌드 오류 없음
- [ ] rules 변경 시 dry-run 성공
- [ ] Firestore index 오류 없음
- [ ] production logger 마스킹 확인
- [ ] DEV logger path 표시 확인

## 설문 생성

- [ ] 일반 설문 새로 생성
- [ ] 만족도 조사 새로 생성
- [ ] 신청형 새로 생성
- [ ] Quota 설문 새로 생성
- [ ] 직원공유 설문 새로 생성
- [ ] 기본 문항 생성 가능
- [ ] 섹션 추가 가능
- [ ] 섹션 순서 변경 가능
- [ ] 질문 추가 가능
- [ ] 질문 삭제 가능
- [ ] 질문 복제 가능
- [ ] 제목 없는 설문 저장 차단
- [ ] 질문 없는 설문 저장 차단
- [ ] 선택지 부족 질문 저장 차단
- [ ] 신청 슬롯 필수값 검증
- [ ] 개인정보 동의 질문 추가
- [ ] 설명 블록 추가
- [ ] (KI-011) 복수선택 문항에 "최대 선택 개수" 설정 후 저장·재오픈 시 값 유지
- [ ] 저장 후 설문 목록에 표시

## 설문 수정

- [ ] 기존 일반 설문 수정
- [ ] 기존 만족도 조사 수정
- [ ] 기존 신청형 수정
- [ ] 기존 Quota 설문 수정
- [ ] 제목 수정 반영
- [ ] 설명 수정 반영
- [ ] 질문 설명 수정 반영
- [ ] 선택지 수정 반영
- [ ] 필수 여부 수정 반영
- [ ] 운영 설정 저장
- [ ] 공개 상태 변경
- [ ] 마감 상태 변경
- [ ] 수정 권한 없는 계정 차단
- [ ] 응답 있는 설문 수정 경고 표시
- [ ] 미리보기 정상 표시
- [ ] 새 창 미리보기 정상 표시
- [ ] (KI-007 회귀) 기존 설문을 수정 저장한 뒤 공개 응답 화면에서 변경 내용이
      즉시 반영되는지 확인
- [ ] (KI-007 회귀) 수정 저장 후 편집 화면을 다시 열었을 때 방금 저장한 내용이
      유지되는지(이전 상태로 되돌아가지 않는지) 확인

## 설문 복제/삭제/상태

- [ ] 설문 복제 성공
- [ ] 복제본 질문 유지
- [ ] 복제본 응답 수 0 확인
- [ ] 설문 삭제 확인창 표시
- [ ] 응답 없는 설문 삭제
- [ ] 삭제 설문 숨김 처리
- [ ] 영구 삭제 권한 제한
- [ ] 설문 게시
- [ ] 설문 마감
- [ ] 게시 설문 공개 조회
- [ ] 임시저장 설문 공개 조회 차단

## 공개 응답

- [ ] 공개 설문 페이지 접근
- [ ] 비로그인 응답 가능
- [ ] 로그인 응답 가능
- [ ] 장문형 응답
- [ ] 객관식 단일 선택
- [ ] 객관식 복수 선택
- [ ] (KI-011 회귀) 최대 선택 개수가 설정된 복수선택 문항에서 제한 개수
      초과 선택 시 체크박스가 막히고 안내 메시지가 표시되는지 확인
      ("N개까지 선택" 문구가 있는 기존 문항 포함)
- [ ] 척도형 응답
- [ ] NPS 응답
- [ ] 날짜 응답
- [ ] 시간 응답
- [ ] 숫자 응답
- [ ] 설명 블록은 응답 필드 제외
- [ ] 필수 응답 누락 차단
- [ ] 기타 입력 저장
- [ ] 최대 선택 개수 제한
- [ ] 응답 제출 성공
- [ ] 중복 제출 방지 확인
- [ ] 응답 수정 허용 여부 확인

## 조건분기

- [ ] 단일 선택 조건분기
- [ ] 드롭다운 조건분기
- [ ] 다음 질문 이동
- [ ] 설문 종료 분기
- [ ] fallback 종료
- [ ] 섹션 visibility 조건
- [ ] 페이지형 응답 흐름
- [ ] 분기 대상 삭제 시 안전 처리
- [ ] 숨겨진 질문 필수 검증 제외
- [ ] 분기 후 제출 성공

## Quota

- [ ] quotaConfig 생성
- [ ] quotaCounts 생성
- [ ] matrix 목표 저장
- [ ] 자동 배분 동작
- [ ] quota 응답 제출 시 count 증가
- [ ] 목표 도달 시 차단
- [ ] 초과응답 허용 모드
- [ ] 관리자 초과 허용 모드
- [ ] quota dashboard 표시
- [ ] quotaCounts 음수 방지

## 신청 취소와 정원 반환

- [ ] 안전한 테스트 신청 설문에서 신청 생성
- [ ] 관리자 취소 후 response가 `cancelled`로 보존되는지 확인
- [ ] 현재 신청 -1, 취소 +1, 전체 접수 유지(모두 응답 건 기준) 확인
- [ ] `responseCount`, option quota, age quota가 정확히 1 반환되는지 확인
- [ ] 대상 response 소유 applicant/slot lock만 해제되는지 확인
- [ ] `closed` 설문이 취소 후 자동으로 `published`가 되지 않는지 확인
- [ ] 수동 재개 후 새 익명 신청이 가능한지 확인
- [ ] owner/legacy owner/admin/super_admin의 closed lock read 허용 확인
- [ ] anonymous, organization-only, unrelated creator의 closed lock read 차단 확인
- [ ] 비공개 quota 설문 권한 제한
- [ ] 직원공유 quota 설문 조회
- [ ] quota 기반 부족 현황 공유

## 응답 관리

- [ ] 설문별 응답 목록 로드
- [ ] 페이지네이션 동작
- [ ] 응답자 개인정보 마스킹
- [ ] 처리 상태 변경
- [ ] 응답 삭제
- [ ] (KI-012 회귀) 중복신청 방지가 켜진 신청형 폼에서 응답 삭제 후 같은
      신청자 정보(전화번호/이름+생년월일)로 재신청 가능한지 확인
- [ ] (KI-012 회귀) 슬롯 중복방지 폼에서 응답 삭제 후 같은 슬롯 재신청 가능한지 확인
- [ ] 삭제 응답 표시 정책
- [ ] 최근 응답 목록 로드
- [ ] 오늘 응답 수 표시
- [ ] 미처리 수 표시
- [ ] 응답 없는 설문 상태 표시
- [ ] 응답 통계 계산
- [ ] 척도 평균
- [ ] 서술형 응답 표시
- [ ] 응답 관리 권한 없는 계정 차단
- [ ] private 타인 설문 응답 차단

## 결과보고서

- [ ] 결과보고서 화면 접근
- [ ] 보고서 초안 생성
- [ ] 보고서 저장
- [ ] 저장본 다시 열기
- [ ] 작성자 수정
- [ ] 개요 섹션 수정
- [ ] 서술형 요약 섹션 수정
- [ ] 최종 요약 섹션 수정
- [ ] 최종본 상태 저장
- [ ] 보고서 목록 표시
- [ ] 보고서 삭제 처리
- [ ] 보고서 DOCX 다운로드
- [ ] 권한 없는 보고서 접근 차단
- [ ] organization 설문 보고서 조회
- [ ] private 타인 보고서 차단

## 다운로드

- [ ] CSV 다운로드
- [ ] Excel 다운로드
- [ ] 통계 Excel 다운로드
- [ ] 결과보고서 DOCX 다운로드
- [ ] 개인정보 마스킹 다운로드
- [ ] creator 본인 설문 다운로드
- [ ] staff/viewer 다운로드 제한
- [ ] private 타인 설문 다운로드 차단
- [ ] (KI-009 회귀) 자유응답에 `=1+1` 같은 값을 넣고 제출한 뒤 CSV/Excel을 열어
      수식으로 실행되지 않고 텍스트로 표시되는지 확인

## 설문 템플릿

- [ ] 템플릿 목록 로드
- [ ] 비활성 템플릿 관리자 표시
- [ ] 설문에서 템플릿 저장
- [ ] 템플릿으로 새 설문 생성
- [ ] 템플릿 수정
- [ ] 템플릿 비활성화
- [ ] creator 템플릿 생성
- [ ] staff/viewer 템플릿 수정 차단

## 감사로그

- [ ] 설문 생성 로그
- [ ] 응답 처리 로그
- [ ] 보고서 열람 로그
- [ ] 템플릿 사용 로그
- [ ] 감사로그 저장 실패 시 화면 유지
- [ ] staff/viewer 감사로그 목록 차단

## 권한

- [ ] Viewer grant가 있는 active 직원만 해당 설문의 응답·통계·결과 export를 볼 수 있는가
- [ ] active Viewer가 자기 `uid` equality collection-group query로만 같이 보는 설문을 조회하는가
- [ ] filter 없는/다른 UID collection-group query와 inactive/blocked Viewer가 거부되는가
- [ ] 같이 보는 설문 카드에 제목·상태·결과 보기만 있고 수정·삭제·복제·QR·상태 변경·재공유·인계가 없는가
- [ ] grant 제거 또는 users.status 비활성화 후 Viewer read가 즉시 차단되는가
- [ ] Viewer가 설문·응답·quota/lock·grant·보고서를 변경할 수 없는가

- [ ] Owner Transfer 후 새 `ownerUid`만 설문·응답·보고서·Viewer grant를 관리할 수 있는가
- [ ] stale `ownerEmail` 또는 `createdBy*`가 이전 담당자 권한을 복원하지 않는가
- [ ] 새 Owner가 기존 Viewer인 경우 기존 viewerGrant가 transaction에서 제거되는가
- [ ] 기본 인계 후 이전 Owner의 설문 수정·응답 취소/삭제·보고서/공유 설정이 차단되는가
- [ ] 선택한 이전 Owner Viewer는 조회/다운로드만 가능하고 수정은 차단되는가
- [ ] Owner Transfer 뒤 새 Owner는 내가 관리하는 설문에, Viewer 유지 이전 Owner는 같이 보는 설문에 표시되는가
- [ ] 대상 선택에 users 원본 read나 email field가 필요하지 않은가

- [ ] active creator/viewer/admin만 staff_directory active 목록을 조회할 수 있는가
- [ ] pending/inactive/blocked/anonymous 및 users 문서 없는 계정이 directory와 users 원본 목록을 읽지 못하는가
- [ ] 본인 projection의 uid/name/active/timestamp 위조와 타인 projection 쓰기가 차단되는가

- [ ] super_admin 전체 설문 조회
- [ ] super_admin 전체 응답 조회
- [ ] super_admin 사용자 관리
- [ ] admin 전체 설문 조회
- [ ] creator 본인 설문 조회
- [ ] creator 본인 설문 수정
- [ ] creator 본인 응답 조회
- [ ] creator 타인 private 설문 차단
- [ ] creator 타인 private 응답 차단
- [ ] staff organization 설문 조회
- [ ] staff private 설문 차단
- [ ] viewer organization 설문 조회
- [ ] viewer 설문 수정 차단
- [ ] viewer private 응답 차단
- [ ] 비로그인 공개 설문 응답
- [ ] 비로그인 관리자 접근 차단

## 모바일/브라우저

- [ ] Android Chrome 세로
- [ ] iPhone Safari 세로
- [ ] iPhone Safari 가로
- [ ] iPad 또는 Tablet 세로
- [ ] Desktop Chrome
- [ ] 작은 화면 메뉴 표시
- [ ] 긴 질문 줄바꿈
- [ ] 긴 선택지 줄바꿈
- [ ] 버튼 텍스트 넘침 없음

## 운영 최종 확인

- [ ] 운영 계정 로그인
- [ ] 상단 메뉴 active 하나만 표시
- [ ] `/admin/surveys/new` 새 폼 만들기 active
- [ ] `/admin/surveys/:id/edit` 설문 관리 active
- [ ] `/admin/surveys/:id/responses` 응답 관리 active
- [ ] `/admin/reports` 결과보고서 관리 active
- [ ] `/admin/templates` 설문 템플릿 관리 active
- [ ] 배포 후 공개 응답 제출 smoke test
- [ ] 신청형 설문의 현재 신청·취소·전체 접수 표시 확인
- [ ] 배포 후 관리자 응답 조회 smoke test
- [ ] 배포 후 보고서 조회 smoke test

## Smoke Test

### 내부 직원 의견 보내기

- [ ] 활성 creator와 viewer에게 사용자 영역의 `의견 보내기` 버튼이 보인다.
- [ ] pending/inactive/blocked/anonymous 계정에는 버튼과 내 의견 조회가 노출되지 않는다.
- [ ] 유형, 2,000자 제한, 개인정보 입력 금지 안내, 현재 route/설문 ID 자동 기록을 확인한다.
- [ ] 일반 직원은 `/feedback`에서 본인 의견만 본다.
- [ ] admin/super_admin은 `/admin/feedback`에서 전체와 상태별 목록을 본다.
- [ ] 관리자는 `접수 → 확인 중 → 완료` 순서로만 상태를 변경할 수 있다.
- [ ] 의견 본문·작성자·진단정보·삭제 기능이 관리자 화면에 노출되지 않는다.

배포 후 반드시 최소 smoke test를 수행한다.

- [ ] 공개 설문 제출 성공
- [ ] 최근응답 목록 로드
- [ ] 설문별 응답 목록 로드
- [ ] 결과보고서 목록 로드
- [ ] 결과보고서 저장 또는 열람
- [ ] CSV 다운로드
- [ ] Excel 다운로드
- [ ] DOCX 다운로드
- [ ] super_admin 전체 조회
- [ ] creator 본인 설문 조회
- [ ] staff/viewer organization 설문 조회
- [ ] private 타인 설문 차단
- [ ] quota 설문 제출
- [ ] quotaCounts 증가 확인
- [ ] permission-denied path DEV 표시 확인
- [ ] (KI-008: rules 필드 화이트리스트 배포 직후 필수) 일반 설문, quota 설문,
      신청형(중복방지/슬롯) 설문 각각 실제 공개 링크로 1건씩 제출해 성공 확인.
      실패 시 즉시 `git revert` 후 이전 rules 재배포

# Release Sign-Off

- [ ] 개발 완료
- [ ] 영향 분석 완료
- [ ] Build 성공
- [ ] Rules Compile 성공
- [ ] QA 완료
- [ ] 운영 승인
- [ ] Commit
- [ ] Push
- [ ] Deploy
- [ ] Smoke Test
- [ ] 운영 확인
