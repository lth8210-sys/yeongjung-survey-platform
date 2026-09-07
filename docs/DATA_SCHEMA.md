# Data Schema

영중폼 운영 데이터 구조를 collection별로 정리한다. 이 문서는 실제 운영 데이터와 Firestore rules, query 설계를 함께 확인하기 위한 기준이다.

## users

직원 계정, 권한, 상태를 관리한다.

## staff_directory

향후 직원 선택 UI용 최소 projection이다. `uid`, `displayName`, `active`, `updatedAt`만 저장하며 email·부서·역할 등 users 원본 필드는 복제하지 않는다. `active`는 directory UX용 값이며 실제 권한 정본은 users 상태다.

## surveys/{surveyId}/viewerGrants/{uid}

특정 설문의 결과 read/analyze/export grant다. 문서 ID와 `uid`는 대상 UID이며 `grantedByUid`, `createdAt`만 추가로 저장한다. users 정본이 active가 아니거나 grant가 삭제되면 접근은 즉시 사라진다.

공유 설문 목록은 새 projection 없이 `collectionGroup('viewerGrants').where('uid', '==', request.auth.uid)`로 이 문서를 찾고, 각 부모 `surveys/{surveyId}`를 읽는다. `uid ASC` COLLECTION_GROUP index를 사용하며 목록 정렬은 survey를 받은 뒤 클라이언트에서 한다.

| Field | 의미 |
| --- | --- |
| `uid` | Firebase Auth 사용자 UID |
| `email` | 사용자 이메일. 내부 계정과 super admin 판정에 사용 |
| `displayName` | 화면에 표시할 이름 |
| `role` | `super_admin`, `admin`, `creator`, `viewer` 등 권한 |
| `status` | `active`, `pending`, `inactive`, `blocked` 등 계정 상태 |
| `source` | 계정 생성 또는 동기화 출처 |
| `membershipId` | 사전 등록 membership과 연결되는 ID |
| `createdAt` | 사용자 문서 생성 시각 |
| `updatedAt` | 사용자 문서 수정 시각 |

## surveys

설문 본문, 운영 설정, 권한 소유자를 저장하는 핵심 collection이다.

| Field | 의미 |
| --- | --- |
| `title` | 설문 제목 |
| `description` | 설문 안내 문구 |
| `status` | `draft`, `published`, `closed`, `deleted` 등 운영 상태 |
| `visibility` | `private` 또는 `organization` |
| `questions` | 운영 설문 문항 배열 |
| `sections` | 페이지/섹션 구조 |
| `responseCount` | 현재 유효 응답 수. 신청 취소·soft delete 응답은 제외 |
| `ownerUid` | **현재 담당자 권한의 유일한 정본** UID. 인계 시 이 필드와 `updatedAt`만 변경 |
| `ownerEmail` | 기존 설문 호환용 legacy field. 현재 담당자 표시·권한 판정·인계에 사용하지 않으며 인계 시 보존 |
| `createdBy`, `createdByUid`, `createdByEmail` | 최초 제작자 이력. 인계 후에도 immutable |
| `createdAt` | 생성 시각 |
| `updatedAt` | 수정 시각 |
| `quotaEnabled` | 전체 정원 제한 사용 여부 |
| `maxResponses` | 최대 응답 수 |

### Future

| Field | 의미 |
| --- | --- |
| `draftQuestions` | 편집 중인 문항. 운영 문항 `questions`와 분리 예정 |
| `version` | 게시 버전 번호. 응답 버전관리와 연결 예정 |

## responses

응답자가 제출한 원본 응답을 저장한다.

| Field | 의미 |
| --- | --- |
| `surveyId` | 연결된 설문 ID |
| `surveyTitle` | 제출 시점 설문 제목 |
| `answers` | 응답 배열 또는 응답 데이터. 각 항목은 제출 당시의 `questionId`, `questionTitle`, `questionType`, `answer`를 보존한다. 주소(예: "2026 영중 지역주민 욕구조사" Q1)도 별도 top-level 필드 없이 이 배열 안에 일반 문항 답변으로 저장된다(`meta.addressField: true`가 붙은 문항으로 식별) |
| `respondent` | 응답자 메타데이터 |
| `submittedAt` | 제출 시각 |
| `quota` | 연령대 quota 매칭 결과(`{ birthYear, age, ageGroupId, ageGroupLabel, isOverQuota }`, 2026-07부터 지역 필드 없음) |
| `deleted` | 삭제 처리 여부 |
| `surveyOwnerUid` | 설문 소유자 UID 스냅샷 |
| `surveyOwnerEmail` | 설문 소유자 이메일 스냅샷 |
| `applicationStatus` | 신청 처리 상태 |
| `status` | 응답 상태. 신청 취소는 `cancelled`로 보존 |
| `adminNote` | 관리자 메모 |

### Future

| Field | 의미 |
| --- | --- |
| `submittedVersion` | 응답자가 제출한 설문 게시 버전 |

## survey_reports

결과보고서 저장본을 관리한다.

| Field | 의미 |
| --- | --- |
| `surveyId` | 연결된 설문 ID |
| `title` | 보고서 제목 |
| `periodStart` | 분석 시작일 |
| `periodEnd` | 분석 종료일 |
| `period` | 표시용 기간 |
| `target` | 조사 대상 |
| `department` | 담당 부서 |
| `author` | 작성자 |
| `reportDate` | 보고서 작성일 |
| `sections` | 보고서 섹션별 본문 |
| `status` | `draft` 또는 `final` |
| `deleted` | 삭제 처리 여부 |
| `createdBy` | 생성자 메타데이터 |
| `updatedBy` | 수정자 메타데이터 |
| `createdAt` | 생성 시각 |
| `updatedAt` | 수정 시각 |

