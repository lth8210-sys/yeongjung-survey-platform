# 영중폼 운영 및 배포 절차

최종 업데이트: 2026-06-24
운영 기준: v0.36

## 1. 로그인과 권한 확인

1. 운영 URL <https://yeongjung-survey-platform.web.app>에 접속합니다.
2. `Google 로그인`을 선택합니다.
3. 로그인 영역에 표시되는 이름, 이메일, 역할을 확인합니다.
4. 필요한 메뉴가 보이지 않으면 `users/{uid}`의 `role`, `status`, `email`을 확인합니다.

역할은 `super_admin`, `admin`, `creator`, `viewer`를 사용하며 `status`가 `active`여야 관리 권한이 정상 적용됩니다.

`staff_directory` 기존 active 직원 initial backfill은 완료됐다. 이후 projection 동기화에는 uid, displayName, active, updatedAt만 기록하며 users 원본을 일반 직원에게 공개하지 않는다.

결과 같이 보기는 응답·통계·기존 결과 파일을 활용할 설문별 read/export 권한이다. 공유받은 직원은 로그인 뒤 설문 목록의 `같이 보는 설문`에서 `결과 보기`를 선택한다. 공유 전 개인정보 포함 가능성을 고지하고, 공유받은 직원에게 수정·취소·삭제·재공유 권한을 부여하지 않는다.

개발 환경에서 Viewer 결과 read를 진단해야 할 때만 `VITE_VIEWER_READ_DIAGNOSTICS=true`로 실행한다. 화면 초기화와 독립된 `survey`, `quotaConfig`, `quotaCounts`, `viewerGrant`, `responsesPage`, `responsesExport`, `existingReport` 결과를 operation label과 Firestore code만으로 출력한다. Production에서는 실행되지 않는다.

## 2. 관리자 메뉴별 사용 방법

### 설문 관리

경로: `/admin/surveys`

- 설문 목록과 운영 상태를 확인합니다.
- 설문 편집, 미리보기, 응답 관리 화면으로 이동합니다.
- 신규 설문은 `새 폼 만들기` 메뉴에서 생성합니다.
- 운영 전 공개 기간, 필수 문항, 개인정보 동의, 마감 조건을 확인합니다.

### 응답 관리

경로:

- 전체 최근 응답: `/admin/responses`
- 설문별 응답: `/admin/surveys/{surveyId}/responses`

설문별 응답 관리 화면에서는 다음 작업을 수행합니다.

- 검색 및 처리 상태 필터
- 응답 처리 상태 변경
- 관리자 메모 작성
- 개인정보 문항 익명화
- 응답 soft delete
- 신청 취소(신청형 설문)
- CSV 및 통계 Excel 다운로드
- 만족도·응답자 특성·자유의견 분석 확인
- 결과보고서 생성

#### 설문 담당자 인계

- 응답 관리 화면의 `담당자 인계`에서 다른 활성 직원을 선택합니다. 목록은 `staff_directory`의 이름만
  사용하므로 이메일을 확인하거나 입력할 필요가 없습니다.
- 인계 후 새 담당자가 설문·응답·결과보고서·결과 같이 보기를 관리합니다. 기존 담당자는 기본적으로
  권한을 잃으며, 필요한 경우 체크박스로 Viewer 결과 조회만 남길 수 있습니다.
- 실제 주민 응답·정원·quota·lock·공개 URL은 인계 대상이 아닙니다. 인계 후 새 담당자와 기존 담당자로
  각각 수정 가능/불가 여부를 테스트 설문에서 확인합니다.

### 설문 템플릿 관리

경로: `/admin/templates`

- `creator` 이상은 활성 템플릿 조회, 사용, 생성 및 복제가 가능합니다.
- `admin` 이상은 템플릿명·설명·분류 수정과 비활성화를 수행할 수 있습니다.
- 기존 설문 카드의 `템플릿 저장`에서 설문 구조를 새 템플릿으로 저장합니다.
- 새 폼 만들기에서 `빈 설문 만들기` 또는 활성 템플릿을 선택합니다.
- 템플릿 사용 시 섹션 ID와 문항 ID가 새로 발급되며 원 설문과 연결되지 않습니다.
- 템플릿 비활성화는 `active: false`이며 실제 문서를 삭제하지 않습니다.

#### 응답 삭제

