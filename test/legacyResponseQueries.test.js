import { beforeEach, describe, expect, it, vi } from 'vitest';

const firestore = vi.hoisted(() => ({ getDocs: vi.fn(), getDoc: vi.fn() }));
vi.mock('../src/firebase/config', () => ({ db: {}, isFirebaseConfigured: true, getFirebaseStatusMessage: () => '' }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...await importOriginal(),
  collection: () => ({}), query: (...args) => args, where: (...args) => args,
  doc: (...args) => args, getDoc: firestore.getDoc,
  orderBy: (...args) => args, limit: (...args) => args, startAfter: (...args) => args,
  getDocs: firestore.getDocs,
}));
import { fetchAllResponsesForSurveyExport, fetchResponsesForSurvey } from '../src/firebase/surveys.js';

const snapshot = (items) => ({ docs: items.map((data, index) => ({ id: `r${index}`, data: () => data })) });
const deleted = { id: 'original', title: '중복 제목', deleted: true };

describe('삭제 설문 응답 목록의 제목 fallback 격리', () => {
  beforeEach(() => { firestore.getDocs.mockReset(); firestore.getDoc.mockReset(); });
  it('다른 설문 ID의 응답을 페이징 목록에 포함하지 않는다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([])).mockResolvedValueOnce(snapshot([{ surveyId: 'copy' }]));
    const page = await fetchResponsesForSurvey(deleted, {}, { paginated: true, pageSize: 20 });
    expect(page.responses).toEqual([]);
    expect(page.source).toBe('surveyTitle');
  });
  it('다음 제목 페이지도 소속 불명 응답을 임의로 표시하지 않는다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([{ surveyTitle: '중복 제목' }]));
    await expect(fetchResponsesForSurvey(deleted, {}, { paginated: true, source: 'surveyTitle', pageSize: 20 })).rejects.toMatchObject({ code: 'ambiguous-legacy-responses' });
  });
  it('비페이징 제목 fallback도 다른 설문을 제외한다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([])).mockResolvedValueOnce(snapshot([{ surveyId: 'copy' }]));
    await expect(fetchResponsesForSurvey(deleted)).resolves.toEqual([]);
  });
  it('제목 확인 권한이 없는 빈 ID 결과를 전체 0건으로 단정하지 않는다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([])).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    await expect(fetchAllResponsesForSurveyExport(deleted)).rejects.toMatchObject({ code: 'legacy-responses-unverifiable' });
  });
  it('활성 설문의 0건은 허용된 ID 조회만 사용하고 제목이 같은 다른 설문을 조회하지 않는다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([]));
    await expect(fetchAllResponsesForSurveyExport({ id: 'active', title: '중복 제목', status: 'published' })).resolves.toEqual([]);
    expect(firestore.getDocs).toHaveBeenCalledTimes(1);
  });
  it('설문 ID 조회 자체가 거부되면 0건으로 바꾸지 않는다', async () => {
    firestore.getDocs.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    await expect(fetchAllResponsesForSurveyExport({ id: 'active', status: 'published' })).rejects.toMatchObject({ code: 'permission-denied' });
  });
  it('제출 시각이 없는 동일 ID 과거 응답도 전체 조회에 포함한다', async () => {
    firestore.getDocs.mockResolvedValueOnce(snapshot([{ surveyId: 'original', answers: [{ questionId: 'old', answer: '기존' }] }]));
    const result = await fetchAllResponsesForSurveyExport(deleted);
    expect(result).toHaveLength(1);
    expect(result[0].answers[0].answer).toBe('기존');
  });
});
