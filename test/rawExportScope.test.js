import { describe, expect, it } from 'vitest';
import { getRawExportScope, rawExportFilename } from '../src/utils/rawExportScope.js';

describe('원본 다운로드 범위', () => {
  it('전체 조회 성공 시 페이지와 관계없이 전체 응답을 사용하고 기존 이름을 유지한다', () => {
    const scope = getRawExportScope('ready', [{ id: 1 }, { id: 2 }], [{ id: 1 }]);
    expect(scope).toEqual({ complete: true, responses: [{ id: 1 }, { id: 2 }] });
    expect(rawExportFilename('설문', scope, 'csv')).toBe('설문-응답원본.csv');
  });
  it('조회 실패와 진행 중에는 현재 조회분과 건수를 파일명에 명시한다', () => {
    for (const status of ['partial', 'loading']) {
      const scope = getRawExportScope(status, [{ id: 'stale' }], [{ id: 1 }]);
      expect(scope).toEqual({ complete: false, responses: [{ id: 1 }] });
      expect(rawExportFilename('설문', scope, 'xlsx')).toBe('설문-조회분-1건-응답원본.xlsx');
    }
  });
  it('실제 0건은 오래된 페이지 응답으로 대체하지 않는다', () => {
    expect(getRawExportScope('ready', [], [{ id: 'stale' }])).toEqual({ complete: true, responses: [] });
  });
});
