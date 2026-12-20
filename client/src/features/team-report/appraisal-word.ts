import type { TableCell } from "docx";

import {
  appraisalTotals,
  type AppraisalUnit,
} from "@/features/team-report/appraisal";
import {
  COLUMNS,
  appraisalPrintGroups,
  monthLabel,
  ratingText,
  type AppraisalExportInput,
} from "@/features/team-report/appraisal-excel";
import { formatScore } from "@/features/team-report/types";
import {
  TOTAL_FILL,
  TableRow,
  cell,
  columnWidths,
  downloadWord,
  headRow,
  landscapeSection,
  signatureTable,
  table,
  text,
} from "@/features/team-report/word";

/*
  Bản WORD (A4 ngang) của "Phụ lục theo dõi, thẩm định tháng" - cùng khuôn với
  bản Excel (appraisal-excel.ts): mỗi đơn vị một khối dòng, TT / đơn vị / tự
  chấm / sau thẩm định / xếp loại gộp dọc suốt khối, tiêu chí và ô tự nhận gộp
  dọc theo nhóm, cuối khối là dòng tổng cộng / trừ của riêng đơn vị.
*/

/** 11 cột chữ dày - in 11pt cho vừa khổ ngang. */
const SIZE = 22;

const score = (value: number | null | undefined) =>
  value === null || value === undefined ? "" : formatScore(value);

function unitRows(
  w: number[],
  ordinal: number,
  unit: AppraisalUnit,
  input: AppraisalExportInput,
): TableRow[] {
  const totals = appraisalTotals(unit);
  const c = (
    value: string | number,
    col: number,
    opts: Parameters<typeof cell>[2] = {},
  ) => cell(value, w[col - 1]!, { size: SIZE, ...opts });

  // Phần giữa (cột 4-9) của từng dòng trong khối.
  const middles: TableCell[][] = [];
  for (const group of appraisalPrintGroups(
    unit,
    input.criteria ?? [],
    input.selfClaims?.[unit.departmentId],
  )) {
    const lines = Math.max(1, group.bonuses.length, group.penalties.length);
    for (let i = 0; i < lines; i += 1) {
      const bonus = group.bonuses[i];
      const penalty = group.penalties[i];
      middles.push([
        // Tiêu chí + tự nhận gộp dọc: chỉ dòng đầu nhóm có ô này.
        ...(i === 0
          ? [
              c(group.label, 4, { rowSpan: lines }),
              c(group.claim, 5, { rowSpan: lines }),
            ]
          : []),
        c(bonus?.evidence ?? "", 6),
        c(score(bonus?.score), 7, { center: true }),
        c(penalty?.content ?? "", 8),
        c(score(penalty?.score), 9, { center: true }),
      ]);
    }
  }
  // Dòng tổng của RIÊNG đơn vị này.
  const total = { bold: true, fill: TOTAL_FILL };
  middles.push([
    c("Tổng điểm cộng / trừ", 4, total),
    c("", 5, total),
    c("", 6, total),
    c(formatScore(totals.bonusTotal), 7, { ...total, center: true }),
    c("", 8, total),
    c(formatScore(totals.penaltyTotal), 9, { ...total, center: true }),
  ]);

  const span = middles.length;
  return middles.map(
    (middle, index) =>
      new TableRow({
        children:
          index === 0
            ? [
                c(ordinal, 1, { center: true, rowSpan: span }),
                c(unit.shortName || unit.departmentName, 2, {
                  center: true,
                  bold: true,
                  rowSpan: span,
                }),
                c(score(unit.selfScore), 3, { center: true, rowSpan: span }),
                ...middle,
                c(score(totals.finalScore), 10, {
                  center: true,
                  bold: true,
                  rowSpan: span,
                }),
                c(ratingText(unit), 11, { center: true, rowSpan: span }),
              ]
            : middle,
      }),
  );
}

/**
 * Xuất bảng thẩm định ra Word. Truyền MỘT đơn vị (single) là bản riêng của
 * đơn vị đó; truyền cả danh sách là bản tổng hợp.
 */
export async function exportAppraisalToWord(
  input: AppraisalExportInput,
  options: { single?: boolean } = {},
) {
  const month = monthLabel(input.periodMonth);
  const single = options.single && input.units.length === 1;
  const only = single ? input.units[0]! : null;
  const w = columnWidths(COLUMNS.map((column) => column.width));
  const h = (title: string, col: number, opts: Parameters<typeof cell>[2]) =>
    cell(title, w[col - 1]!, { head: true, size: SIZE, ...opts });
  const title = (col: number) => COLUMNS[col - 1]!.title;

  const rows: TableRow[] = [
    headRow([
      ...[1, 2, 3, 4].map((col) => h(title(col), col, { rowSpan: 2 })),
      cell("Cộng điểm", w[4]! + w[5]! + w[6]!, {
        head: true,
        size: SIZE,
        columnSpan: 3,
      }),
      cell("Trừ điểm", w[7]! + w[8]!, { head: true, size: SIZE, columnSpan: 2 }),
      ...[10, 11].map((col) => h(title(col), col, { rowSpan: 2 })),
    ]),
    headRow([5, 6, 7, 8, 9].map((col) => h(title(col), col, {}))),
  ];
  input.units.forEach((unit, index) => {
    rows.push(...unitRows(w, index + 1, unit, input));
  });
  if (!input.units.length) {
    rows.push(
      new TableRow({
        children: [
          cell(
            "Chưa có đơn vị nào trong bảng thẩm định.",
            w.reduce((sum, x) => sum + x, 0),
            { size: SIZE, columnSpan: COLUMNS.length },
          ),
        ],
      }),
    );
  }

  const subtitle = [
    /* Bản tổng không ghi tên đội lập - chỉ bản riêng ghi. */
      only && input.teamName ? `Đơn vị thẩm định: ${input.teamName}` : "",
    only ? `Đơn vị được thẩm định: ${only.departmentName}` : "",
    input.statusLabel ?? "",
  ]
    .filter(Boolean)
    .join("   ·   ");

  const name = only
    ? `tham-dinh-${month}-${only.shortName || only.departmentName}`
    : `tham-dinh-${month}-tong-hop`;
  await downloadWord(
    [
      landscapeSection([
        text(`PHỤ LỤC THEO DÕI, THẨM ĐỊNH THÁNG ${month}`, {
          bold: true,
          size: 28,
        }),
        text(subtitle, { spaceAfter: 160 }),
        table(w, rows),
        text("", { spaceAfter: 240 }),
        signatureTable([
          ["LÃNH ĐẠO PHỤ TRÁCH", "", "", "", input.leaderName],
          [""],
          ["CHỈ HUY ĐỘI", "", "", "", input.commanderName],
        ]),
      ]),
    ],
    name,
  );
}
