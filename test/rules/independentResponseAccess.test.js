import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, doc, getDoc, getDocs, orderBy, query, serverTimestamp, setDoc, where } from 'firebase/firestore';

let env;
// Rules는 내부 도메인을 요구한다. 고정 계정 대신 매 실행마다 합성 주소를 생성한다.
const runId = randomUUID();
const emailFor = (uid) => `test-${uid}-${runId}@yeongjung.or.kr`;
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'yeongjung-independent-qa', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users', 'owner'), { uid: 'owner', email: emailFor('owner'), role: 'creator', status: 'active' });
    await setDoc(doc(db, 'users', 'other'), { uid: 'other', email: emailFor('other'), role: 'creator', status: 'active' });
    for (const role of ['viewer', 'staff', 'admin', 'super_admin']) {
      await setDoc(doc(db, 'users', role), { uid: role, email: emailFor(role), role, status: 'active' });
    }
    await setDoc(doc(db, 'surveys', 'empty'), { title: '합성 설문', status: 'published', ownerUid: 'owner', responseCount: 0 });
    for (const uid of ['viewer', 'staff']) await setDoc(doc(db, 'surveys', 'empty', 'viewerGrants', uid), { uid });
    await setDoc(doc(db, 'survey_reports', 'report'), { surveyId: 'empty', title: '합성 보고서' });
  });
});
afterAll(async () => { await env?.cleanup(); });
describe('실제 Rules — 빈 설문 쿼리와 저장 보고서 접근', () => {
  const db = (uid) => env.authenticatedContext(uid, { email: emailFor(uid) }).firestore();
  it('소유자는 빈 설문의 ID 쿼리와 보고서 읽기가 가능하고 타인은 거부된다', async () => {
    await assertSucceeds(getDocs(query(collection(db('owner'), 'responses'), where('surveyId', '==', 'empty'), orderBy('submittedAt', 'desc'))));
    await assertSucceeds(getDocs(query(collection(db('owner'), 'responses'), where('surveyId', '==', 'empty'))));
    await assertSucceeds(getDoc(doc(db('owner'), 'survey_reports', 'report')));
    await assertFails(getDoc(doc(db('other'), 'survey_reports', 'report')));
    await assertFails(getDocs(query(collection(db('other'), 'responses'), where('surveyId', '==', 'empty'))));
  });
  it('제목만으로 조회하는 응답 쿼리는 제작자 권한으로 허용되지 않는다', async () => {
    await assertFails(getDocs(query(collection(db('owner'), 'responses'), where('surveyTitle', '==', '합성 설문'), orderBy('submittedAt', 'desc'))));
  });
  it('공유된 viewer와 staff는 ID 조회만 허용되고 관리자들은 제목 조회도 허용된다', async () => {
    for (const uid of ['viewer', 'staff']) {
      await assertSucceeds(getDocs(query(collection(db(uid), 'responses'), where('surveyId', '==', 'empty'), orderBy('submittedAt', 'desc'))));
      await assertFails(getDocs(query(collection(db(uid), 'responses'), where('surveyTitle', '==', '합성 설문'), orderBy('submittedAt', 'desc'))));
    }
    for (const uid of ['admin', 'super_admin']) {
      await assertSucceeds(getDocs(query(collection(db(uid), 'responses'), where('surveyId', '==', 'empty'), orderBy('submittedAt', 'desc'))));
      await assertSucceeds(getDocs(query(collection(db(uid), 'responses'), where('surveyTitle', '==', '합성 설문'), orderBy('submittedAt', 'desc'))));
    }
  });
  it('공유된 viewer의 조회분 CSV 감사로그는 기존 허용 필드로 기록된다', async () => {
    await assertSucceeds(addDoc(collection(db('viewer'), 'audit_logs'), {
      action: 'responses_csv_downloaded', surveyId: 'empty', responseId: null,
      actor: { uid: 'viewer', email: emailFor('viewer'), displayName: '조회자' },
      metadata: { downloadType: 'raw_loaded', totalCount: 20 }, createdAt: serverTimestamp(),
    }));
  });
});
