import type { ApiResponse } from "@/features/auth/types";
import { api, unwrapData, unwrapPaginated } from "@/lib/api-client";
import type {
  ReturnTarget,
  StageReturn,
} from "@/features/team-report/stages";
import type {
  TeamReportAdjustmentData,
  TeamReportAdjustmentInboxRow,
  TeamReportAxisScore,
  TeamReportSummaryCriteria,
  TeamReportCatalogs,
  TeamReportClassifyBoard,
  TeamReportConclusion,
  TeamReportCriteriaData,
  TeamReportDay,
  TeamReportDayStatus,
  TeamReportPeriod,
  TeamReportRecipient,
  TeamReportSheet,
  TeamReportSummary,
  TeamReportSummaryViewerRole,
  TeamReportRouteUnitView,
  TeamReportUnitRole,
  TeamReportSummaryCandidates,
  TeamReportTask,
  TeamReportTemplate,
  TeamReportUnitDay,
} from "@/features/team-report/types";

/**
 * Khoá SWR của bản nghiệp vụ mới.
 *
 * Tiền tố riêng `team-report` để không đụng khoá của bản cũ - hai bản có thể
 * cùng mở trong một phiên, trùng khoá là màn này nạp lại làm hỏng cache màn kia.
 */
export const teamReportKeys = {
  sheet: (reportDate: string, q: string) =>
    ["team-report", "sheet", reportDate, q] as const,
  classify: (reportDate: string) =>
    ["team-report", "classify", reportDate] as const,
  incoming: (params: TeamReportInboxQuery) =>
    [
      "team-report",
      "incoming",
      params.fromDate ?? "",
      params.toDate ?? "",
      params.status ?? "",
      params.departmentId ?? "",
      params.page ?? 1,
      params.limit ?? 20,
    ] as const,
  unitIncoming: (params: TeamReportInboxQuery) =>
    [
      "team-report",
      "incoming-units",
      params.fromDate ?? "",
      params.toDate ?? "",
      params.status ?? "",
      params.page ?? 1,
      params.limit ?? 20,
    ] as const,
  day: (id: string) => ["team-report", "day", id] as const,
  /* Cấp lập bản nằm trong khoá: cùng một tài khoản phòng vừa xem bản mình lập
     vừa xem bản các đội trình lên, hai thứ khác nhau mà trùng khoá thì màn này
     nạp lại làm hỏng cache màn kia. */
  summaries: (
    status: string,
    page: number,
    level = "TEAM",
    q = "",
    period = "",
  ) => ["team-report", "summaries", level, status, page, q, period] as const,
  summaryInbox: (params: TeamReportSummaryInboxQuery) =>
    [
      "team-report",
      "summary-inbox",
      params.status ?? "",
      params.q ?? "",
      params.departmentId ?? "",
      params.period ?? "",
      params.fromDate ?? "",
      params.toDate ?? "",
      params.page ?? 1,
      params.limit ?? 20,
    ] as const,
  summary: (id: string, level = "TEAM") =>
    ["team-report", "summary", level, id] as const,
  summaryCandidates: (
    fromDate: string,
    toDate: string,
    q: string,
    scope: "PERIOD" | "ALL" = "PERIOD",
    level = "TEAM",
    departmentIds = "",
  ) =>
    [
      "team-report",
      "summary-candidates",
      level,
      fromDate,
      toDate,
      q,
      scope,
      departmentIds,
    ] as const,
  recipients: (level = "TEAM") => ["team-report", "recipients", level] as const,
  adjustments: (periodMonth: string) =>
    ["team-report", "adjustments", periodMonth] as const,
  adjustmentInbox: (status: string, page: number) =>
    ["team-report", "adjustment-inbox", status, page] as const,
  adjustmentIncoming: (id: string) =>
    ["team-report", "adjustment-incoming", id] as const,
  criteria: (periodMonth: string) =>
    ["team-report", "criteria", periodMonth] as const,
  criteriaReferences: (periodMonth: string) =>
    ["team-report", "criteria-references", periodMonth] as const,
};

// ------------------------------------------------------ giai đoạn 1: nhập thô

export function fetchTeamReportSheet(params: {
  reportDate?: string;
  q?: string;
}) {
  return unwrapData(
    api.get<ApiResponse<TeamReportSheet>>("/team-report/sheet", {
      params: {
        ...(params.reportDate ? { reportDate: params.reportDate } : {}),
        ...(params.q?.trim() ? { q: params.q.trim() } : {}),
      },
    }),
  );
}

export type TeamReportTaskInput = {
  name: string;
  deadline?: string;
  /** Sản phẩm - ô chữ tự do, đội tự đặt lúc khai. */
  product?: string;
};

export function createTeamReportTask(
  input: TeamReportTaskInput & {
    /** Nhập bù cho một ngày trước trong tháng; bỏ trống = hôm nay. */
    reportDate?: string;
  },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportTask>>("/team-report/tasks", input),
  );
}

