# yeongjung-survey-platform

영중종합사회복지관에서 실제 운영 중인 React + Vite + Firebase 기반 통합 설문 운영 플랫폼입니다.

영중폼은 복지관 내부 운영자가 설문조사, 욕구조사, 만족도조사, 신청접수, 결과보고서, Quota 관리, 직원공유, 설문 템플릿을 한 곳에서 관리하기 위해 사용하는 운영 시스템입니다. 앞으로의 개발 원칙은 새 기능 추가보다 기존 운영 기능을 깨뜨리지 않는 Regression Zero를 우선합니다.

## 포함 기능

- Google 로그인
- 관리자 대시보드
- 설문 생성
- 설문 수정
- Draft 저장
- 설문 게시
- 설문 마감
- 설문 복제
- 일반 설문
- 욕구조사
- 만족도조사
- 신청접수
- 조건분기
- 기타 입력
- 최대 선택 개수
- Quota 관리
- 직원공유 설문
- 공개 응답 제출
- 설문별 응답 관리
- 신청 취소와 정원 반환
- 최근응답 확인
- 결과보고서 관리
- CSV 다운로드
- Excel 다운로드
- DOCX 결과보고서 다운로드
- 설문 템플릿
- 감사로그
- 내부 직원 의견 보내기
- Firestore Security Rules 기반 권한 관리

신청형 설문은 정원과 함께 **현재 신청 / 정원**을 우선 표시합니다. 응답 관리 화면에서는
현재 신청, 취소, 전체 접수를 서로 다른 응답 이력 기준으로 구분합니다.
신청 취소는 응답을 삭제하지 않고 `cancelled`로 보존하며, 사용한 정원과 해당 응답의
중복 신청 lock을 함께 반환합니다. 마감 설문은 취소 후에도 자동으로 다시 열리지 않으며,
추가 모집은 직원이 기존 재개 기능으로 수행합니다.
응답 삭제는 보관형 처리이며 admin/super_admin은 전체 설문, 제작자와 legacy owner는 자기
설문의 응답만 삭제할 수 있습니다. 취소된 신청을 삭제해도 정원·quota·lock은 다시 반환하지 않습니다.

### 응답 원본 다운로드와 설문 수정

Raw Excel/CSV 다운로드는 현재 문항뿐 아니라 기존 응답에만 남아 있는 이전 문항 답변도 별도
`[이전 문항]` 열로 보존합니다. 새 문항을 추가한 경우 이전 응답의 해당 셀은 빈칸인 것이 정상입니다.
반대로 문항을 삭제 후 다시 만들면 제목이 같아도 새 문항으로 취급되므로, 과거 답변은 현재 문항과
합치지 않고 별도 열로 표시됩니다. 통계·차트·결과보고서는 비교 가능성을 위해 계속 현재 설문 문항
구조만 기준으로 집계합니다.

활성 설문의 결과는 해당 설문 ID에 연결된 응답 기준입니다. ID가 없는 과거 응답은 제목만으로 소속을 증명할 수 없어 자동 집계하지 않습니다. 삭제된 설문의 과거 응답을 제목으로 찾는 경우에도 다른 설문 ID는 합치지 않고, ID 없는 후보는 확인이 필요하다고 표시합니다. 전체 응답 조회가 실패해도 권한이 있는 저장 보고서의 문장은 읽을 수 있지만, 최신 통계·저장·다운로드는 전체 조회가 성공할 때까지 제공하지 않습니다.

전체 응답 조회가 진행 중이거나 실패한 경우 원본 CSV·Excel은 현재 목록에 불러온 응답만 담습니다. 버튼과 파일명에 `조회분` 및 건수를 표시하므로 전체 원본으로 사용하지 마세요. 전체 조회가 성공하면 기존 이름과 전체 응답을 사용합니다.

### C-1·C-2 개선 상태 (2026-12-06)

구현과 로컬 검증을 완료했고 2026-12-06 13:04 KST에 Hosting 운영 배포했습니다. 배포 소스는 `b69908c324cfd41843167f755019123242f7941c`, Hosting 버전은 `f121145c05c62aac`입니다. 사용자가 운영 환경에서 설문 생성·게시, 응답 제출·조회, 객관식 통계, 보고서, 다운로드와 화면 사용성을 정상 확인했습니다. 객관식 문항별 유효응답·무응답·미노출과 선택 비율을 화면·통계 Excel·보고서에서 같은 기준으로 표시하고, 전체 조회 실패 시 부분 결과를 전체 통계로 사용하지 않습니다. ID 없는 과거 응답은 자동 귀속하지 않으며 복수선택 비율의 합은 100%를 넘을 수 있습니다.

