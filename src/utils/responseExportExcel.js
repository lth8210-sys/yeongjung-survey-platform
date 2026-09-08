import ExcelJS from 'exceljs';
import FileSaver from 'file-saver';
import { sanitizeRow } from './csvSafeCell';

const COLORS = {
  header: '2F5EA5',
  headerText: 'FFFFFF',
  border: 'CBD5E1',
  text: '111827',
};

const FONT_NAME = '맑은 고딕';

function getColumnWidth(header, rows, columnIndex) {
  const longestValue = [header, ...rows]
    .map((row) => String(row?.[columnIndex] ?? '').length)
    .reduce((longest, length) => Math.max(longest, length), 0);
  return Math.min(Math.max(longestValue + 2, 12), 40);
}

function applyCellBorder(cell) {
  cell.border = {
    top: { style: 'thin', color: { argb: COLORS.border } },
    bottom: { style: 'thin', color: { argb: COLORS.border } },
    left: { style: 'thin', color: { argb: COLORS.border } },
    right: { style: 'thin', color: { argb: COLORS.border } },
  };
}

/**
 * Creates a workbook from the same row values used by the CSV exports.
 * Phone columns deliberately remain strings and use Excel's Text format so Excel
 * never coerces a Korean contact number to scientific notation.
 */
export function createResponseExportWorkbook({
  sheetName,
  headerRow,
  dataRows,
  phoneColumnIndexes = [],
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '영중폼';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(sheetName);
  const safeHeaderRow = sanitizeRow(headerRow);
  const safeDataRows = dataRows.map((row) => sanitizeRow(row));
  const phoneColumns = new Set(phoneColumnIndexes);

  sheet.addRow(safeHeaderRow);
  safeDataRows.forEach((safeRow) => sheet.addRow(safeRow));

  const header = sheet.getRow(1);
  header.eachCell((cell) => {
    cell.font = { name: FONT_NAME, bold: true, color: { argb: COLORS.headerText } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.header } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    applyCellBorder(cell);
  });
  header.height = 24;

  for (let rowNumber = 2; rowNumber <= safeDataRows.length + 1; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    row.eachCell((cell) => {
      cell.font = { name: FONT_NAME, size: 10, color: { argb: COLORS.text } };
      cell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      applyCellBorder(cell);
    });

    phoneColumns.forEach((columnIndex) => {
      const cell = sheet.getCell(rowNumber, columnIndex + 1);
      cell.value = String(cell.value ?? '');
      cell.numFmt = '@';
    });
  }

  safeHeaderRow.forEach((headerValue, columnIndex) => {
    sheet.getColumn(columnIndex + 1).width = getColumnWidth(headerValue, safeDataRows, columnIndex);
  });
  sheet.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
  if (safeHeaderRow.length > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: safeDataRows.length + 1, column: safeHeaderRow.length },
    };
  }

  return workbook;
}

export async function downloadResponseExportExcel({ filename, ...workbookOptions }) {
  const workbook = createResponseExportWorkbook(workbookOptions);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob(
    [buffer],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  );
  FileSaver.saveAs(blob, filename);
}
