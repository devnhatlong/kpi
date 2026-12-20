import type { FileChild, TableCell } from "docx";

import { conclusionScoreText } from "@/features/team-report/components/summary-conclusion-fields";
import {
  axisGroupsOf,
  cellValue,
  criteriaCellValue,
  criteriaColumnsOf,
  entryKeysOf,
  formulaText,
  isMultiUnit,
  placeHeaderCells,
  scoreTableLines,
  visibleOf,
  type TeamReportExportInput,
} from "@/features/team-report/excel";
import { formatScore } from "@/features/team-report/types";
import {
  AlignmentType,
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
  Bản WORD (A4 ngang) của một bản báo cáo (ngày / tổng hợp) - cùng bố cục với
  `exportTeamReportToExcel`: bảng A, rồi mỗi trục một bảng (tiêu đề nhiều tầng
  theo mẫu, dòng tổng từng cột, công thức điểm trục, điểm quy đổi), bảng điểm,
  phần kết luận và ký. Mọi phép tính dùng chung hàm với bản Excel.

  Khác Excel ở chỗ mỗi khối là một BẢNG RIÊNG (Excel phải ép chung một lưới
  cột của sheet) - mỗi bảng tự trải hết bề ngang trang.
*/

/** Bảng mẫu thường nhiều cột - in 11pt cho vừa khổ ngang. */
const SIZE = 22;

const show = (value: string | number) =>
  typeof value === "number" ? formatScore(value) : value;
const percent = (value: string | number) =>
  typeof value === "number" ? `${formatScore(value * 100)}%` : value;

// Dải tên khối dính với bảng ngay sau - không bị bỏ lại một mình cuối trang.
const band = (value: string) =>
  text(value, {
    bold: true,
    align: AlignmentType.LEFT,
    spaceAfter: 80,
    keepNext: true,
  });
const gap = () => text("", { spaceAfter: 160 });

export async function exportTeamReportToWord(input: TeamReportExportInput) {
  const { rows, templates, axisScores } = input;
  const criteria = input.criteria ?? null;
  const criteriaColumns = criteriaColumnsOf(criteria);
  const multiUnit = isMultiUnit(rows);
  const unitOffset = multiUnit ? 1 : 0;

  const children: FileChild[] = [
    text(input.title, { bold: true, size: 28 }),
    text(input.meta, { spaceAfter: 120 }),
  ];
  if (input.note?.trim()) {
    children.push(
      text(`Ghi chú: ${input.note.trim()}`, {
        align: AlignmentType.LEFT,
        spaceAfter: 120,
      }),
    );
  }

  // ---------------------------------------------------------------- bảng A
  if (criteria) {
    children.push(
      band(
        `A · DANH MỤC ĐIỂM TIÊU CHÍ CHUNG   ·   Tháng ${criteria.periodMonth.slice(5)}/${criteria.periodMonth.slice(0, 4)}${criteria.saved ? "" : "   ·   chưa chấm"}`,
      ),
    );
    if (!criteriaColumns.length) {
      children.push(
        text("Chưa gán mẫu bảng cho khối A nên không có bộ cột để in.", {
          align: AlignmentType.LEFT,
        }),
      );
    } else {
      const w = columnWidths(
        criteriaColumns.map((column) =>
          column.semanticKey === "criterion" ? 420 : Math.max(70, column.width),
        ),
      );
      const tableRows: TableRow[] = [
        headRow(
          criteriaColumns.map((column, index) =>
            cell(column.title, w[index]!, { head: true, size: SIZE }),
          ),
        ),
      ];
      criteria.rows.forEach((row, rowIndex) => {
        tableRows.push(
          new TableRow({
            children: criteriaColumns.map((column, index) =>
              cell(show(criteriaCellValue(row, rowIndex, column)), w[index]!, {
                size: SIZE,
                center: !(
                  column.semanticKey === "criterion" ||
                  column.dataType === "text"
                ),
              }),
            ),
          }),
        );
      });
      tableRows.push(
        new TableRow({
          children: criteriaColumns.map((column, index) =>
            cell(
              index === 0
                ? "Tổng"
                : column.semanticKey === "criterion_max_score"
                  ? formatScore(criteria.max)
                  : column.key === criteria.scoreColumnKey &&
                      criteria.total !== null
                    ? formatScore(criteria.total)
                    : "",
              w[index]!,
              {
                size: SIZE,
                bold: true,
                fill: TOTAL_FILL,
                center: index > 0,
              },
            ),
          ),
        }),
      );
      children.push(table(w, tableRows));
    }
  }

  // ------------------------------------------------------------- từng trục
  /* Phần B (các trục) luôn bắt đầu ở trang mới - bảng A đứng riêng trang đầu
     (user chốt). Không có bảng A thì B nối ngay dưới tiêu đề. */
  const axisGroups = axisGroupsOf(rows, templates, axisScores);
  if (axisGroups.length) {
    children.push(
      text("B · DANH MỤC NHIỆM VỤ CÔNG TÁC", {
        bold: true,
        size: 26,
        align: AlignmentType.LEFT,
        spaceAfter: 120,
        keepNext: true,
        pageBreakBefore: Boolean(criteria),
      }),
    );
  }
  for (const group of axisGroups) {
    const visible = visibleOf(group.template);
    children.push(
      band(`TRỤC: ${group.axisName}   ·   ${group.rows.length} nhiệm vụ`),
    );
    const placed = group.template
      ? placeHeaderCells(
          group.template.columns,
          group.template.headerGroups ?? [],
          unitOffset,
        )
      : null;
    if (!placed || !visible.length) {
      children.push(
        text("Trục này chưa gắn mẫu bảng nên không có bộ cột để in.", {
          align: AlignmentType.LEFT,
        }),
        gap(),
      );
      continue;
    }

    // Bề rộng cột trong mẫu tính bằng pixel - dùng làm tỉ lệ.
    const w = columnWidths([
      ...(multiUnit ? [168] : []),
      ...visible.map((column) => Math.max(70, column.width)),
    ]);
    const lastCol = w.length;
    const spanWidth = (from: number, span: number) =>
      w.slice(from, from + span).reduce((sum, x) => sum + x, 0);

    // Tiêu đề nhiều tầng: mỗi tầng một dòng, ô gộp theo toạ độ đã xếp sẵn.
    const tableRows: TableRow[] = [];
    for (let r = 0; r < placed.rowCount; r += 1) {
      const cells: TableCell[] = [];
      if (multiUnit && r === 0) {
        cells.push(
          cell(input.unitColumnLabel ?? "Đội", w[0]!, {
            head: true,
            size: SIZE,
            rowSpan: placed.rowCount,
          }),
        );
      }
      for (const item of placed.cells
        .filter((c) => c.row === r)
        .sort((a, b) => a.col - b.col)) {
        cells.push(
          cell(item.label, spanWidth(item.col, item.colSpan), {
            head: true,
            size: SIZE,
            rowSpan: item.rowSpan,
            columnSpan: item.colSpan,
          }),
        );
      }
      tableRows.push(headRow(cells));
    }

    const entry = entryKeysOf(group.template);
    /* Bản gộp nhiều đơn vị: xếp các việc CÙNG đội / tổ liền nhau (đơn vị theo
       thứ tự xuất hiện đầu tiên, trong mỗi đơn vị giữ thứ tự cũ), STT đánh lại
       theo thứ tự mới - rồi cột Đội / Tổ gộp dọc từng đơn vị (user chốt). */
    const ordered = multiUnit
      ? (() => {
          const byUnit = new Map<string, typeof group.rows>();
          for (const row of group.rows) {
            const key = String(row.departmentId ?? row.departmentName ?? "");
            byUnit.set(key, [...(byUnit.get(key) ?? []), row]);
          }
          return [...byUnit.values()].flat();
        })()
      : group.rows;
    const unitOf = (index: number) =>
      String(ordered[index]?.departmentId ?? ordered[index]?.departmentName ?? "");
    ordered.forEach((row, index) => {
      const runStart = index === 0 || unitOf(index - 1) !== unitOf(index);
      let run = 1;
      while (runStart && index + run < ordered.length) {
        if (unitOf(index + run) !== unitOf(index)) break;
        run += 1;
      }
      tableRows.push(
        new TableRow({
          children: [
            ...(multiUnit && runStart
              ? [
                  cell(row.departmentName ?? "", w[0]!, {
                    size: SIZE,
                    rowSpan: run,
                  }),
                ]
              : []),
            ...visible.map((column, colIndex) =>
              cell(
                show(cellValue(row, column, index + 1, entry)),
                w[colIndex + unitOffset]!,
                {
                  size: SIZE,
                  center:
                    column.dataType === "number" || column.semanticKey === "stt",
                },
              ),
            ),
          ],
        }),
      );
    });

    // Ba dòng cuối như mẫu giấy - số lấy từ server, như bản Excel.
    const score = group.score;
    if (score && Object.keys(score.columnTotals).length) {
      const foot = { size: SIZE, bold: true, fill: TOTAL_FILL };
      tableRows.push(
        new TableRow({
          children: w.map((width, col) => {
            if (col === 0) return cell("Tổng từng cột", width, foot);
            const column = visible[col - unitOffset];
            const total = column ? score.columnTotals[column.key] : undefined;
            return cell(total === undefined ? "" : show(total), width, {
              ...foot,
              center: true,
            });
          }),
        }),
      );
      if (score.formula) {
        for (const line of [
          {
            label: `Tổng điểm ${group.axisName.toLowerCase()}`,
            value: formulaText(score.formula, score.axisScore, score.maxScore),
          },
          {
            label: "Điểm quy đổi",
            value: formulaText(
              score.formula,
              score.axisScore,
              score.maxScore,
              score.convertedScore,
            ),
          },
        ]) {
          tableRows.push(
            new TableRow({
              children: [
                cell(line.label, w[0]!, foot),
                ...(lastCol > 1
                  ? [
                      cell(line.value, spanWidth(1, lastCol - 1), {
                        size: SIZE,
                        fill: TOTAL_FILL,
                        center: true,
                        columnSpan: lastCol - 1,
                      }),
                    ]
                  : []),
              ],
            }),
          );
        }
      }
    }
    children.push(table(w, tableRows));
    if (!group.rows.length) {
      children.push(
        text("Trục này chưa có nhiệm vụ nào.", { align: AlignmentType.LEFT }),
      );
    }
    children.push(gap());
  }

  // -------------------------------------------------------- bảng điểm tổng
  if (axisScores.length || criteria) {
    children.push(band("BẢNG ĐIỂM"));
    const w = columnWidths([28, 14, 14, 14, 14]);
    const tableRows: TableRow[] = [
      headRow(
        ["Trục", "Số nhiệm vụ", "Tỉ lệ đạt", "Điểm", "Điểm tối đa"].map(
          (title, index) => cell(title, w[index]!, { head: true }),
        ),
      ),
    ];
    for (const line of scoreTableLines(criteria, axisScores)) {
      tableRows.push(
        new TableRow({
          children: line.cells.map((value, index) =>
            cell(index === 2 ? percent(value) : show(value), w[index]!, {
              center: index > 0,
              bold: line.total,
              fill: line.total ? TOTAL_FILL : undefined,
            }),
          ),
        }),
      );
    }
    children.push(table(w, tableRows));
  }

  // ------------------------------------------------- kết luận + ký tên
  if (input.conclusion) {
    const c = input.conclusion;
    children.push(
      gap(),
      text(
        `Tổng điểm KPI tập thể: ${conclusionScoreText(c.totalScore, c.maxScore)}`,
        { bold: true, align: AlignmentType.LEFT },
      ),
      text(`Đề nghị xếp loại tháng: ${c.proposedRating}`, {
        bold: true,
        align: AlignmentType.LEFT,
        spaceAfter: 240,
      }),
      signatureTable([
        ["LÃNH ĐẠO ĐƠN VỊ", "", "", "", c.leaderName],
        [
          "CÁN BỘ TỔNG HỢP",
          "",
          "",
          "",
          `${c.compilerName} - ${c.compilerPhone}`,
        ],
      ]),
    );
  }

  if (!rows.length) {
    children.push(
      text("Báo cáo chưa có nhiệm vụ nào.", { align: AlignmentType.LEFT }),
    );
  }

  await downloadWord(
    [landscapeSection(children)],
    input.fileTitle || input.title,
  );
}