/**
 * Chuyển ngày khai của một nhiệm vụ - việc lỡ nhập muộn (sáng 15 mới nhập việc
 * của kỳ trước). Server áp đúng luật nhập bù.
 */
export function moveTeamReportTaskDate(
  id: string,
  input: { version: number; createdDate: string },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportTask>>(
      `/team-report/tasks/${id}/created-date`,
      input,
    ),
  );
}

/**
 * Sửa một dòng. `version` là bắt buộc và phải là số bản vừa đọc về.
 *
 * Cả đội gõ chung một bảng qua một tài khoản, nên đây là thứ duy nhất ngăn hai
 * người đè mất phần của nhau. Server lệch version thì trả 409.
 */
export function updateTeamReportTask(
  id: string,
  input: TeamReportTaskInput & { version: number },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportTask>>(`/team-report/tasks/${id}`, input),
  );
}

export function deleteTeamReportTask(id: string) {
  return unwrapData(
    api.delete<ApiResponse<{ id: string }>>(`/team-report/tasks/${id}`),
  );
}

/**
 * Đóng một nhiệm vụ. Có hiệu lực NGAY, không chờ tới lượt gửi.
 *
 * `done: true` là làm xong - không hỏi lý do. Không có `done` thì bắt buộc
 * `reason`: dừng một việc đang chạy là chuyện cấp trên cần đọc được vì sao.
 *
 * Việc đóng hôm nay vẫn nằm trong bảng hôm nay, chỉ vắng mặt từ ngày mai - nên
 * đánh dấu sớm không làm nó rơi khỏi báo cáo đang soạn.
 */
export function closeTeamReportTask(
  id: string,
  input: {
    version: number;
    done?: boolean;
    reason?: string;
    /** Đóng từ bảng ngày cũ: ngày xong là ngày đó. Trống = hôm nay. */
    closedDate?: string;
  },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportTask>>(
      `/team-report/tasks/${id}/close`,
      input,
    ),
  );
}

/** Đường lùi cho lần bấm nhầm - đóng có hiệu lực ngay nên phải mở lại được. */
export function reopenTeamReportTask(id: string, input: { version: number }) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportTask>>(
      `/team-report/tasks/${id}/reopen`,
      input,
    ),
  );
}

// ------------------------------------------------------ giai đoạn 2: phân loại

export function fetchTeamReportClassify(params: { reportDate?: string }) {
  return unwrapData(
    api.get<ApiResponse<TeamReportClassifyBoard>>("/team-report/classify", {
      params: params.reportDate ? { reportDate: params.reportDate } : {},
    }),
  );
}

/**
 * Phân loại một dòng.
 *
 * Không có trường cứng cho tiến độ hay chất lượng: chọn trục xong là bộ cột do
 * quản trị cấu hình quyết định, mỗi trục một khác. Giá trị đi theo KHOÁ CỘT.
 */
export type TeamReportClassifyInput = {
  version: number;
  /** Đổi trục là đổi luôn bộ cột - server xoá giá trị cột của trục cũ. */
  axisId?: string | null;
  workContentId?: string | null;
  fieldValues?: Record<string, string>;
  /** Cột danh mục: gửi id, server tra lại tên rồi chép sẵn. */
  catalogValues?: Record<string, string>;
  /** Tài liệu kiểm chứng - thay cả danh sách. */
  evidence?: Array<{ uploadId: string; name: string }>;
};

export function classifyTeamReportTask(
  id: string,
  input: TeamReportClassifyInput,
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportTask>>(
      `/team-report/tasks/${id}/classify`,
      {
        ...input,
        // Chỉ gửi đúng hai trường DTO nhận: server bật forbidNonWhitelisted,
        // còn tệp lấy từ nhiệm vụ mang thêm url/độ mật - độ mật server tự tra.
        evidence: input.evidence?.map(({ uploadId, name }) => ({
          uploadId,
          name,
        })),
      },
    ),
  );
}

/**
 * Gửi cả bảng ngày.
 *
 * Không mang theo danh sách việc cần đóng: đóng là hành động riêng, làm ngay
 * trên từng nhiệm vụ. Một ngày vài chục nhiệm vụ thì không ai dò nổi một danh
 * sách tích ở bước cuối.
 */
export function submitTeamReportDay(input: {
  reportDate: string;
  note?: string;
}) {
  return unwrapData(
    api.post<ApiResponse<{ dayId: string; rowCount: number }>>(
      "/team-report/days/submit",
      input,
    ),
  );
}

// ------------------------------------------------------------ cấp trên duyệt

export type TeamReportInboxQuery = {
  fromDate?: string;
  toDate?: string;
  status?: TeamReportDayStatus | "";
  departmentId?: string;
  page?: number;
  limit?: number;
};

function inboxParams(query: TeamReportInboxQuery) {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    limit: query.limit ?? 20,
  };
  if (query.fromDate) params.fromDate = query.fromDate;
  if (query.toDate) params.toDate = query.toDate;
  if (query.status) params.status = query.status;
  if (query.departmentId) params.departmentId = query.departmentId;
  return params;
}