대시보드의 조회 상태, 목록 검색·상태 필터, 제작 단계와 문항 이동, 게시 중 수정 경고, 주민 응답 오류 안내, 응답·신청 다운로드 구분, 통계·보고서의 탐색 및 모바일 가독성을 개선했습니다. 기존 제작자 승인과 설문 제작·게시·응답·보고서·다운로드 흐름을 유지하며 설문별 추가 승인, 신규 Functions 또는 데이터 구조 변경은 도입하지 않았습니다.

공개 릴리스 스냅샷의 로컬 자동 테스트 283건과 Rules 테스트 86건, lint 및 production build가 통과했습니다. 앞선 독립 검수에서는 공개 대상에서 제외한 기존 사용자 테스트 변경을 포함해 Rules 87건이 통과했습니다. 합성 브라우저에서 creator 업무, 주민 제출, 신청 정원·슬롯 명단, 삭제 후 기존 정책의 관리자 복구를 확인했습니다. 실기기·스크린리더와 주민 수용성은 별도 사용자 확인 항목입니다. 일부 화면의 동등 조건 전후 증빙과 ID 없는 과거 응답의 실제 소속은 확인되지 않았습니다. 그래프·교차분석·사전후 비교는 후속 분석 범위입니다. 개발 환경의 간헐적 인증 대기 원인은 확정되지 않았습니다.

활성 내부 직원은 화면 우측의 **의견 보내기**에서 오류·개선 제안·문의·기타 의견을 남기고 `/feedback`에서 처리 상태와 관리자 답변을 확인할 수 있습니다. 관리자는 `/admin/feedback`에서 접수 → 확인 시작 → 처리 내용 작성 → 완료 순서로 처리합니다. 의견과 답변에는 주민 개인정보나 설문 응답 원문을 입력하거나 자동 첨부하지 않습니다.

`staff_directory`는 결과 공유 설정에서 직원 선택을 돕는 최소 projection(uid, 이름, 활성 여부)입니다. 기존 active 직원의 initial backfill은 완료됐으며, 이후 로그인과 관리자 사용자 변경에서 projection을 동기화합니다. users 원본 read 권한을 확대하거나 Viewer 권한의 정본으로 사용하지 않습니다.

설문별 **결과 같이 보기** 권한은 특정 내부 직원에게 해당 설문의 응답·통계·기존 보고서와 CSV/Excel/DOCX/PDF 결과 활용을 허용하는 read/export 권한입니다. 공유받은 직원은 별도 링크 없이 설문 목록의 **같이 보는 설문**에서 결과 보기로 진입합니다. 설문·응답·grant·보고서 원본 변경 권한은 포함하지 않으며, 공유는 개인정보가 포함될 수 있음을 고지한 뒤에만 설정합니다.

설문 **담당자 인계**는 응답 관리 화면에서 활성 직원에게 설문 운영 권한을 넘기는 기능입니다. 현재 담당자 권한의 유일한 정본은 `ownerUid`이며, `createdBy*`는 최초 제작 이력으로 변경되지 않습니다. `ownerEmail`은 기존 데이터 호환을 위한 legacy field로만 유지하며 권한 판정이나 인계 대상 선택에 사용하지 않습니다. 인계 시 기존 담당자는 기본적으로 권한을 잃고, 선택하면 결과 조회(Viewer)만 유지할 수 있습니다.

## 시작 방법

```bash
npm install
cp .env.example .env.local
npm run dev
```

개발 중 Google 로그인은 기본적으로 `http://localhost:5173`에서 테스트하세요.
`http://127.0.0.1:5173`로 접속하면 Firebase Authentication 승인 도메인 설정에 따라
`auth/unauthorized-domain` 오류가 날 수 있습니다.

## Firebase 설정 순서

1. Firebase 콘솔에서 프로젝트를 생성합니다.
2. Authentication에서 Google 로그인을 활성화합니다.
3. Firestore Database를 생성합니다.
4. `.env.local`에 Firebase 웹 앱 값을 입력합니다.
5. 관리자 이메일은 `VITE_ADMIN_EMAILS`에 쉼표로 구분해 입력합니다.

Authentication > Settings > Authorized domains에는 아래 도메인을 등록하세요.