## survey_templates

재사용 가능한 설문 구조를 저장한다.

| Field | 의미 |
| --- | --- |
| `name` | 템플릿 이름 |
| `description` | 템플릿 설명 |
| `category` | 템플릿 분류 |
| `surveyData` | 설문 구조와 운영 설정 스냅샷 |
| `sourceSurveyId` | 원본 설문 ID |
| `copiedFromTemplateId` | 복사 원본 템플릿 ID |
| `usageCount` | 사용 횟수 |
| `active` | 활성 여부 |
| `createdBy` | 생성자 메타데이터 |
| `updatedBy` | 수정자 메타데이터 |
| `createdAt` | 생성 시각 |
| `updatedAt` | 수정 시각 |

## audit_logs

운영 중 주요 관리자 동작을 기록한다.

| Field | 의미 |
| --- | --- |
| `action` | 수행한 작업 이름 |
| `surveyId` | 연결된 설문 ID |
| `responseId` | 연결된 응답 ID |
| `actor` | 작업자 메타데이터 |
| `metadata` | 작업별 추가 정보 |
| `createdAt` | 로그 생성 시각 |
| `deletedBy` | 삭제 관련 작업자 메타데이터 |
| `deletedAt` | 삭제 관련 시각 |

`response_cancelled` 감사로그는 신청 취소 transaction에서 기록하며, actor 식별 정보와
식별자만 남기고 응답자 원문 PII를 복제하지 않는다.

## quotaConfig

경로: `surveys/{surveyId}/quotaConfig/main`

2026-07부터 quota는 연령대(age)만 사용한다. 이전에는 권역(region) x 연령대 matrix였으나,
Q1(거주지)이 행정동 선택형에서 주소 자유 입력형으로 바뀌며 응답값을 권역으로 매핑할 수
없게 되어 지역 quota를 폐지했다. 관련: `src/firebase/surveys.js`의
`resolveAgeQuota`/`buildAgeQuotaDashboard`/`normalizeAgeQuotaConfig`.

| Field | 의미 |
| --- | --- |
| `enabled` | quota 사용 여부 |
| `totalTarget` | 전체 목표 응답 수 |
| `baseYear` | 연령 계산 기준연도 |
| `closeMode` | 목표 도달 시 처리 방식 |
| `ageGroups` | 연령대 정의(`{ id, label, minAge, maxAge }[]`) |
| `targets` | 연령대별 목표 수(`{ [ageGroupId]: number }`) |
| `updatedAt` | 수정 시각 |

## quotaCounts

경로: `surveys/{surveyId}/quotaCounts/main`

| Field | 의미 |
| --- | --- |
| `total` | 전체 누적 응답 수 |
| `cells` | 연령대별 누적 응답 수(`{ [ageGroupId]: number }`) |
| `updatedAt` | 수정 시각 |

## application locks

경로: `surveys/{surveyId}/applicationApplicantLocks/{lockId}`, `surveys/{surveyId}/applicationSlotLocks/{lockId}`

신청형 설문의 중복 신청·동일 슬롯 중복을 막는 문서다. 취소 시에는 대상 lock의
`responseId`가 취소 응답 ID와 일치할 때만 삭제한다. Phase 2B 이전 cancelled 응답의
counter/quota/lock은 자동 migration하지 않는다.

## Collection 관계

## feedback

경로: `feedback/{feedbackId}`. 설문 및 응답 컬렉션과 독립된 내부 직원 의견 수집용 문서다.
설문 응답 원문이나 주민 개인정보를 자동 복제하지 않는다.

| Field | 의미 |
| --- | --- |
| `type` | `bug`, `suggestion`, `question`, `other` |
| `content` | 공백 제거 후 1~2,000자 의견 본문 |
| `status` | `received` → `reviewing` → `completed` |
| `createdByUid`, `createdByName` | 작성자의 UID 및 `users/{uid}.displayName` |
| `surveyId` | 설문 화면에서만 자동 기록되는 선택적 ID |
| `route`, `pageName`, `appVersion` | 비민감 진단 정보 |
| `createdAt`, `updatedAt` | 생성·최종 상태 변경 시각 |
| `reviewedByUid`, `reviewedAt`, `completedAt` | 관리자 상태 처리 이력 |

본문에는 주민 이름·연락처·생년월일·주소·응답 원문을 입력하지 않는다. 의견은 물리/soft delete
대상이 아니며, 관리자는 허용된 상태 전이와 `reviewing` 상태의 처리 답변·답변 메타데이터만 변경할 수 있다.

`adminReply`, `repliedByUid`, `repliedByName`, `repliedAt`은 관리자 처리 답변의 선택 필드다.
`reviewedByUid`/`reviewedAt`은 확인 시작 작업자·시각이고, `completedAt`은 완료 시각이다.
기존 completed 의견에는 reply 필드가 없을 수 있으며 migration 없이 읽기 호환한다.

```text
users
  ↓ owns / manages
surveys
  ↓ receives
responses
  ↓ feeds
statistics
  ↓ writes
survey_reports
  ↓ exports
Excel / DOCX
```

```text
surveys
  ↓ configures
quotaConfig
  ↓ counted by
quotaCounts
  ↓ updated during
submitSurveyResponse
```

```text
surveys
  ↓ can become
survey_templates
  ↓ instantiate
surveys
```
