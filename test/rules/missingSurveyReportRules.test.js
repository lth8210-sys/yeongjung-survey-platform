import { readFileSync } from 'fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

let testEnv;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'yeongjung-missing-report-rules-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

describe('survey_reports — 없는 기본 보고서 조회', () => {
  const SURVEY_ID = 'missing-default-report-survey';
  const OWNER = 'missing-report-owner';
  const OTHER = 'missing-report-other';
  const VIEWER = 'missing-report-viewer';
  const ADMIN = 'missing-report-admin';
  const SUPER_ADMIN = 'missing-report-super';
  const SUPER_ADMIN_EMAIL = 'lth8210@yeongjung.or.kr';
  const fs = (uid, email = `${uid}@yeongjung.or.kr`) =>
    testEnv.authenticatedContext(uid, { email }).firestore();

  async function seedUser(uid, role, email = `${uid}@yeongjung.or.kr`) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'users', uid), { uid, email, role, status: 'active' });
    });
  }

  async function seed() {
    await Promise.all([
      seedUser(OWNER, 'creator'),
      seedUser(OTHER, 'creator'),
      seedUser(VIEWER, 'viewer'),
      seedUser(ADMIN, 'admin'),
      seedUser(SUPER_ADMIN, 'super_admin', SUPER_ADMIN_EMAIL),
    ]);
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const firestore = ctx.firestore();
      await setDoc(doc(firestore, 'surveys', SURVEY_ID), {
        title: '저장 전 결과보고서 설문',
        status: 'published',
        ownerUid: OWNER,
        responseCount: 0,
      });
      await setDoc(doc(firestore, 'surveys', SURVEY_ID, 'viewerGrants', VIEWER), {
        uid: VIEWER,
        grantedByUid: OWNER,
        createdAt: new Date(),
      });
      await setDoc(doc(firestore, 'survey_reports', 'existing-owner-report'), {
        surveyId: SURVEY_ID,
        title: '저장된 보고서',
      });
    });
  }

  it('owner와 유효 Viewer는 없는 기본 보고서를 null 결과로 조회할 수 있다', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(fs(OWNER), 'survey_reports', SURVEY_ID)));
    await assertSucceeds(getDoc(doc(fs(VIEWER), 'survey_reports', SURVEY_ID)));
  });

  it('unrelated creator는 없는 기본 보고서를 계속 조회할 수 없다', async () => {
    await seed();
    await assertFails(getDoc(doc(fs(OTHER), 'survey_reports', SURVEY_ID)));
  });

  it('admin과 super_admin의 없는 기본 보고서 조회는 유지된다', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(fs(ADMIN), 'survey_reports', SURVEY_ID)));
    await assertSucceeds(getDoc(doc(fs(SUPER_ADMIN, SUPER_ADMIN_EMAIL), 'survey_reports', SURVEY_ID)));
  });

  it('기존 보고서가 있는 owner의 get 권한은 유지된다', async () => {
    await seed();
    await assertSucceeds(getDoc(doc(fs(OWNER), 'survey_reports', 'existing-owner-report')));
  });
});