- `localhost`
- `127.0.0.1`
- `yeongjung-survey-platform.web.app`

## Firestore 권장 컬렉션

- `surveys`
- `responses`

## 관리자 권한

`.env.local`의 `VITE_ADMIN_EMAILS`에 쉼표로 구분된 관리자 이메일 목록을 넣으면 관리자 화면 접근을 제어할 수 있습니다.

## Firestore 보안 규칙

프로젝트 루트의 [firestore.rules](./firestore.rules)를 참고해 적용할 수 있습니다.

핵심 정책은 다음과 같습니다.

- 누구나 활성 설문은 읽을 수 있음
- 활성 상태의 `super_admin`, `admin`, `creator`는 설문 생성 가능
- `creator`와 Owner로 인계된 `viewer`는 `ownerUid`가 일치하는 설문만 수정 가능
- 응답 작성은 누구나 가능
- 응답 조회는 관리자와 해당 설문 제작자만 가능
- `organization` visibility는 설문 양식 공유이며, organization-only 사용자에게 응답 원문
  열람 권한을 자동으로 부여하지 않음

## Firebase CLI 배포

Firebase CLI 설정은 [firebase.json](./firebase.json)을 참고하고, 운영 대상 프로젝트를 명시적으로 확인합니다.

```bash
npm install
npm run firebase:login
npm run firebase:use
```

## 배포 체크리스트

Hosting만 변경하고 승인받은 경우 빌드 후 Hosting만 배포합니다. `firestore.rules`가 변경된 경우 Hosting 배포만으로는 권한 정책이 반영되지 않습니다. Rules 배포는 별도 승인과 검증이 필요하며, 권한·응답 제출 계약을 함께 바꾸는 경우 Rules를 먼저 배포하고 기존 기능 smoke를 통과한 뒤 Hosting을 배포합니다. 상세는 [배포 절차](./docs/RELEASE_PROCESS.md)를 따릅니다.

```bash
npm run build
firebase deploy --only hosting --project <project-id>
```

Rules 변경이 승인된 경우에는 배포 전 Rules를 비교·검증하고 `firebase deploy --only firestore:rules --project <project-id>`로 해당 Rules만 배포합니다. 배포 후 승인된 안전한 테스트로 권한과 핵심 업무를 확인합니다. Functions·인덱스 등 변경하지 않은 서비스는 함께 배포하지 않습니다.

## 운영 문서

운영 문서는 `docs/` 폴더에서 관리합니다. 개발 전에는 프로젝트 가드레일과 QA 체크리스트를 먼저 확인하고, 데이터 구조나 권한을 건드릴 가능성이 있으면 관련 운영 문서를 함께 확인하세요. 기능·권한·데이터 계약·Rules·배포 절차가 바뀌면 완료 전에 README와 관련 운영문서의 정합성을 확인하고, 필요한 문서는 같은 release 범위에서 갱신합니다.

- [프로젝트 가드레일](./docs/PROJECT_GUARDRAILS.md)
- [QA 체크리스트](./docs/QA_CHECKLIST.md)
- [Firestore Rules 가이드](./docs/FIRESTORE_RULES_GUIDE.md)
- [데이터 스키마](./docs/DATA_SCHEMA.md)
- [변경 영향 매트릭스](./docs/CHANGE_IMPACT_MATRIX.md)
- [Collection 의존관계](./docs/COLLECTION_DEPENDENCY.md)
- [아키텍처](./docs/ARCHITECTURE.md)
- [릴리즈 프로세스](./docs/RELEASE_PROCESS.md)
- [버전 정책](./docs/VERSION_POLICY.md)
- [알려진 이슈](./docs/KNOWN_ISSUES.md)
- [로드맵](./docs/ROADMAP.md)

운영 상태, 구조, 응답 흐름, 배포 절차, 기술부채, AI 협업 인수인계는 `ai/` 폴더에서 관리합니다.

- [현재 상태](./ai/CURRENT_STATUS.md)
- [아키텍처](./ai/ARCHITECTURE.md)
- [응답 흐름](./ai/RESPONSE_FLOW.md)
- [운영 및 배포](./ai/OPERATIONS.md)
- [기술부채](./ai/TECH_DEBT.md)
- [AI 인수인계](./ai/AI_HANDOFF.md)

## 관리자 화면

- `/admin`: 운영 요약 대시보드
- `/admin/surveys/new`: 새 설문 생성
- `/admin/surveys/:surveyId/responses`: 설문별 응답 조회