export function fetchTeamReportInbox(query: TeamReportInboxQuery) {
  return unwrapPaginated(
    api.get<ApiResponse<TeamReportDay[]>>("/team-report/incoming", {
      params: inboxParams(query),
    }),
  );
}

export function fetchTeamReportUnitInbox(query: TeamReportInboxQuery) {
  return unwrapPaginated(
    api.get<ApiResponse<TeamReportUnitDay[]>>("/team-report/incoming/units", {
      params: inboxParams(query),
    }),
  );
}

/**
 * Chi tiết một báo cáo ngày, KÈM bộ cột của các mẫu có mặt trong đó.
 *
 * Danh sách không mang theo bộ cột, mà bảng chấm phải dựng đúng cột do quản trị
 * cấu hình - nên màn chi tiết phải gọi riêng.
 */
export type TeamReportDayDetail = {
  day: TeamReportDay;
  /** Tra bằng "<id mẫu>:<phiên bản>" - mỗi dòng đóng dấu phiên bản riêng. */
  templates: Record<string, TeamReportTemplate>;
  catalogs: TeamReportCatalogs;
  axisScores: TeamReportAxisScore[];
};

export function fetchTeamReportDay(id: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportDayDetail>>(`/team-report/days/${id}`),
  );
}

export type TeamReportReviewRow = {
  taskId: string;
  /** Giá trị chỉnh theo khoá cột của mẫu gắn với nhiệm vụ. */
  fieldValues?: Record<string, string>;
  catalogValues?: Record<string, string>;
  /** Cả danh sách tệp kiểm chứng mới - chỉ đội sửa bản của mình mới gửi. */
  evidence?: Array<{ uploadId: string; name: string }>;
};

/**
 * Cấp trên chỉnh số. Ghi vào cả bản chụp lẫn nhiệm vụ sống, nên hôm sau đội bắt
 * đầu từ con số đã chỉnh chứ không phải số cũ.
 */
export function reviewTeamReportDay(
  id: string,
  input: { reason?: string; rows: TeamReportReviewRow[] },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportDay>>(
      `/team-report/days/${id}/review`,
      input,
    ),
  );
}

export function decideTeamReportDay(
  id: string,
  input: {
    decision: "APPROVE" | "RETURN";
    reason?: string;
    /** Chỉ duyệt cuối: PREVIOUS = trả về người duyệt cấp 1. */
    returnTo?: ReturnTarget;
  },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportDay>>(
      `/team-report/days/${id}/decide`,
      input,
    ),
  );
}

// ------------------------------------------------------- báo cáo tổng hợp

/**
 * Bản này do ĐỘI lập hay do PHÒNG lập.
 *
 * Nghiệp vụ y hệt nhau - cùng luật trạng thái, cùng cách chấm, cùng đường trình
 * lên. Khác duy nhất là ĐƯỜNG GỌI: server gác hai đầu bằng hai quyền khác nhau
 * (đội có ENTRY, phòng có REVIEW) nên phải có hai bộ route, gọi nhầm đường là
 * nhận 403. Phạm vi lấy nhiệm vụ thì server tự suy từ cây đơn vị: đội lấy việc
 * của mình, phòng lấy việc của các đội bên dưới.
 */
export type TeamReportSummaryLevel = "TEAM" | "UNIT";

const summaryBase = (level: TeamReportSummaryLevel = "TEAM") =>
  level === "UNIT" ? "/team-report/unit-summary" : "/team-report/summary";

/** Một kỳ đánh giá tháng (15 tháng trước → 14 tháng này) để lập báo cáo tháng. */
export type TeamReportMonthPeriod = {
  fromDate: string;
  toDate: string;
  label: string;
  /** Kỳ đang chạy - chưa kết thúc. */
  current: boolean;
  ended: boolean;
  /** Số nhiệm vụ còn sống trong kỳ - 0 thì kỳ rỗng, không cần cảnh báo. */
  taskCount: number;
  /** Số báo cáo tháng đơn vị đã lập cho kỳ này (mọi trạng thái). */
  summaryCount: number;
  /** Bản "đứng" cho kỳ: đã duyệt > chờ duyệt > bị trả > nháp. */
  latest: {
    id: string;
    title: string;
    status: "DRAFT" | "PENDING" | "APPROVED" | "RETURNED";
  } | null;
};

/** Kỳ đang chạy + 5 kỳ trước, mới nhất trước - luật kỳ do server giữ. */
export function fetchTeamReportMonthPeriods(level?: TeamReportSummaryLevel) {
  return unwrapData(
    api.get<ApiResponse<TeamReportMonthPeriod[]>>(
      `${summaryBase(level)}/month-periods`,
    ),
  );
}

