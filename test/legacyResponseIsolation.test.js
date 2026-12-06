import { describe, expect, it } from 'vitest';
import { resolveLegacyResponseCandidates } from '../src/firebase/surveys.js';

describe('제목 기반 legacy 응답 격리', () => {
  it('동일 제목의 다른 설문 응답은 0건 설문에 섞지 않는다', () => {
    expect(resolveLegacyResponseCandidates('empty-survey', [{ surveyId: 'other-survey' }])).toEqual([]);
  });
  it('동일 ID만 허용하여 제목 변경과 삭제 여부가 소속을 바꾸지 않는다', () => {
    const own = { surveyId: 'original', surveyTitle: '이전 제목' };
    expect(resolveLegacyResponseCandidates('original', [own, { surveyId: 'copy', surveyTitle: '이전 제목' }])).toEqual([own]);
  });
  it('ID가 없는 과거 응답은 소속을 추정하지 않고 명시적으로 중단한다', () => {
    expect(() => resolveLegacyResponseCandidates('survey', [{ surveyTitle: '같은 제목' }])).toThrow('소속을 확인할 수 없습니다');
  });
});
