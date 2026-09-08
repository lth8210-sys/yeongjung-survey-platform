import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { createResponseExportWorkbook } from '../src/utils/responseExportExcel.js';

function createWorkbook(phoneValues) {
  return createResponseExportWorkbook({
    sheetName: '응답 원본',
    headerRow: ['이름', '연락처', '자유서술'],
    dataRows: phoneValues.map((phone) => ['홍길동', phone, '정상 값']),
    phoneColumnIndexes: [1],
  });
}

describe('response export Excel', () => {
  it('stores original name and mobile number without masked previews after XLSX serialization', async () => {
    const workbook = createResponseExportWorkbook({
      sheetName: '응답 원본',
      headerRow: ['이름', '연락처'],
      dataRows: [['김선', '01012340459']],
      phoneColumnIndexes: [1],
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const loadedWorkbook = new ExcelJS.Workbook();
    await loadedWorkbook.xlsx.load(buffer);
    const cell = loadedWorkbook.getWorksheet('응답 원본').getCell(2, 2);

    expect(loadedWorkbook.getWorksheet('응답 원본').getCell(2, 1).value).toBe('김선');
    expect(cell.value).toBe('01012340459');
    expect(typeof cell.value).toBe('string');
    expect(cell.numFmt).toBe('@');
    expect(cell.value).not.toBe('010-****-0459');
    expect(loadedWorkbook.getWorksheet('응답 원본').getCell(2, 1).value).not.toBe('김*선');
  });

  it('preserves non-mobile, international, and already-formatted contacts without reformatting', () => {
    const phoneValues = ['021234567', '07012345678', '15881234', '+82 10 1234 5678', '010-1234-5678'];
    const sheet = createWorkbook(phoneValues).getWorksheet('응답 원본');

    phoneValues.forEach((phone, index) => {
      const cell = sheet.getCell(index + 2, 2);
      // The leading apostrophe is Excel's existing formula-injection safeguard;
      // Excel displays it as the original international phone value.
      const expected = phone.startsWith('+') ? `'${phone}` : phone;
      expect(cell.value).toBe(expected);
      expect(typeof cell.value).toBe('string');
      expect(cell.numFmt).toBe('@');
    });
  });

  it('keeps formula-injection protection while leaving non-phone cells unchanged', () => {
    const workbook = createResponseExportWorkbook({
      sheetName: '명단형',
      headerRow: ['이름', '연락처', '비고'],
      dataRows: [['=unsafe', '01012345678', '자유서술']],
      phoneColumnIndexes: [1],
    });
    const sheet = workbook.getWorksheet('명단형');

    expect(sheet.getCell(2, 1).value).toBe("'=unsafe");
    expect(sheet.getCell(2, 2).value).toBe('01012345678');
    expect(sheet.getCell(2, 2).numFmt).toBe('@');
    expect(sheet.getCell(2, 3).value).toBe('자유서술');
  });
});