export function fetchTeamReportSummaryCandidates(params: {
  fromDate: string;
  toDate: string;
  q?: string;
  /** `ALL` = cả kho, mỗi việc kèm cờ `inPeriod`. Mặc định chỉ trong kỳ. */
  scope?: "PERIOD" | "ALL";
  /** Lọc theo đội - chỉ có nghĩa với bản của phòng. */
  departmentIds?: string[];
  level?: TeamReportSummaryLevel;
}) {
  return unwrapData(
    api.get<ApiResponse<TeamReportSummaryCandidates>>(
      `${summaryBase(params.level)}/candidates`,
      {
        params: {
          fromDate: params.fromDate,
          toDate: params.toDate,
          ...(params.q?.trim() ? { q: params.q.trim() } : {}),
          ...(params.scope ? { scope: params.scope } : {}),
          // Gộp thành chuỗi: server tự tách, khỏi phụ thuộc cách nối mảng của axios.
          ...(params.departmentIds?.length
            ? { departmentIds: params.departmentIds.join(",") }
            : {}),
        },
      },
    ),
  );
}

/**
 * Điểm của một tập nhiệm vụ đang tích, CHƯA lập báo cáo.
 *
 * Để cân nhắc trước khi chốt: thêm bớt vài việc rồi nhìn tổng điểm đổi theo.
 * Server tính bằng đúng công thức của bản đã lập, nên con số xem trước chính là
 * con số sẽ ra.
 *
 * `candidateIds` là các dòng đang bày trong kho: server trả kèm điểm ĐÃ CHẤM
 * của riêng từng dòng (`taskScores`) theo công thức trục của nó - `max` là
 * điểm chuẩn với trục tính tỉ lệ, null với trục cộng dồn. Dòng chưa chấm thì
 * vắng mặt.
 */
export function previewTeamReportSummaryScore(
  taskIds: string[],
  candidateIds: string[],
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.post<
      ApiResponse<{
        axisScores: TeamReportAxisScore[];
        taskScores: Record<string, { score: number; max: number | null }>;
      }>
    >(`${summaryBase(level)}/preview`, { taskIds, candidateIds }),
  );
}

export function fetchTeamReportRecipients(
  q?: string,
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.get<ApiResponse<{ people: TeamReportRecipient[] }>>(
      `${summaryBase(level)}/recipients`,
      { params: q?.trim() ? { q: q.trim() } : {} },
    ),
  ).then((data) => data.people);
}

/**
 * Bản trình sẽ đi đâu: luồng có bảng đơn vị cố định thì trả `units` (người
 * trình không chọn gì), còn lại trả `people` để chọn một người như cũ.
 */
export function fetchTeamReportRecipientOptions(
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.get<
      ApiResponse<{
        people: TeamReportRecipient[];
        units?: TeamReportRouteUnitView[] | null;
        finalReviewer?: TeamReportRouteUnitView | null;
      }>
    >(`${summaryBase(level)}/recipients`),
  ).then((data) => ({
    people: data.people,
    units: data.units ?? null,
    finalReviewer: data.finalReviewer ?? null,
  }));
}

/**
 * Danh sách bản tổng hợp của đội / phòng.
 *
 * Kèm `statusCounts` - số bản theo từng trạng thái trên cùng từ khoá, để dải
 * lọc hiện được "Trả lại (2)" mà không phải gọi thêm một lượt cho mỗi nút.
 */
export async function fetchTeamReportSummaries(query: {
  status?: TeamReportDayStatus | "";
  page?: number;
  limit?: number;
  q?: string;
  period?: TeamReportPeriod | "";
  level?: TeamReportSummaryLevel;
}) {
  const response = await api.get<
    ApiResponse<TeamReportSummary[]> & {
      statusCounts?: Partial<Record<TeamReportDayStatus, number>>;
    }
  >(summaryBase(query.level), {
    params: {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      ...(query.status ? { status: query.status } : {}),
      ...(query.q?.trim() ? { q: query.q.trim() } : {}),
      ...(query.period ? { period: query.period } : {}),
    },
  });
  const list = await unwrapPaginated(Promise.resolve(response));
  return { ...list, statusCounts: response.data.statusCounts ?? {} };
}

/**
 * Lập một bản tổng hợp ở dạng nháp.
 *
 * `taskIds` là tập chọn tay - khoảng ngày chỉ dùng để lọc kho cho dễ nhìn, đưa
 * việc nào vào báo cáo vẫn là quyết định của người lập.
 */
export function createTeamReportSummary(input: {
  title: string;
  period: TeamReportPeriod;
  fromDate: string;
  toDate: string;
  taskIds: string[];
  note?: string;
  level?: TeamReportSummaryLevel;
}) {
  const { level, ...body } = input;
  return unwrapData(
    api.post<ApiResponse<TeamReportSummary>>(summaryBase(level), body),
  );
}

export function sendTeamReportSummary(
  id: string,
  input: {
    recipientId?: string;
    note?: string;
    /** Không gửi tổng điểm - server tự cộng bảng B. */
    conclusion: Omit<TeamReportConclusion, "totalScore" | "maxScore">;
  },
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportSummary>>(
      `${summaryBase(level)}/${id}/send`,
      input,
    ),
  );
}