- 실제 Firestore 문서를 삭제하지 않고 `deleted: true`로 처리합니다.
- 삭제된 응답은 기본 목록, 분석 및 다운로드에서 제외됩니다.
- admin/super_admin은 전체 설문, 제작자 및 legacy owner는 자기 설문 응답만 삭제할 수 있습니다.
- submitted 응답 삭제는 설문 응답 수와 선택지·연령 정원 집계를 함께 조정합니다.
- cancelled 응답 삭제는 이력만 제외하며, 취소 때 반환된 정원·quota·lock을 다시 변경하지 않습니다.
- `response_delete` 감사로그가 기록됩니다.

#### 신청 취소와 재모집

- 신청 취소는 generic 처리 상태 선택이 아니라 `신청 취소` 확인 절차로만 수행합니다.
- 대상 응답은 삭제하지 않고 `cancelled`로 보존하며, 현재 신청 수·선택지 정원·연령 정원과
  대상 response가 소유한 applicant/slot lock을 하나의 transaction에서 반환합니다.
- lock은 lock 문서의 `responseId`가 취소 대상과 일치할 때만 해제합니다.
- 이미 취소된 응답은 다시 submitted로 되돌리지 않습니다.
- 설문이 `closed`여도 취소가 자동 재개하지 않습니다. 추가 모집이 필요하면 직원이 기존
  재개 기능으로 `published` 상태로 전환한 뒤 새 신청을 받습니다.
- counter 또는 quota가 0·누락·비정상인 경우 취소는 실패하며, 운영자는 데이터 점검 후
  별도 승인된 정합성 조치를 수행합니다.
- Phase 2B 이전 cancelled 응답은 자동 보정 대상이 아닙니다.

#### 개인정보 익명화

- 관리자 이상 권한에서만 수행합니다.
- 대상 답변은 `[익명처리됨]`으로 변경됩니다.
- 처리 상태, 제출일, 통계용 정보는 유지됩니다.
- 실행 전 복구가 필요한 데이터인지 반드시 확인합니다.

### 결과보고서 관리

경로: `/admin/reports`

- 보고서 제목 또는 설문명으로 검색합니다.
- 전체, 임시저장, 최종본 상태로 필터합니다.
- 기본 정렬은 최종 수정일 내림차순입니다.
- `열기`, `Word 다운로드`, `PDF 출력`, `복제`, `삭제`를 사용할 수 있습니다.
- 삭제는 `deleted: true`로 처리하는 soft delete입니다.

보고서 작성 상세 절차는 [REPORT_FEATURES.md](./REPORT_FEATURES.md)를 참고합니다.

### 사용자 관리

경로: `/admin/users`

- `admin` 이상만 접근합니다.
- 사용자 역할과 활성 상태를 변경할 때 최소 권한 원칙을 적용합니다.
- 슈퍼관리자 이메일은 rules와 코드에 별도 보호 목록이 있으므로 변경 시 두 위치를 함께 점검합니다.

### 감사로그

경로: `/admin/audit-logs`

- `admin` 이상만 조회할 수 있습니다.
- 작업 유형과 설문 ID로 필터할 수 있습니다.
- 한 번에 30건씩 최신순으로 조회합니다.
- 상세 action과 권한은 [AUDIT_LOGS.md](./AUDIT_LOGS.md)를 참고합니다.

## 3. 결과보고서 운영 절차

1. 설문별 응답 관리 화면에서 분석 데이터가 정상인지 확인합니다.
2. `결과보고서 생성`을 누릅니다.
3. 보고서 제목, 조사기간, 조사대상, 작성부서, 작성일, 작성자를 확인합니다.
4. `보고서 열기`를 눌러 새 탭에서 보고서를 엽니다.
5. 자동 생성된 표와 보고문을 검토합니다.
6. `보고서 수정`을 눌러 파란색 편집 영역의 문장만 수정합니다.
7. 수정 후 `저장`합니다.
8. 읽기 모드에서 Word를 다운로드하거나 PDF로 출력합니다.

### 저장되지 않은 변경사항

- 편집 중 페이지를 닫거나 이동하면 경고가 표시됩니다.
- `저장 후 인쇄/PDF`는 저장 완료 후 인쇄 창을 엽니다.
- 저장된 보고문이 Word와 PDF 출력의 기준이 됩니다.

### PDF 저장

1. 읽기 모드에서 `인쇄/PDF 저장`을 누릅니다.
2. 프린터에서 `PDF로 저장`을 선택합니다.
3. 용지를 A4로 설정합니다.
4. 브라우저의 `머리글과 바닥글` 옵션을 해제합니다.
5. 표지, 목차, 본문 페이지 나눔을 확인한 뒤 저장합니다.

### Word 다운로드

