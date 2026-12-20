import {
  groupAdvancedRows,
  groupPraisesByCriteria,
  type CommendationAdvancedRow,
  type CommendationExportRow,
  type CommendationUnitOrder,
} from "@/features/team-report/commendation-excel";
import {
  AlignmentType,
  TableRow,
  cell,
  columnWidths,
  downloadWord as download,
  headRow,
  landscapeSection,
  table,
  text,
} from "@/features/team-report/word";

/*
  Bản WORD (A4 ngang) của "Xuất tổng hợp" và "Xuất nâng cao" ở hộp đến bảng
  biểu dương, phê bình. Bố cục bám đúng bản Excel cùng tên - dữ liệu gom/xếp
  bằng chung hàm với Excel - mỗi THÁNG một section (sang trang mới).
*/

const pageHeader = (subtitle: string, month: string, scope: string) => {
  const [y, m] = month.split("-");
  return [
    text("BẢNG TỔNG HỢP", { bold: true, size: 28 }),
    text(subtitle, { bold: true }),
    text(
      `(Ban hành kèm theo Công văn số:         /CAT-PV01-Đ4 ngày        /${m}/${y})`,
      { italic: true, spaceAfter: 120 },
    ),
    text(`Đơn vị: ${scope}`, { align: AlignmentType.LEFT, spaceAfter: 120 }),
  ];
};

const sortedMonths = (months: string[]) =>
  [...new Set(months)].sort((a, b) => b.localeCompare(a));

/**
 * Word của "Xuất tổng hợp": mỗi tháng một section, dòng mọi đơn vị gộp chung,
 * biểu dương gom theo nhóm nội dung, kèm cột "Đơn vị đề xuất".
 */
export async function exportCommendationsCombinedWord(input: {
  criteria: Array<{ id: string; name: string }>;
  sheets: Array<{
    periodMonth: string;
    departmentName: string;
    praises: CommendationExportRow[];
    criticisms: CommendationExportRow[];
  }>;
  scopeLabel: string;
}) {
  const w = columnWidths([5, 30, 24, 50, 32, 16, 18]);
  const months = sortedMonths(input.sheets.map((s) => s.periodMonth));

  const sections = months.map((month) => {
    const [y, m] = month.split("-");
    const sheets = input.sheets.filter((s) => s.periodMonth === month);
    const tag = (rows: CommendationExportRow[], source: string) =>
      rows.map((row) => ({ ...row, source }));
    const praises = sheets.flatMap((s) => tag(s.praises, s.departmentName));
    const criticisms = sheets.flatMap((s) =>
      tag(s.criticisms, s.departmentName),
    );

    // ------------------------------------------------------ 1. biểu dương
    const praiseRows: TableRow[] = [
      headRow([
        cell("TT", w[0]!, { head: true }),
        cell("Nhóm nội dung đề xuất biểu dương", w[1]!, { head: true }),
        cell("Đơn vị, địa phương được biểu dương", w[2]!, { head: true }),
        cell(
          "Nội dung, kết quả nổi bật đã có văn bản ghi nhận hoặc đề xuất biểu dương",
          w[3]!,
          { head: true },
        ),
        cell("Căn cứ, tài liệu kiểm chứng", w[4]!, { head: true }),
        cell("Ghi chú", w[5]!, { head: true }),
        cell("Đơn vị đề xuất", w[6]!, { head: true }),
      ]),
    ];
    groupPraisesByCriteria(input.criteria, praises).forEach((group, index) => {
      const count = Math.max(1, group.rows.length);
      for (let i = 0; i < count; i += 1) {
        const row = group.rows[i];
        praiseRows.push(
          new TableRow({
            children: [
              // TT + nhóm gộp dọc: chỉ dòng đầu của nhóm có ô này.
              ...(i === 0
                ? [
                    cell(index + 1, w[0]!, { center: true, rowSpan: count }),
                    cell(group.name, w[1]!, { rowSpan: count }),
                  ]
                : []),
              cell(row?.units ?? "", w[2]!),
              cell(row?.content ?? "", w[3]!),
              cell(row?.evidence ?? "", w[4]!),
              cell(row?.note ?? "", w[5]!),
              cell(row?.source ?? "", w[6]!),
            ],
          }),
        );
      }
    });

    // ---------------------------------------------- 2. phê bình, chấn chỉnh
    const criticismRows: TableRow[] = [
      headRow([
        cell("TT", w[0]!, { head: true }),
        cell("Đơn vị, địa phương bị đề xuất phê bình, chấn chỉnh", w[1]!, {
          head: true,
        }),
        cell(
          "Nội dung tồn tại, hạn chế đã có văn bản thể hiện hoặc cần phê bình, chấn chỉnh",
          w[2]! + w[3]!,
          { head: true, columnSpan: 2 },
        ),
        cell("Căn cứ, tài liệu kiểm chứng", w[4]!, { head: true }),
        cell("Ghi chú", w[5]!, { head: true }),
        cell("Đơn vị đề xuất", w[6]!, { head: true }),
      ]),
    ];
    const list = criticisms.length
      ? criticisms
      : [null as (CommendationExportRow & { source: string }) | null];
    list.forEach((row, index) => {
      criticismRows.push(
        new TableRow({
          children: [
            cell(row ? index + 1 : "", w[0]!, { center: true }),
            cell(row?.units ?? "", w[1]!),
            cell(row?.content ?? "", w[2]! + w[3]!, { columnSpan: 2 }),
            cell(row?.evidence ?? "", w[4]!),
            cell(row?.note ?? "", w[5]!),
            cell(row?.source ?? "", w[6]!),
          ],
        }),
      );
    });

    return landscapeSection([
      ...pageHeader(
        `Nội dung biểu dương, phê bình, chấn chỉnh Công an các đơn vị, địa phương tháng ${m}/${y}`,
        month,
        `${input.scopeLabel} (${sheets.length} đơn vị)`,
      ),
      text("1. Bảng nội dung biểu dương", {
        bold: true,
        align: AlignmentType.LEFT,
        spaceAfter: 80,
      }),
      table(w, praiseRows),
      text("", { spaceAfter: 120 }),
      text("2. Bảng nội dung phê bình, chấn chỉnh", {
        bold: true,
        align: AlignmentType.LEFT,
        spaceAfter: 80,
      }),
      table(w, criticismRows),
    ]);
  });

  const label = months.length === 1 ? months[0]! : "nhieu-thang";
  await download(sections, `bieu-duong-phe-binh-tong-hop-${label}`);
}