/** Rút bản đã trình về nháp - chỉ được khi cấp trên chưa chấm / duyệt gì. */
export function recallTeamReportSummary(
  id: string,
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportSummary>>(
      `${summaryBase(level)}/${id}/recall`,
    ),
  );
}

export type TeamReportSummaryDetail = {
  summary: TeamReportSummary;
  /**
   * Đơn vị lập bản - server trả riêng vì `summary.departmentId` không populate.
   * `levelCode`: cấp ("PHONG", "XA"...) - bản in gọi đơn vị con "Đội" hay "Tổ".
   */
  department?: { id: string; name: string; levelCode?: string };
  templates: Record<string, TeamReportTemplate>;
  catalogs: TeamReportCatalogs;
  /** Điểm từng trục, do server tính theo công thức khai trong mẫu. */
  axisScores: TeamReportAxisScore[];
  /**
   * Bảng A cộng vào tổng điểm. null = bản trình trước khi bảng A vào tổng
   * điểm - tổng đã chốt chỉ gồm bảng B.
   */
  criteria?: TeamReportSummaryCriteria | null;
  /** Vai của người xem - đồng nhận thì chỉ xem và nhận xét. */
  viewerRole?: TeamReportSummaryViewerRole | null;
  /** Đúng người đang cầm bản (duyệt 2 cấp) - mới được duyệt / trả / sửa. */
  canDecide?: boolean;
  /** Người đã chốt bản - trả lại được cả khi bản đã duyệt. */
  canReturnApproved?: boolean;
  /** Duyệt cuối được chọn trả về người duyệt cấp 1 thay vì đơn vị lập. */
  canReturnToPrevious?: boolean;
  /** Duyệt cuối vừa trả bản về cấp 1 - lý do để cấp 1 đọc. */
  returnedToFirst?: StageReturn | null;
  /** Đơn vị lập rút về được - bản chờ duyệt mà cấp trên chưa đụng gì. */
  canRecall?: boolean;
};

export function fetchTeamReportSummary(
  id: string,
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.get<ApiResponse<TeamReportSummaryDetail>>(
      `${summaryBase(level)}/${id}`,
    ),
  );
}

/**
 * Hộp đến bản tổng hợp của cấp trên.
 *
 * Đường riêng chứ không dùng chung với danh sách của đội: server gác hai đầu
 * bằng hai quyền khác nhau (đội có ENTRY, cấp trên có REVIEW), gọi nhầm đường
 * là nhận 403 chứ không phải danh sách rỗng.
 */
export type TeamReportSummaryInboxQuery = {
  status?: TeamReportDayStatus | "";
  q?: string;
  departmentId?: string;
  period?: TeamReportPeriod | "";
  fromDate?: string;
  toDate?: string;
  page?: number;
  limit?: number;
};

export function fetchTeamReportSummaryInbox(
  query: TeamReportSummaryInboxQuery,
) {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    limit: query.limit ?? 20,
  };
  if (query.status) params.status = query.status;
  if (query.q?.trim()) params.q = query.q.trim();
  if (query.departmentId) params.departmentId = query.departmentId;
  if (query.period) params.period = query.period;
  if (query.fromDate) params.fromDate = query.fromDate;
  if (query.toDate) params.toDate = query.toDate;
  return withInboxCounts(
    api.get<SummaryInboxResponse>("/team-report/summary/incoming", { params }),
  );
}

/** Số đếm cho huy hiệu đỏ trên các tab hộp đến bản tổng hợp. */
export type TeamReportSummaryInboxCounts = {
  /** Việc đang chờ tôi ở mỗi hộp (không theo bộ lọc). */
  boxes: Record<"LEAD" | "COORDINATE" | "INFORM", number>;
  /** Số bản theo trạng thái trong hộp đang xem, theo bộ lọc đang chọn. */
  statuses: Record<"PENDING" | "APPROVED" | "RETURNED" | "ALL", number>;
};

type SummaryInboxResponse = ApiResponse<TeamReportSummary[]> & {
  counts?: TeamReportSummaryInboxCounts;
};

/** Như `unwrapPaginated` nhưng giữ lại `counts` server trả kèm. */
async function withInboxCounts(
  request: Promise<{ data: SummaryInboxResponse }>,
) {
  const response = await request;
  const list = await unwrapPaginated(Promise.resolve(response));
  return { ...list, counts: response.data.counts ?? null };
}

