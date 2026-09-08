import { describe, expect, it } from 'vitest';
import {
  getRevealedIdentityAnswer,
  isNameExportColumn,
  isPhoneExportColumn,
} from '../src/utils/excelPiiExport.js';

const revealedPii = {
  piiProtected: true,
  answers: {
    name: '김선',
    phone: '01012340459',
    address: '서울시 영등포구',
  },
};

describe('Excel identity PII export', () => {
  it('identifies phone and legacy contact-title columns without touching unrelated fields', () => {
    expect(isPhoneExportColumn({ type: 'phone', title: '휴대전화' })).toBe(true);
    expect(isPhoneExportColumn({ type: 'shortText', title: '연락처' })).toBe(true);
    expect(isNameExportColumn({ type: 'shortText', title: '성명' })).toBe(true);
    expect(isNameExportColumn({ type: 'shortText', title: '주소' })).toBe(false);
  });

  it('uses original name and phone values, never their masked preview values', () => {
    expect(getRevealedIdentityAnswer({ questionId: 'name', questionTitle: '이름' }, revealedPii)).toEqual({
      found: true,
      value: '김선',
    });
    expect(getRevealedIdentityAnswer({ questionId: 'phone', questionType: 'phone' }, revealedPii)).toEqual({
      found: true,
      value: '01012340459',
    });
    expect(getRevealedIdentityAnswer({ questionId: 'address', questionTitle: '주소' }, revealedPii)).toEqual({
      found: false,
      value: undefined,
    });
  });

  it('does not use any revealed value when the server did not confirm protected PII', () => {
    expect(
      getRevealedIdentityAnswer(
        { questionId: 'phone', questionType: 'phone' },
        { piiProtected: false, answers: { phone: '01012340459' } },
      ),
    ).toEqual({ found: false, value: undefined });
  });
});
