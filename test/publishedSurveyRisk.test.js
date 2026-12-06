import { expect, it } from 'vitest';
import { publishedSurveyRiskSnapshot, shouldConfirmPublishedEdit } from '../src/utils/publishedSurveyRisk';

it('문항 설명 변경은 제외하고 선택지·필수·분기·정원 변경은 감지한다', () => {
  const base = { questions: [{ id: 'q', type: 'singleChoice', title: '제목', description: '설명', options: ['A', 'B'], required: false }], sections: [{ id: 's', title: '페이지' }], quotaEnabled: false, maxResponses: '', quotaConfig: {} };
  const snapshot = publishedSurveyRiskSnapshot(base);
  expect(publishedSurveyRiskSnapshot({ ...base, questions: [{ ...base.questions[0], title: '오타 수정' }] })).toBe(snapshot);
  expect(publishedSurveyRiskSnapshot({ ...base, questions: [{ ...base.questions[0], options: ['A', 'C'] }] })).not.toBe(snapshot);
  expect(publishedSurveyRiskSnapshot({ ...base, questions: [{ ...base.questions[0], required: true }] })).not.toBe(snapshot);
  expect(publishedSurveyRiskSnapshot({ ...base, questions: [{ ...base.questions[0], branching: { enabled: true } }] })).not.toBe(snapshot);
  expect(publishedSurveyRiskSnapshot({ ...base, quotaEnabled: true })).not.toBe(snapshot);
});

it('응답 수를 확인하지 못한 게시 설문은 변경 시 보수적으로 확인한다', () => {
  const args = { isEditMode: true, publishedAtLoad: true, responseCount: null, previous: 'a', current: 'b' };
  expect(shouldConfirmPublishedEdit(args)).toBe(true);
  expect(shouldConfirmPublishedEdit({ ...args, responseCount: 0 })).toBe(false);
  expect(shouldConfirmPublishedEdit({ ...args, current: 'a' })).toBe(false);
});