/** Hộp đến "Phối hợp" / "Nhận để biết" - bản có đơn vị tôi ở đúng vai đó. */
export function fetchTeamReportSummaryParticipantInbox(
  role: "COORDINATE" | "INFORM",
  query: TeamReportSummaryInboxQuery,
) {
  const params: Record<string, string | number> = {
    page: query.page ?? 1,
    limit: query.limit ?? 20,
  };
  if (query.status) params.status = query.status;
  if (query.q?.trim()) params.q = query.q.trim();
  if (query.departmentId) params.departmentId = query.departmentId;
  if (query.period) params.period = query.period;
  if (query.fromDate) params.fromDate = query.fromDate;
  if (query.toDate) params.toDate = query.toDate;
  return withInboxCounts(
    api.get<SummaryInboxResponse>(
      role === "COORDINATE"
        ? "/team-report/summary/coordinating"
        : "/team-report/summary/informed",
      { params },
    ),
  );
}

/** Đơn vị phối hợp gửi / sửa ý kiến cho chủ trì; chuỗi rỗng = xoá. */
export function commentTeamReportSummary(id: string, comment: string) {
  return unwrapData(
    api.post<ApiResponse<TeamReportSummary>>(
      `/team-report/summary/${id}/opinion`,
      { comment },
    ),
  );
}

/** Các đơn vị từng trình tới tôi - cho ô lọc hộp đến. */
export function fetchTeamReportSummaryInboxSenders() {
  return unwrapData(
    api.get<ApiResponse<Array<{ id: string; code: string; name: string }>>>(
      "/team-report/summary/incoming/senders",
    ),
  );
}

export function fetchIncomingTeamReportSummary(id: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportSummaryDetail>>(
      `/team-report/summary/incoming/${id}`,
    ),
  );
}

export function decideTeamReportSummary(
  id: string,
  input: {
    decision: "APPROVE" | "RETURN";
    reason?: string;
    /** Chỉ duyệt cuối: PREVIOUS = trả về người duyệt cấp 1. */
    returnTo?: ReturnTarget;
  },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportSummary>>(
      `/team-report/summary/${id}/decide`,
      input,
    ),
  );
}

/**
 * Đội chấm lại một dòng ngay trên bản tổng hợp CÒN NHÁP.
 *
 * Ghi thẳng vào nhiệm vụ sống rồi chụp lại dòng, nên số ở đây và số ở bảng ngày
 * luôn là một. Bản đã trình thì server chặn - lúc đó chỉ cấp trên chỉnh được.
 */
export function editTeamReportSummaryRows(
  id: string,
  rows: TeamReportReviewRow[],
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportSummary>>(
      `${summaryBase(level)}/${id}/rows`,
      { rows },
    ),
  );
}

/**
 * Thêm / bớt nhiệm vụ của một bản đã lập.
 *
 * Gộp hai danh sách vào một lượt gọi: đổi tập nhiệm vụ xong server phải chụp
 * lại toàn bộ dòng, gọi hai lượt là chụp hai lần và giữa hai lượt bản đang dở.
 */
export function changeTeamReportSummaryTasks(
  id: string,
  input: { add?: string[]; remove?: string[] },
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportSummary>>(
      `${summaryBase(level)}/${id}/tasks`,
      input,
    ),
  );
}

/**
 * Cấp trên chỉnh số trên bản đã nhận. Không cần lý do: ai sửa, sửa gì, lúc nào
 * đã nằm trong nhật ký của bản lẫn của nhiệm vụ.
 */
export function reviewTeamReportSummary(
  id: string,
  input: { reason?: string; rows: TeamReportReviewRow[] },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportSummary>>(
      `/team-report/summary/${id}/review`,
      input,
    ),
  );
}

export function deleteTeamReportSummary(
  id: string,
  level?: TeamReportSummaryLevel,
) {
  return unwrapData(
    api.delete<ApiResponse<{ id: string }>>(`${summaryBase(level)}/${id}`),
  );
}

export function promoteTeamReport(input: {
  reportDate: string;
  dayIds: string[];
  note?: string;
}) {
  return unwrapData(
    api.post<ApiResponse<{ unitDayId: string; rowCount: number }>>(
      "/team-report/promote",
      input,
    ),
  );
}

// ------------------------------------------------- bảng A: tiêu chí chung

export function fetchTeamReportCriteria(periodMonth?: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportCriteriaData>>("/team-report/criteria", {
      params: periodMonth ? { periodMonth } : {},
    }),
  );
}

/**
 * Chấm các ô của bảng A. Gửi từng ô như tab Phân loại - cả đội chấm chung qua
 * một tài khoản, gửi cả bảng là đè mất phần người khác vừa gõ. Lần lưu đầu
 * tiên của tháng tạo ra bản thật; `version` lệch thì server trả 409.
 */
export function saveTeamReportCriteria(
  periodMonth: string,
  input: {
    version: number;
    rows: Array<{
      criterionId: string;
      fieldValues: Record<string, string | number>;
    }>;
  },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportCriteriaData>>(
      `/team-report/criteria/${periodMonth}`,
      input,
    ),
  );
}

/** Bảng A một đơn vị trực thuộc đã gửi lên - bản chụp trong báo cáo tổng hợp. */
export type TeamReportCriteriaReference = {
  departmentId: string;
  departmentName: string;
  summaryId: string;
  summaryTitle: string;
  status: "PENDING" | "APPROVED";
  sentAt: string | null;
  criteria: TeamReportSummaryCriteria;
};

