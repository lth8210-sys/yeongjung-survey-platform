import { describe, expect, it } from 'vitest';
import { loadReportSources } from '../src/utils/reportSources.js';

describe('저장 보고서와 전체 응답 조회', () => {
  it('응답 권한 오류에도 권한이 확인된 저장 원문을 돌려주고 통계 데이터는 제공하지 않는다', async () => {
    const report = { sections: { overviewText: '저장된 원문' } };
    const denied = Object.assign(new Error('거부'), { code: 'permission-denied' });
    const result = await loadReportSources(async () => { throw denied; }, async () => report);
    expect(result).toEqual({ responses: null, report, responseError: denied });
  });
  it('저장 보고서가 없으면 조회 실패를 전파하고 0건처럼 취급하지 않는다', async () => {
    await expect(loadReportSources(async () => { throw new Error('offline'); }, async () => null)).rejects.toThrow('offline');
  });
  it('보고서 권한 오류는 응답 조회 성공이어도 전파한다', async () => {
    await expect(loadReportSources(async () => [], async () => { throw new Error('permission-denied'); })).rejects.toThrow('permission-denied');
  });
  it('재시도 성공과 실제 0건을 구분한다', async () => {
    const result = await loadReportSources(async () => [], async () => null);
    expect(result).toEqual({ responses: [], report: null, responseError: null });
  });
});
