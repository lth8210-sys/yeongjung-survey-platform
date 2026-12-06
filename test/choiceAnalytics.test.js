import { describe, expect, it } from 'vitest';
import { buildSurveyAnalytics, completeResponsesForAnalytics } from '../src/utils/surveyAnalytics.js';
import { createStatisticsWorkbook } from '../src/utils/statisticsExcel.js';
import { createSurveyReportDocument } from '../src/utils/reportDocx.js';
import { Packer } from 'docx';
import JSZip from 'jszip';

describe('객관식 공통 집계', () => {
  const survey = { title: '합성 설문', questions: [
    { id: 'q1', title: '변경된 제목', type: 'multipleChoice', options: ['A', 'B', 'C'] },
    { id: 'q2', title: '단일', type: 'singleChoice', options: ['예', '아니오'] },
    { id: 'q3', title: '드롭다운', type: 'dropdown', options: ['선택'] },
  ] };
  const responses = [
    { answers: [{ questionId: 'q1', answer: ['A', 'B'] }, { questionId: 'q2', answer: '예' }, { questionId: 'q3', answer: '기타: 직접 입력' }] },
    { answers: [{ questionId: 'q1', answer: ['A', '옛 선택지'] }], visibleQuestionIds: ['q2'], skippedQuestionIds: ['q3'] },
    { answers: [], visibleQuestionIds: ['q1'] },
  ];
  it('유효 응답자를 분모로 집계하고 미노출과 알 수 없는 결측을 분리한다', () => {
    const rows = buildSurveyAnalytics(survey, responses).choiceRows;
    expect(rows[0]).toMatchObject({ totalCount: 3, validCount: 2, unanswered: 1, notShown: 0, unknown: 0 });
    expect(rows[0].options).toEqual(expect.arrayContaining([{ label: 'A', count: 2, percent: 1 }, { label: 'B', count: 1, percent: 0.5 }, { label: 'C', count: 0, percent: 0 }, { label: '옛 선택지', count: 1, percent: 0.5 }]));
    expect(rows[1]).toMatchObject({ validCount: 1, unanswered: 1, unknown: 1 });
    expect(rows[2]).toMatchObject({ validCount: 1, notShown: 1, unknown: 1 });
    expect(rows[2].options).toContainEqual({ label: '기타: 직접 입력', count: 1, percent: 1 });
  });
  it('Excel의 빈도·분모가 공통 집계와 일치한다', async () => {
    const workbook = await createStatisticsWorkbook({ survey, responses });
    const sheet = workbook.getWorksheet('객관식 빈도분석');
    expect(sheet.getRow(4).values.slice(1)).toEqual(['변경된 제목', 'A', 2, 1, 2, 3, 1, 0, 0]);
  });
  it('응답이 없어도 선택지를 0으로 유지한다', () => {
    expect(buildSurveyAnalytics(survey, []).choiceRows[0]).toMatchObject({ totalCount: 0, validCount: 0, options: [{ label: 'A', count: 0, percent: 0 }, { label: 'B', count: 0, percent: 0 }, { label: 'C', count: 0, percent: 0 }] });
  });
  it('DOCX에 같은 객관식 수치와 미응답 구분을 기록한다', async () => {
    const analytics = buildSurveyAnalytics(survey, responses);
    const doc = createSurveyReportDocument({ survey, analytics, responseCount: 3, reportMeta: { title: '결과' }, sections: {}, displayedProgramRows: [], sectionNumbers: { final: 2 }, tocItems: [] });
    const zip = await JSZip.loadAsync(await Packer.toBuffer(doc));
    const xml = await zip.file('word/document.xml').async('string');
    expect(xml).toContain('전체 3명 · 유효 2명 · 무응답 1명 · 미노출 0명 · 구분 불가 0명');
    expect(xml).toContain('옛 선택지');
    expect(xml).toContain('기타: 직접 입력');
    expect(xml).toContain('100.0%');
    expect(xml).toContain('50.0%');
  });
  it('조회 중과 실패에는 일부 응답을 분석하지 않고 재시도 성공과 빈 결과를 구분한다', () => {
    expect(completeResponsesForAnalytics('loading', responses)).toEqual([]);
    expect(completeResponsesForAnalytics('partial', responses)).toEqual([]);
    expect(completeResponsesForAnalytics('ready', responses)).toBe(responses);
    expect(completeResponsesForAnalytics('ready', [])).toEqual([]);
  });
  it('선택하지 않은 척도는 0점으로 집계하지 않고 실제 0점은 유지한다', () => {
    const scale = { questions: [{ id: 's', title: '척도', type: 'linearScale', settings: { min: 0, max: 10 } }] };
    const result = buildSurveyAnalytics(scale, [{ answers: [{ questionId: 's', answer: '' }] }, { answers: [{ questionId: 's', answer: null }] }, { answers: [{ questionId: 's', answer: '0' }] }, { answers: [{ questionId: 's', answer: '10' }] }]);
    expect(result.scoredRows[0].count).toBe(2);
    expect(result.scoredRows[0].average).toBe(5);
    expect(result.totalAverage).toBe(5);
  });
});