/**
 * Word của "Xuất nâng cao": một loại mỗi file, mỗi đơn vị một dòng (gộp dọc
 * khi nhiều nội dung), thứ tự đơn vị như bản Excel.
 */
export async function exportCommendationsAdvancedWord(input: {
  kind: "PRAISE" | "CRITICISM";
  units: CommendationUnitOrder[];
  sheets: Array<{ periodMonth: string; rows: CommendationAdvancedRow[] }>;
  scopeLabel: string;
}) {
  const praise = input.kind === "PRAISE";
  const w = columnWidths([6, 28, 52, 34, 18, 22]);
  const months = sortedMonths(input.sheets.map((s) => s.periodMonth));

  const sections = months.map((month) => {
    const [y, m] = month.split("-");
    const rows = input.sheets
      .filter((s) => s.periodMonth === month)
      .flatMap((s) => s.rows);

    const tableRows: TableRow[] = [
      headRow(
        [
          "TT",
          praise
            ? "Đơn vị, địa phương được biểu dương"
            : "Đơn vị, địa phương bị đề xuất phê bình, chấn chỉnh",
          praise
            ? "Nội dung, kết quả nổi bật đã có văn bản ghi nhận hoặc đề xuất biểu dương"
            : "Nội dung tồn tại, hạn chế đã có văn bản thể hiện hoặc cần phê bình, chấn chỉnh",
          "Căn cứ, tài liệu kiểm chứng",
          "Ghi chú",
          "Đơn vị đề xuất",
        ].map((title, index) => cell(title, w[index]!, { head: true })),
      ),
    ];
    groupAdvancedRows(input.units, rows).forEach(({ unit, items }, index) => {
      const lines = Math.max(1, items.length);
      for (let i = 0; i < lines; i += 1) {
        const item = items[i];
        tableRows.push(
          new TableRow({
            children: [
              ...(i === 0
                ? [
                    cell(index + 1, w[0]!, { center: true, rowSpan: lines }),
                    cell(unit.label, w[1]!, { rowSpan: lines }),
                  ]
                : []),
              cell(item?.content ?? "", w[2]!),
              cell(item?.evidence ?? "", w[3]!),
              cell(item?.note ?? "", w[4]!),
              cell(item?.source ?? "", w[5]!),
            ],
          }),
        );
      }
    });

    return landscapeSection([
      ...pageHeader(
        praise
          ? `Nội dung biểu dương Công an các đơn vị, địa phương tháng ${m}/${y}`
          : `Nội dung phê bình, chấn chỉnh Công an các đơn vị, địa phương tháng ${m}/${y}`,
        month,
        input.scopeLabel,
      ),
      table(w, tableRows),
    ]);
  });

  const label = months.length === 1 ? months[0]! : "nhieu-thang";
  await download(
    sections,
    `${praise ? "bieu-duong" : "phe-binh"}-tong-hop-${label}`,
  );
}