- 읽기 모드에서만 버튼이 표시됩니다.
- 저장된 보고문이 있으면 저장본을 사용합니다.
- 표는 Word에서 편집 가능한 표로 생성됩니다.
- 자유의견 원문은 번호 목록으로 생성됩니다.
- 다운로드 실패 시 팝업 차단이 아니라 브라우저 다운로드 권한과 콘솔 오류를 확인합니다.

## 4. 통계 Excel 다운로드

1. 설문별 응답 관리 화면을 엽니다.
2. 분석 대상 응답 수를 확인합니다.
3. `통계 Excel 다운로드`를 누릅니다.
4. 개인정보 문항이 있는 경우 안내를 확인한 뒤 계속합니다.
5. 생성 완료 메시지와 파일 다운로드를 확인합니다.

파일명은 `{설문명}_통계분석.xlsx` 형식입니다.

### 시트 구성

| 시트 | 내용 |
| --- | --- |
| 설문 개요 | 설문명, 응답 수, 응답 기간, 생성일 |
| 응답 원본 | 기존 CSV와 동일한 열 순서 |
| 객관식 빈도분석 | 문항별 선택지, 응답 수, 비율 |
| 만족도 분석 | 평균, 응답 수, 표준편차, 최고점, 최저점 |
| 응답자 특성 | 프로그램, 지역, 참여기간 빈도 |
| 자유의견 분석 | 유형, 건수, 비율, 분석 결과, 대표 의견 |
| 종합요약 | 결과보고서의 규칙 기반 자동 요약 |

다중선택과 자유의견 다중 태그는 비율 합계가 100%를 초과할 수 있습니다.

## 5. 로컬 실행 및 검증

```bash
npm install
cp .env.example .env.local
npm run dev
```

- 기본 개발 주소: `http://localhost:5173`
- `.env.local`은 Git에 커밋하지 않습니다.
- Firebase Authentication 승인 도메인에 없는 주소는 로그인 오류가 발생할 수 있습니다.

배포 전 필수 검증:

```bash
npm run build
```

## 6. Firebase 배포

### 프로젝트 선택과 로그인

```bash
npm run firebase:login
npm run firebase:use
```

### Hosting만 배포

```bash
npm run build
npx firebase deploy --only hosting
```

### Firestore rules 사전 검증 및 배포

```bash
npx firebase deploy --only firestore:rules --dry-run
npx firebase deploy --only firestore:rules
```

### Firestore 인덱스 배포

```bash
npx firebase deploy --only firestore:indexes
```

### rules와 인덱스 함께 배포

```bash
npm run firestore:deploy
```

### 전체 배포

```bash
npm run build
npx firebase deploy
```

## 7. Firestore rules 배포 주의사항

- Hosting 배포는 `firestore.rules`를 배포하지 않습니다.
- 권한 코드를 수정한 뒤 rules를 배포하지 않으면 운영 화면에서 계속 `permission-denied`가 발생합니다.
- rules 배포 전 `git diff -- firestore.rules`로 허용 범위를 확인합니다.
- `users/{uid}`의 역할과 상태가 rules의 정규화 값과 일치하는지 확인합니다.
- `survey_reports`는 관리자 전체 조회와 제작자 소유 설문 조회 조건이 다릅니다.
- `survey_templates`는 관리자 전체 조회, 제작자 활성 템플릿 조회를 허용합니다.
- 제작자는 사용횟수 증가 외에 기존 템플릿을 수정하거나 비활성화할 수 없습니다.
- `audit_logs` 생성은 `admin`, `super_admin`, `creator`에게 허용되지만 조회는 `admin` 이상만 허용됩니다.
- 슈퍼관리자 이메일 목록을 변경하면 `firestore.rules`와 `src/firebase/users.js`를 함께 변경하고 배포합니다.
- rules 배포 후 기존 로그인 토큰이나 캐시가 남아 있으면 로그아웃·재로그인 및 강력 새로고침을 수행합니다.
- closed 신청 설문의 applicant/slot lock read는 owner, legacy owner, admin, super_admin에게만
  허용됩니다. anonymous, organization-only, unrelated creator에는 허용하지 않습니다.

## 8. 배포 후 점검