/**
 * Bảng A các đơn vị trực thuộc đã trình lên đơn vị mình trong tháng - phòng /
 * xã tham khảo khi tự chấm. Đội không có ai trình lên nên nhận mảng rỗng.
 */
export function fetchTeamReportCriteriaReferences(periodMonth: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportCriteriaReference[]>>(
      "/team-report/criteria/references",
      { params: { periodMonth } },
    ),
  );
}

// ------------------------- phụ lục điểm cộng / điểm trừ / điều chỉnh xếp loại

export function fetchTeamReportAdjustments(periodMonth?: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportAdjustmentData>>("/team-report/adjustments", {
      params: periodMonth ? { periodMonth } : {},
    }),
  );
}

export type TeamReportAdjustmentEntryInput = {
  /** Ô đổi theo khoá cột của mẫu; chuỗi rỗng = xoá ô. */
  fieldValues?: Record<string, string | number>;
};

export function addTeamReportAdjustmentEntry(
  periodMonth: string,
  input: TeamReportAdjustmentEntryInput & { version: number; itemId: string },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/${periodMonth}/entries`,
      input,
    ),
  );
}

export function updateTeamReportAdjustmentEntry(
  periodMonth: string,
  entryId: string,
  input: TeamReportAdjustmentEntryInput & { version: number },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/${periodMonth}/entries/${entryId}`,
      input,
    ),
  );
}

export function removeTeamReportAdjustmentEntry(
  periodMonth: string,
  entryId: string,
  version: number,
) {
  return unwrapData(
    api.delete<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/${periodMonth}/entries/${entryId}`,
      { params: { version } },
    ),
  );
}

// ------------------------------------------- quyền nhập bảng điểm cộng / trừ

export type TeamReportAdjustmentAccess = {
  allowed: boolean;
  /** Đã có luật riêng chưa; chưa thì đang chạy luật mặc định. */
  configured: boolean;
  reason: string;
  /** Được mở hộp đến (nằm trong luồng trình, hoặc có quyền duyệt khi chưa đặt luồng). */
  canReceive: boolean;
  /** Được mở hộp đến báo cáo tổng hợp (quyền duyệt, hoặc trong luồng tổng hợp). */
  canReceiveSummary: boolean;
};

/** Tôi có được nhập bảng điểm cộng / trừ / xếp loại không - để ẩn/hiện menu. */
export function fetchTeamReportAdjustmentAccess() {
  return unwrapData(
    api.get<ApiResponse<TeamReportAdjustmentAccess>>(
      "/team-report/adjustments/access",
    ),
  );
}

/* Luồng trình - nhiều luồng "ai gửi → gửi cho ai". */
export type TeamReportAdjustmentScope = {
  roleCodes: string[];
  /** Cấp đơn vị (Phòng, Đội, Xã…). */
  levelIds: string[];
  departmentIds: string[];
  includeDescendants: boolean;
  userIds: string[];
  /** Chỉ vế người nhận: thu về cấp trên trực thuộc của người gửi. */
  senderSuperiorOnly?: boolean;
  /** Chỉ vế người nhận: thu về các đơn vị cấp dưới của người gửi. */
  senderSubordinatesOnly?: boolean;
};

export type TeamReportRouteKind =
  "ADJUSTMENT" | "SUMMARY" | "APPRAISAL" | "COMMENDATION";

export type TeamReportAdjustmentRoute = {
  _id?: string;
  kind?: TeamReportRouteKind;
  name: string;
  isActive: boolean;
  /**
   * Chỉ luồng SUMMARY: bảng tài khoản nhận cố định kèm vai (chủ trì / phối
   * hợp / nhận để biết). Rỗng = người trình tự chọn một người như cũ.
   */
  units?: Array<{ userId: string; role: TeamReportUnitRole }>;
  /** Duyệt cuối (duyệt 2 cấp) - tài khoản duyệt sau chủ trì; null = một cấp. */
  finalUserId?: string | null;
  /**
   * CHỈ ở client: luồng đang soạn theo bảng đơn vị hay theo người tự chọn.
   * Không suy được từ `units` - bật chế độ bảng mà chưa thêm dòng nào thì
   * `units` vẫn rỗng. Không gửi lên server.
   */
  unitMode?: boolean;
  sender: TeamReportAdjustmentScope;
  recipients: TeamReportAdjustmentScope;
  updatedByName?: string;
  updatedAt?: string | null;
};

export function fetchTeamReportRoutes(kind: TeamReportRouteKind) {
  return unwrapData(
    api.get<ApiResponse<TeamReportAdjustmentRoute[]>>(
      `/team-report/routing/${kind.toLowerCase()}/routes`,
    ),
  );
}

/** Thay toàn bộ luồng của một loại - thứ tự mảng là thứ tự xét. */
export function saveTeamReportRoutes(
  kind: TeamReportRouteKind,
  routes: TeamReportAdjustmentRoute[],
) {
  return unwrapData(
    api.put<ApiResponse<TeamReportAdjustmentRoute[]>>(
      `/team-report/routing/${kind.toLowerCase()}/routes`,
      {
        // Server chỉ nhận đúng trường cấu hình - bỏ _id / dấu vết cập nhật.
        routes: routes.map((route) => ({
          name: route.name,
          isActive: route.isActive,
          units: route.unitMode ? (route.units ?? []) : [],
          finalUserId: route.unitMode ? (route.finalUserId ?? null) : null,
          sender: route.sender,
          recipients: route.recipients,
        })),
      },
    ),
  );
}

/** Người mà tôi được trình bảng tới - theo luồng đã đặt, chưa đặt thì cấp trên trực tiếp. */
export function fetchTeamReportAdjustmentRecipients(q?: string) {
  return unwrapData(
    api.get<
      ApiResponse<{
        people: TeamReportRecipient[];
        configured: boolean;
        /** Luồng có nơi nhận cố định - người trình không chọn gì. */
        units?: TeamReportRouteUnitView[] | null;
        finalReviewer?: TeamReportRouteUnitView | null;
      }>
    >("/team-report/adjustments/recipients", { params: q ? { q } : {} }),
  );
}

// ------------------------------------------- gửi / duyệt bảng điểm cộng, trừ

export function sendTeamReportAdjustment(
  periodMonth: string,
  input: { version: number; recipientId?: string; note?: string },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/${periodMonth}/send`,
      input,
    ),
  );
}

