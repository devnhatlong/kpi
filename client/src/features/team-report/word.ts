import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type ISectionOptions,
} from "docx";
import { saveAs } from "file-saver";

import { slugify } from "@/features/team-report/excel";

/*
  Khung chung cho các bản xuất WORD A4 NGANG (biểu dương / phê bình, thẩm
  định...): chữ Times New Roman, ô có viền và căn giữa dọc (cùng quy ước Excel),
  tiêu đề cột chỉ in một lần ở đầu bảng.
*/

export { AlignmentType, TableRow };

const FONT = "Times New Roman";
/** Cỡ chữ tính theo nửa point (docx). */
export const SIZE_TEXT = 26;
export const SIZE_TABLE = 24;
export const HEAD_FILL = "E2E8F0";
export const TOTAL_FILL = "F1F5F9";

/** A4 dọc theo twip; docx tự đảo khi đặt LANDSCAPE. */
const A4_WIDTH = 11906;
const A4_HEIGHT = 16838;
const MARGIN = { top: 851, bottom: 851, left: 1134, right: 851 };
const CONTENT_WIDTH = A4_HEIGHT - MARGIN.left - MARGIN.right;

const BORDER = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const borders = (b: typeof BORDER | typeof NO_BORDER) => ({
  top: b,
  bottom: b,
  left: b,
  right: b,
});

type Align = (typeof AlignmentType)[keyof typeof AlignmentType];

/** Đổi tỉ lệ cột (giống độ rộng cột Excel) ra twip, tổng = bề rộng trang. */
export const columnWidths = (weights: number[]) => {
  const total = weights.reduce((sum, w) => sum + w, 0);
  return weights.map((w) => Math.floor((w / total) * CONTENT_WIDTH));
};

export const text = (
  value: string,
  opts: {
    bold?: boolean;
    italic?: boolean;
    size?: number;
    align?: Align;
    spaceAfter?: number;
    keepNext?: boolean;
    pageBreakBefore?: boolean;
  } = {},
) =>
  new Paragraph({
    alignment: opts.align ?? AlignmentType.CENTER,
    keepNext: opts.keepNext,
    pageBreakBefore: opts.pageBreakBefore,
    spacing: { after: opts.spaceAfter ?? 0 },
    // Giữ xuống dòng người dùng gõ trong ô nội dung.
    children: value.split(/\r?\n/).map(
      (line, index) =>
        new TextRun({
          text: line,
          break: index > 0 ? 1 : undefined,
          bold: opts.bold,
          italics: opts.italic,
          size: opts.size ?? SIZE_TEXT,
          font: FONT,
        }),
    ),
  });

/** Ô bảng: viền đơn, căn giữa dọc. */
export const cell = (
  value: string | number,
  width: number,
  opts: {
    head?: boolean;
    bold?: boolean;
    center?: boolean;
    fill?: string;
    size?: number;
    rowSpan?: number;
    columnSpan?: number;
  } = {},
) =>
  new TableCell({
    width: { size: width, type: WidthType.DXA },
    rowSpan: opts.rowSpan && opts.rowSpan > 1 ? opts.rowSpan : undefined,
    columnSpan:
      opts.columnSpan && opts.columnSpan > 1 ? opts.columnSpan : undefined,
    verticalAlign: VerticalAlign.CENTER,
    borders: borders(BORDER),
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    shading:
      opts.head || opts.fill
        ? {
            type: ShadingType.CLEAR,
            color: "auto",
            fill: opts.fill ?? HEAD_FILL,
          }
        : undefined,
    children: [
      text(String(value), {
        // Dòng tiêu đề dính với dòng kế - không bị bỏ lại một mình cuối trang.
        keepNext: opts.head,
        bold: opts.head || opts.bold,
        size: opts.size ?? SIZE_TABLE,
        align:
          opts.head || opts.center ? AlignmentType.CENTER : AlignmentType.LEFT,
      }),
    ],
  });

export const table = (widths: number[], rows: TableRow[]) =>
  new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    rows,
  });

/** Dòng tiêu đề cột - chỉ in MỘT lần ở đầu bảng, không lặp lại mỗi trang (user chốt). */
export const headRow = (cells: TableCell[]) =>
  new TableRow({ cantSplit: true, children: cells });

/** Khối ký tên không viền: mỗi phần tử là một cột chữ ký (dòng đầu, cuối đậm). */
export const signatureTable = (columns: string[][]) => {
  const width = Math.floor(CONTENT_WIDTH / columns.length);
  return new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    columnWidths: columns.map(() => width),
    layout: TableLayoutType.FIXED,
    borders: {
      ...borders(NO_BORDER),
      insideHorizontal: NO_BORDER,
      insideVertical: NO_BORDER,
    },
    rows: [
      new TableRow({
        cantSplit: true,
        children: columns.map(
          (lines) =>
            new TableCell({
              width: { size: width, type: WidthType.DXA },
              borders: borders(NO_BORDER),
              children: lines.map((line, index) =>
                text(line, {
                  bold: index === 0 || index === lines.length - 1,
                }),
              ),
            }),
        ),
      }),
    ],
  });
};

/** Một section A4 ngang (mỗi section sang trang mới). */
export const landscapeSection = (
  children: ISectionOptions["children"],
): ISectionOptions => ({
  properties: {
    page: {
      size: {
        width: A4_WIDTH,
        height: A4_HEIGHT,
        orientation: PageOrientation.LANDSCAPE,
      },
      margin: MARGIN,
    },
  },
  children,
});

export async function downloadWord(sections: ISectionOptions[], name: string) {
  const doc = new Document({
    styles: {
      default: { document: { run: { font: FONT, size: SIZE_TEXT } } },
    },
    sections,
  });
  saveAs(await Packer.toBlob(doc), `${slugify(name)}.docx`);
}