1. 운영 URL 접속과 Google 로그인을 확인합니다.
2. 현재 계정 역할과 메뉴 노출을 확인합니다.
3. `/admin/surveys`가 정상 로드되는지 확인합니다.
4. 테스트 응답을 제출하고 응답 관리 화면에서 확인합니다.
5. 통계 Excel을 내려받아 7개 시트를 확인합니다.
6. 결과보고서를 생성, 수정, 저장한 뒤 새로고침합니다.
7. Word 문서를 열어 저장 문구와 표를 확인합니다.
8. PDF 미리보기에서 표지, 목차, 본문 페이지 나눔을 확인합니다.
9. `/admin/reports`에서 저장본을 열고 검색·복제·삭제를 확인합니다.
10. `/admin/audit-logs`에서 실행한 작업의 action을 확인합니다.
11. 욕구조사 등 `quotaConfig.enabled`가 켜진 설문은 `/admin/surveys/{id}/responses`의
    "할당표본 현황" 탭에서 연령대별 목표/응답수/남은 인원/마감 상태가 정상 표시되는지
    확인합니다(2026-07부터 연령대 전용, 지역 quota는 폐지되었습니다).
12. "2026 영중 지역주민 욕구조사"처럼 `src/data/formTemplates.js`의 문항 구조를 바꾼
    배포 직후에는, 라이브 Firestore 설문 문서가 새 템플릿과 자동 동기화되지 않는다는
    점을 반드시 확인합니다(KI-013, [docs/KNOWN_ISSUES.md](../docs/KNOWN_ISSUES.md)) —
    Survey Builder에서 직접 재구성하거나 별도 마이그레이션 스크립트로 반영해야 합니다.
13. 신청형 설문 변경 배포 후에는 안전한 테스트 설문에서 취소 전후 현재 신청·취소·전체 접수,
    `responseCount`, quota, lock, closed 유지와 수동 재개 후 새 익명 신청을 확인합니다.

## 9. 자주 발생하는 문제

### `/admin/reports`에서 `permission-denied`

1. 운영 rules가 최신인지 확인합니다.
2. `npx firebase deploy --only firestore:rules`를 실행합니다.
3. `users/{uid}`의 `role`, `status`, `email`을 확인합니다.
4. `creator`라면 보고서 `surveyId`가 본인 소유 설문과 일치하는지 확인합니다.
5. 로그아웃 후 다시 로그인하고 강력 새로고침합니다.

### 감사로그 저장이 `permission-denied`

- 최신 rules 배포 여부를 확인합니다.
- 현재 계정이 활성 `admin`, `super_admin`, `creator`인지 확인합니다.
- `actor`가 `uid`, `email`, `displayName` 문자열을 포함하는지 확인합니다.
- 오래된 배포 파일이 서비스 중이면 Hosting도 다시 빌드·배포합니다.

### 감사로그 조회가 실패함

- 감사로그 화면은 `admin` 이상만 접근할 수 있습니다.
- `failed-precondition`이면 `firestore.indexes.json`을 배포합니다.
- action과 설문 ID를 동시에 필터할 때 복합 인덱스가 필요할 수 있습니다.

### 수정한 코드가 운영 화면에 보이지 않음

```bash
npm run build
npx firebase deploy --only hosting
```

배포 후 브라우저 강력 새로고침을 수행하고 배포 프로젝트가 `yeongjung-survey-platform`인지 확인합니다.

### PDF에 날짜·URL·페이지 번호가 표시됨

브라우저 인쇄 설정의 `머리글과 바닥글`을 해제합니다. 애플리케이션의 반복 footer가 아닐 수 있습니다.

### 보고서 수정 내용이 Word/PDF에 반영되지 않음

- 편집 후 저장 성공 메시지를 확인합니다.
- 새로고침 후 수정 문구가 유지되는지 확인합니다.
- 복제 보고서는 URL의 `reportId`가 해당 복사본인지 확인합니다.

### 보고서 목록에 기존 문서가 보이지 않음

- 보고서가 `deleted: true`인지 확인합니다.
- `surveyId`가 존재하고 현재 사용자가 접근 가능한 원 설문인지 확인합니다.
- 기존 문서에 `deleted`가 없는 것은 관리자 조회를 막지 않습니다.

### Word 또는 Excel 다운로드가 느림

- 문서는 브라우저에서 생성되므로 응답 수와 자유의견 길이에 따라 시간이 걸립니다.
- 생성 중 탭을 닫지 않습니다.
- 브라우저 다운로드 차단 여부와 사용 가능한 메모리를 확인합니다.

## 10. 장애 기록 양식

```md
## 오류 기록

- 발생일시:
- 발견자:
- 운영 URL:
- 계정 이메일/역할:
- 화면 경로:
- 설문 ID:
- 보고서 ID 또는 응답 ID:
- 재현 절차:
- 기대 결과:
- 실제 결과:
- 콘솔 오류 코드:
- 최근 Hosting 배포 시각:
- 최근 rules 배포 시각:
- 임시 조치:
- 최종 조치:
```