export function fetchTeamReportAdjustmentInbox(query: {
  status?: TeamReportDayStatus | "";
  /** Hộp nào: chủ trì (mặc định), phối hợp, nhận để biết. */
  box?: "LEAD" | "COORDINATE" | "INFORM";
  page?: number;
  limit?: number;
}) {
  return unwrapPaginated(
    api.get<ApiResponse<TeamReportAdjustmentInboxRow[]>>(
      "/team-report/adjustments/incoming",
      {
        params: {
          page: query.page ?? 1,
          limit: query.limit ?? 20,
          ...(query.status ? { status: query.status } : {}),
          ...(query.box && query.box !== "LEAD" ? { box: query.box } : {}),
        },
      },
    ),
  );
}

/** Đơn vị phối hợp gửi / sửa ý kiến cho chủ trì; chuỗi rỗng = xoá. */
export function opinionTeamReportAdjustment(id: string, comment: string) {
  return unwrapData(
    api.post<ApiResponse<unknown>>(
      `/team-report/adjustments/incoming/${id}/opinion`,
      { comment },
    ),
  );
}

export function fetchIncomingTeamReportAdjustment(id: string) {
  return unwrapData(
    api.get<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/incoming/${id}`,
    ),
  );
}

export function decideTeamReportAdjustment(
  id: string,
  input: {
    decision: "APPROVE" | "RETURN";
    reason?: string;
    /** Chỉ duyệt cuối: PREVIOUS = trả về người duyệt cấp 1. */
    returnTo?: ReturnTarget;
  },
) {
  return unwrapData(
    api.post<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/incoming/${id}/decide`,
      input,
    ),
  );
}

/** Cấp trên chỉnh một ô của bản đang chờ duyệt - ghi thẳng vào bản, có nhật ký. */
export function reviewTeamReportAdjustmentEntry(
  id: string,
  entryId: string,
  input: { version: number; fieldValues: Record<string, string | number> },
) {
  return unwrapData(
    api.patch<ApiResponse<TeamReportAdjustmentData>>(
      `/team-report/adjustments/incoming/${id}/entries/${entryId}`,
      input,
    ),
  );
}

// ------------------------------------------------------------------ thống kê

export type TeamReportDashboardData = {
  level: "TEAM" | "UNIT";
  departmentName: string;
  fromDate: string;
  toDate: string;
  tiles: {
    openTasks: number;
    unclassified: number;
    createdInPeriod: number;
    closedInPeriod: number;
    summaries: Record<TeamReportDayStatus, number>;
  };
  daily: Array<{ date: string; created: number; closed: number }>;
  axisScores: TeamReportAxisScore[];
  units: Array<{
    departmentId: string;
    name: string;
    openTasks: number;
    unclassified: number;
    closedInPeriod: number;
    summaries: { PENDING: number; APPROVED: number; RETURNED: number };
  }>;
  recentSummaries: Array<{
    id: string;
    title: string;
    status: TeamReportDayStatus;
    period: TeamReportPeriod;
    fromDate: string;
    toDate: string;
    departmentName: string;
    rowCount: number;
    sentAt: string | null;
    decidedAt: string | null;
  }>;
};

export function fetchTeamReportDashboard(params: {
  fromDate?: string;
  toDate?: string;
}) {
  return unwrapData(
    api.get<ApiResponse<TeamReportDashboardData>>("/team-report/dashboard", {
      params,
    }),
  );
}
