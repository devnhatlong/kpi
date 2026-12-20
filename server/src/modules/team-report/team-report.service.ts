import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { buildPaginatedResponse } from '@/common/utils/pagination.util';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { MAX_EVIDENCE_FILES } from '@/modules/uploads/upload-file.utils';
import {
  Department,
  DepartmentDocument,
} from '@/modules/departments/schemas/department.schema';
import { User, UserDocument } from '@/modules/users/schemas/user.schema';
import { Role, RoleDocument } from '@/modules/roles/schemas/role.schema';
import { Permission } from '@/common/enums/permission.enum';
import {
  WorkContent,
  WorkContentDocument,
} from '@/modules/mission-form-config/schemas/work-content.schema';
import {
  WorkContentSet,
  WorkContentSetDocument,
} from '@/modules/mission-form-config/schemas/work-content-set.schema';
import {
  ScoreGroup,
  ScoreGroupDocument,
} from '@/modules/mission-form-config/schemas/score-group.schema';
import {
  Axis,
  AxisDocument,
} from '@/modules/mission-form-config/schemas/axis.schema';
import {
  WorkTask,
  WorkTaskDocument,
} from '@/modules/mission-form-config/schemas/work-task.schema';
import {
  QualityLevel,
  QualityLevelDocument,
} from '@/modules/mission-form-config/schemas/quality-level.schema';
import {
  Criterion,
  CriterionDocument,
} from '@/modules/mission-form-config/schemas/criterion.schema';
import {
  catalogOfSemantic,
  computeAutoValue,
  FormTemplate,
  FormTemplateColumn,
  FormTemplateDocument,
} from '@/modules/mission-form-config/schemas/form-template.schema';
import { FormTemplatesService } from '@/modules/mission-form-config/form-templates.service';
import { ReportTemplatesService } from '@/modules/mission-form-config/report-templates.service';
import {
  TeamReportAdjustmentRoutingService,
  isReviewOnlyUser,
  type AdjustmentRecipient,
} from './team-report-adjustment-routing.service';
import {
  departmentLabels,
  departmentLevelCode,
  relabelPopulated,
} from './team-report.department-label';
import {
  TeamReportTask,
  TeamReportTaskDocument,
} from './schemas/team-report-task.schema';
import {
  TeamReportDay,
  TeamReportDayDocument,
  TeamReportDayRow,
} from './schemas/team-report-day.schema';
import {
  TeamReportUnitDay,
  TeamReportUnitDayDocument,
} from './schemas/team-report-unit-day.schema';
import {
  TeamReportParticipant,
  TeamReportSummary,
  TeamReportSummaryDocument,
  type TeamReportPeriod,
  type TeamReportSummaryCriteria,
} from './schemas/team-report-summary.schema';
import { TeamReportCriteriaService } from './team-report-criteria.service';
import {
  ChangeTeamReportSummaryTasksDto,
  ClassifyTeamReportTaskDto,
  CloseTeamReportTaskDto,
  CreateTeamReportSummaryDto,
  CreateTeamReportTaskDto,
  EditTeamReportSummaryDto,
  PreviewTeamReportSummaryDto,
  ReopenTeamReportTaskDto,
  MoveTeamReportTaskDateDto,
  DecideTeamReportDayDto,
  PromoteTeamReportDto,
  ReviewTeamReportDayDto,
  SendTeamReportSummaryDto,
  CommentTeamReportSummaryDto,
  SubmitTeamReportDayDto,
  TeamReportClassifyQueryDto,
  TeamReportInboxQueryDto,
  TeamReportSheetQueryDto,
  TeamReportSummaryCandidatesQueryDto,
  TeamReportDashboardQueryDto,
  TeamReportSummaryListQueryDto,
  UpdateTeamReportTaskDto,
} from './dto/team-report.dto';
import { canEnterUnitTasks } from './team-report.entry-access';
import { isYmd, serverDateYmd } from './team-report.time';
import {
  applyApprove,
  applyReturnToPrevious,
  canReturnToPrevious,
  handlerIdOf,
  resolveReturnTarget,
  isApprover,
  isClosingApprover,
  isHandler,
  leadInboxFilter,
  resetStages,
} from './team-report.stages';
import {
  computeAxisFooter,
  describeFooter,
  type ScoreCatalogs,
} from './team-report.score';
import { TeamReportNotifier } from './team-report.notifier';

/**
 * Bộ cột của một mẫu, đã rút gọn còn đúng thứ bảng cần để dựng.
 *
 * Mang theo cả `_id` và `version` vì nhiệm vụ phải đóng dấu lại được: quản trị
 * sửa mẫu về sau thì bản đã gửi vẫn bày đúng bộ cột lúc gửi.
 */
type ResolvedTemplate = {
  _id: string;
  code: string;
  name: string;
  version: number;
  columns: FormTemplateColumn[];
  headerGroups: unknown[];
  footer?: unknown;
};

/** Một dòng đủ để tính điểm theo trục - nhiệm vụ sống hay dòng bản chụp đều được. */
type ScoreRow = {
  axisId: Types.ObjectId | string | null;
  formTemplateId: Types.ObjectId | string | null;
  formTemplateVersion: number | null;
  fieldValues?: Record<string, string | number> | null;
  catalogValues?: Record<string, { id: string; name: string }> | null;
  reviewValues?: Record<string, string | number> | null;
  reviewCatalogValues?: Record<string, { id: string; name: string }> | null;
};

/**
 * Trần dòng cho kho nhiệm vụ của báo cáo tổng hợp.
 *
 * Không phân trang vì tích chọn chỉ có nghĩa khi nhìn được cả kỳ một lượt; trần
 * này chỉ để một kỳ bất thường không kéo về vài nghìn dòng. Chạm trần thì báo
 * `truncated` để người dùng thu hẹp kỳ lại, chứ không cắt im lặng.
 */
const SUMMARY_CANDIDATES_MAX = 500;

/** Cộng / trừ ngày trên chuỗi YYYY-MM-DD, không đụng múi giờ máy. */
function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/**
 * Ngày bắt đầu KỲ ĐÁNH GIÁ THÁNG chứa một ngày: kỳ chạy từ 15 tháng trước tới
 * 14 tháng này (khớp `currentMonthRange` bên client). Ngày 15 trở đi thuộc kỳ
 * bắt đầu ngày 15 của chính tháng đó.
 */
function periodStartOf(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const start = d >= 15 ? `${y}-${String(m).padStart(2, '0')}-15` : null;
  return start ?? shiftMonthYmd(`${y}-${String(m).padStart(2, '0')}-15`, -1);
}

/** Dịch một ngày YYYY-MM-DD đi N tháng, giữ nguyên ngày (chỉ dùng cho ngày 15). */
function shiftMonthYmd(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Việc đã xong TÍNH TỚI NGÀY CUỐI KỲ hay chưa - dùng cho cờ `closed` của bản
 * chụp. Mỗi kỳ chấm đúng tình trạng tại kỳ đó: xong ngày 16/10 mà đưa vào báo
 * cáo kỳ 15/09 - 14/10 (trình muộn) thì trong kỳ đó nó vẫn là "đang làm".
 *
 * Việc khai SAU cuối kỳ (người lập tự tích ở tab "Tất cả nhiệm vụ") thì không
 * có "tình trạng tại cuối kỳ" nào - lấy đúng tình trạng hiện tại.
 */
function closedBy(
  task: { isOpen: boolean; closedDate?: string | null; createdDate: string },
  toDate: string,
): boolean {
  if (task.isOpen) return false;
  return task.createdDate > toDate || (task.closedDate ?? '') <= toDate;
}

/**
 * Mã khối (đơn vị ngay dưới tỉnh) → mã bộ nội dung (phụ lục) của khối đó. Xem
 * `blockSetIdOf`.
 */
const BLOCK_CONTENT_SET: Record<string, string> = {
  AN: 'BND-PL2',
  CS: 'BND-PL3',
  XDLL: 'BND-PL4',
  DP: 'BND-PL5',
};

/** Người đang thao tác - luôn là tài khoản dùng chung của một đơn vị. */
type Actor = {
  id: Types.ObjectId;
  name: string;
  departmentId: Types.ObjectId;
  /** Tài khoản CHỈ DUYỆT (vai "Cán bộ duyệt báo cáo") - không lập / trình gì. */
  reviewOnly?: boolean;
};

/** Nhiệm vụ bị khoá vì nằm trong một báo cáo tổng hợp đã trình. */
type TeamReportTaskLock = {
  summaryId: string;
  title: string;
  /** PENDING = khoá cả nhiệm vụ; APPROVED = chỉ khoá trục + nội dung công việc. */
  status: 'PENDING' | 'APPROVED';
  /** Chờ duyệt: người / đơn vị đang cầm bản. Đã duyệt: người đã duyệt. */
  holder: string;
  /** Lúc trình (ISO) - để đội biết bản đã nằm chờ bao lâu. */
  sentAt: string | null;
  /** Bản do chính đơn vị người xem lập - mở được; bản của phòng thì không. */
  own: boolean;
  /**
   * Việc đã HOÀN THÀNH lúc trình (bản chụp ghi `closed`) ở ít nhất một bản đã
   * trình. Khi đó khoá hẳn - không mở lại được; việc còn dở thì vẫn làm tiếp.
   */
  closedInReport: boolean;
};

/** Tên trường nhật ký khi đơn vị phối hợp gửi ý kiến - để lọc khỏi bản nhận để biết. */
const OPINION_FIELD = 'Ý kiến phối hợp';

@Injectable()
export class TeamReportService {
  constructor(
    @InjectModel(TeamReportTask.name)
    private readonly taskModel: Model<TeamReportTaskDocument>,
    @InjectModel(TeamReportDay.name)
    private readonly dayModel: Model<TeamReportDayDocument>,
    @InjectModel(TeamReportUnitDay.name)
    private readonly unitDayModel: Model<TeamReportUnitDayDocument>,
    @InjectModel(TeamReportSummary.name)
    private readonly summaryModel: Model<TeamReportSummaryDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Department.name)
    private readonly departmentModel: Model<DepartmentDocument>,
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
    @InjectModel(WorkContent.name)
    private readonly workContentModel: Model<WorkContentDocument>,
    @InjectModel(WorkContentSet.name)
    private readonly workContentSetModel: Model<WorkContentSetDocument>,
    @InjectModel(ScoreGroup.name)
    private readonly scoreGroupModel: Model<ScoreGroupDocument>,
    @InjectModel(Axis.name)
    private readonly axisModel: Model<AxisDocument>,
    @InjectModel(WorkTask.name)
    private readonly workTaskModel: Model<WorkTaskDocument>,
    @InjectModel(QualityLevel.name)
    private readonly qualityLevelModel: Model<QualityLevelDocument>,
    @InjectModel(Criterion.name)
    private readonly criterionModel: Model<CriterionDocument>,
    @InjectModel(FormTemplate.name)
    private readonly formTemplateModel: Model<FormTemplateDocument>,
    private readonly formTemplatesService: FormTemplatesService,
    private readonly reportTemplatesService: ReportTemplatesService,
    private readonly routing: TeamReportAdjustmentRoutingService,
    private readonly criteriaService: TeamReportCriteriaService,
    private readonly notifier: TeamReportNotifier,
    private readonly uploadsService: UploadsService,
  ) {}

  // ==================================================== giai đoạn 1: nhập thô

  /**
   * Bảng nhập của đội cho một ngày.
   *
   * Gồm mọi việc CÒN MỞ, không riêng việc khai hôm nay: việc chưa xong phải tự
   * hiện lại để đội cập nhật tiến độ, không bắt khai lại một dòng mới mỗi ngày.
   *
   * Đánh dấu xong là RỜI BẢNG NGAY, không chờ sang ngày mai. Bảng này là danh
   * sách việc đang phải làm; để việc đã xong nằm lại đó thì mỗi ngày một dài
   * thêm, mà đội chỉ cần nhìn phần còn phải làm. Muốn nó hiện lại thì vào tab
   * Phân loại bỏ đánh dấu xong - ở đó việc đã đóng vẫn còn (tab "Đã đóng").
   *
   * Riêng NGÀY CŨ thì vẫn thấy việc đóng đúng hôm đó: bảng hôm qua là bản đã
   * chốt, mất những việc chốt hôm qua thì nó không còn khớp báo cáo đã gửi.
   */
  async sheet(userId: string, query: TeamReportSheetQueryDto) {
    const actor = await this.requireEntryActor(userId);
    const reportDate = this.requireDate(query.reportDate);
    const today = serverDateYmd();

    const filter: Record<string, unknown> = {
      departmentId: actor.departmentId,
      // Việc khai sau ngày đang xem thì chưa tồn tại vào hôm đó.
      createdDate: { $lte: reportDate },
      ...(reportDate === today
        ? { isOpen: true }
        : { $or: [{ isOpen: true }, { closedDate: reportDate }] }),
    };
    if (query.q?.trim()) {
      const like = { $regex: this.likeRegex(query.q) };
      /* Đi vào `$and` chứ không đặt thẳng: `$or` ở trên đang giữ điều kiện
         còn-mở/đóng-đúng-ngày, thêm một `$or` nữa ở cùng tầng là đè mất nó. */
      filter.$and = [{ $or: [{ name: like }, { product: like }] }];
    }

    const [tasks, day] = await Promise.all([
      this.taskModel
        .find(filter)
        /* Mới nhất lên đầu, sát ngay dưới ô nhập nhanh: cả đội thêm việc liên
           tục, dòng vừa thêm mà rơi xuống giữa bảng thì không ai thấy. */
        .sort({ createdDate: -1, createdAt: -1 })
        .populate('workContentId', 'code name'),
      this.dayModel.findOne({
        departmentId: actor.departmentId,
        reportDate,
      }),
    ]);

    return {
      message: 'OK',
      data: {
        reportDate,
        /** Đã gửi thì bảng của ngày đó khoá lại, không sửa được nữa. */
        locked: !!day && day.status !== 'RETURNED',
        /** Vì sao không thêm việc vào ngày này được - null là thêm được. */
        addBlockedReason: await this.addBlockedReason(
          actor.departmentId,
          reportDate,
          today,
        ),
        day,
        tasks,
        /** Nhiệm vụ nằm trong báo cáo đã trình (chờ / đã duyệt) - khoá, tra theo id. */
        pendingLocks: Object.fromEntries(
          await this.sentSummaryLocks(
            tasks.map((task) => task._id),
            actor.departmentId,
          ),
        ),
        unclassified: tasks.filter((task) => !task.workContentId).length,
      },
    };
  }

  async createTask(userId: string, dto: CreateTeamReportTaskDto) {
    const actor = await this.requireEntryActor(userId);
    const today = serverDateYmd();
    const reportDate = dto.reportDate?.trim()
      ? this.requireDate(dto.reportDate)
      : today;
    const blocked = await this.addBlockedReason(
      actor.departmentId,
      reportDate,
      today,
    );
    if (blocked) throw new BadRequestException(blocked);

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Tên nhiệm vụ là bắt buộc.');

    const task = await this.taskModel.create({
      departmentId: actor.departmentId,
      name,
      deadline: this.optionalDate(dto.deadline),
      product: dto.product?.trim() ?? '',
      evidence: await this.mapEvidence(dto.evidence),
      createdDate: reportDate,
      isOpen: true,
      version: 1,
    });

    return {
      message:
        reportDate === today
          ? 'Đã thêm nhiệm vụ.'
          : `Đã thêm nhiệm vụ cho ngày ${reportDate.split('-').reverse().join('/')}.`,
      data: task,
    };
  }

  /**
   * Vì sao KHÔNG thêm được việc cho một ngày - null là thêm được.
   *
   * Nhập bù theo KỲ ĐÁNH GIÁ THÁNG (15 tháng trước - 14 tháng này), không theo
   * tháng dương lịch: được lùi về kỳ đang chạy VÀ kỳ ngay trước nó. Sáng 15/10
   * là đã sang kỳ mới, mà báo cáo của kỳ 15/09 - 14/10 thường lập sau ngày 14 -
   * chặn kỳ trước là đội không bổ sung kịp những việc quên khai.
   *
   * Kỳ nào đã có báo cáo trình (chờ / đã duyệt) phủ ngày đó thì khép: cấp trên
   * đang cầm, muốn bổ sung phải được trả lại hoặc rút về.
   */
  private async addBlockedReason(
    departmentId: Types.ObjectId,
    reportDate: string,
    today: string,
  ): Promise<string | null> {
    if (reportDate > today) {
      return 'Không thêm được nhiệm vụ cho ngày chưa tới.';
    }
    const floor = shiftMonthYmd(periodStartOf(today), -1);
    if (reportDate < floor) {
      return (
        `Chỉ nhập bù được từ ${floor.split('-').reverse().join('/')} ` +
        '(kỳ đánh giá đang chạy và kỳ ngay trước).'
      );
    }
    const day = await this.dayModel
      .findOne({ departmentId, reportDate })
      .select('status');
    if (day && day.status !== 'RETURNED') {
      return 'Báo cáo ngày này đã gửi lên trên, không thêm được nữa.';
    }
    // Chỉ báo cáo THÁNG khép kỳ - bản tuần / quý / tự chọn chỉ để tham khảo,
    // khoá theo chúng là đội không bổ sung kịp cho báo cáo tháng.
    const sent = await this.summaryModel
      .findOne({
        departmentId,
        period: 'MONTH',
        status: { $in: ['PENDING', 'APPROVED'] },
        fromDate: { $lte: reportDate },
        toDate: { $gte: reportDate },
      })
      .select('title status');
    if (sent) {
      return (
        `Ngày này đã nằm trong "${sent.title}" ` +
        (sent.status === 'APPROVED'
          ? 'đã được duyệt - không bổ sung được.'
          : 'đang chờ duyệt - bổ sung khi được trả lại hoặc rút báo cáo về.')
      );
    }
    return null;
  }

  async updateTask(userId: string, id: string, dto: UpdateTeamReportTaskDto) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    await this.assertDayEditable(actor.departmentId, serverDateYmd());
    this.assertClosedNotEdited(task);
    /* Đã trình (chờ hay đã duyệt) vẫn sửa được tên / hạn / sản phẩm: báo cáo
       giữ bản chụp, đổi ở đây chỉ đi vào kỳ sau. */
    this.assertVersion(task, dto.version);

    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Tên nhiệm vụ là bắt buộc.');

    task.name = name;
    task.deadline = this.optionalDate(dto.deadline);
    task.product = dto.product?.trim() ?? '';
    if (dto.evidence) task.evidence = await this.mapEvidence(dto.evidence);

    /* Đẩy luôn sang bộ cột của mẫu nếu nhiệm vụ đã chọn trục. Bảng nhập là nguồn
       của tên / hạn / sản phẩm, nên sửa ở đây mà bảng chấm vẫn giữ số cũ là hai
       màn nói hai chuyện khác nhau về cùng một nhiệm vụ. */
    await this.syncEntryColumns(task);

    task.version += 1;
    await task.save();

    return { message: 'Đã lưu.', data: task };
  }

  async deleteTask(userId: string, id: string) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    await this.assertDayEditable(actor.departmentId, serverDateYmd());

    /*
      Việc đã nằm trong một báo cáo đã gửi thì không xoá được nữa - xoá đi là
      bản chụp của ngày đó trỏ tới một nhiệm vụ không còn tồn tại. Muốn dừng thì
      dùng đường "đóng kèm lý do".
    */
    const [sentDay, sentSummary] = await Promise.all([
      this.dayModel.exists({
        departmentId: actor.departmentId,
        'rows.taskId': task._id,
      }),
      this.summaryModel.exists({
        'rows.taskId': task._id,
        status: { $ne: 'DRAFT' },
      }),
    ]);
    if (sentDay || sentSummary) {
      throw new BadRequestException(
        'Nhiệm vụ đã nằm trong báo cáo đã gửi, chỉ dừng được chứ không xoá.',
      );
    }

    await task.deleteOne();
    return { message: 'Đã xoá nhiệm vụ.', data: { id } };
  }

  /**
   * Đóng một nhiệm vụ: làm xong, hoặc dừng giữa chừng.
   *
   * Đóng có hiệu lực NGAY, không chờ tới lượt gửi. Nhiệm vụ đóng hôm nay vẫn
   * nằm trong bảng của hôm nay (xem bộ lọc `closedDate === reportDate`), chỉ
   * biến mất từ ngày mai - nên đánh dấu sớm không làm mất nó khỏi báo cáo.
   *
   * Nhờ vậy không phải gom việc "đánh dấu đã xong" vào một danh sách tích lúc
   * gửi: một ngày vài chục nhiệm vụ thì danh sách đó không ai dò nổi.
   */
  async closeTask(userId: string, id: string, dto: CloseTeamReportTaskDto) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    this.assertVersion(task, dto.version);

    const done = dto.done === true;
    const reason = dto.reason?.trim() ?? '';
    if (!done && !reason) {
      throw new BadRequestException(
        'Dừng giữa chừng thì phải nêu lý do. Làm xong thì đánh dấu hoàn thành.',
      );
    }

    /*
      Đóng từ bảng NGÀY CŨ thì ngày xong là ngày đó, không phải hôm nay: việc
      xong hôm 15 mà ghi ngày 16 thì rời khỏi chính bảng 15 đang xem, và báo
      cáo kỳ chứa ngày 15 lại ghi nó là "đang làm". Lùi được tới đâu theo ĐÚNG
      luật nhập bù, và không trước ngày khai.
    */
    const today = serverDateYmd();
    let closedDate = today;
    if (dto.closedDate?.trim() && dto.closedDate.trim() !== today) {
      closedDate = this.requireDate(dto.closedDate.trim());
      if (closedDate > today) {
        throw new BadRequestException('Không đóng việc vào ngày chưa tới.');
      }
      if (closedDate < task.createdDate) {
        throw new BadRequestException(
          'Ngày xong không được trước ngày khai nhiệm vụ.',
        );
      }
      const blocked = await this.addBlockedReason(
        actor.departmentId,
        closedDate,
        today,
      );
      if (blocked) throw new BadRequestException(blocked);
    }

    task.isOpen = false;
    task.closedDate = closedDate;
    task.closedReason = done ? '' : reason;
    task.version += 1;
    this.appendEdit(
      task,
      actor,
      'Tình trạng',
      'đang làm',
      done ? 'hoàn thành' : 'dừng giữa chừng',
      done ? 'Đội đánh dấu đã xong' : reason,
    );
    await task.save();

    return {
      message: done ? 'Đã đánh dấu hoàn thành.' : 'Đã dừng nhiệm vụ.',
      data: task,
    };
  }

  /**
   * Mở lại một nhiệm vụ đã đóng.
   *
   * Đóng có hiệu lực ngay nên bấm nhầm là mất luôn khỏi bảng ngày mai - phải có
   * đường lùi, không thì cách duy nhất là khai lại một dòng mới.
   */
  async reopenTask(userId: string, id: string, dto: ReopenTeamReportTaskDto) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    this.assertVersion(task, dto.version);

    if (task.isOpen) {
      throw new BadRequestException('Nhiệm vụ này đang mở.');
    }
    /* Đã hoàn thành lúc trình thì khoá hẳn: báo cáo đã nói "xong", mở lại làm
       tiếp là cùng một việc vừa xong vừa dở. Muốn sửa thì phải được trả lại. */
    const lock = await this.taskLockOf(task);
    if (lock?.closedInReport) {
      throw new BadRequestException(
        `Nhiệm vụ đã báo cáo hoàn thành trong "${lock.title}" nên không mở lại được` +
          (lock.status === 'PENDING'
            ? ' - chờ cấp trên trả lại hoặc rút báo cáo về.'
            : '.'),
      );
    }

    task.isOpen = true;
    task.closedDate = '';
    task.closedReason = '';
    task.version += 1;
    this.appendEdit(task, actor, 'Tình trạng', 'đã đóng', 'đang làm', '');
    await task.save();

    return { message: 'Đã mở lại nhiệm vụ.', data: task };
  }

  /**
   * Đổi ngày khai của một nhiệm vụ - cho việc LỠ NHẬP MUỘN.
   *
   * Việc làm trong kỳ trước mà sáng 15 mới nhập thì mang ngày khai 15, rơi ra
   * ngoài kỳ đó và không chọn vào báo cáo kỳ trước được. Chuyển ngày theo đúng
   * luật nhập bù (`addBlockedReason`): trong kỳ đang chạy hoặc kỳ ngay trước,
   * không vào kỳ đã có báo cáo tháng trình đi.
   *
   * Việc đã nằm trong báo cáo đã trình thì không đổi được - bản chụp đã nói nó
   * thuộc kỳ nào. Không đổi sang sau ngày đóng: việc không thể xong trước khi
   * được khai.
   */
  async moveTaskDate(
    userId: string,
    id: string,
    dto: MoveTeamReportTaskDateDto,
  ) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    this.assertVersion(task, dto.version);
    const createdDate = this.requireDate(dto.createdDate);
    if (createdDate === task.createdDate) {
      throw new BadRequestException('Ngày khai không đổi.');
    }

    const lock = await this.taskLockOf(task);
    if (lock) {
      throw new BadRequestException(
        `Nhiệm vụ đã nằm trong "${lock.title}" nên không đổi ngày khai được.`,
      );
    }
    if (task.closedDate && createdDate > task.closedDate) {
      throw new BadRequestException(
        'Ngày khai không được sau ngày nhiệm vụ đã đóng.',
      );
    }
    const today = serverDateYmd();
    const blocked = await this.addBlockedReason(
      actor.departmentId,
      createdDate,
      today,
    );
    if (blocked) throw new BadRequestException(blocked);

    const from = task.createdDate;
    task.createdDate = createdDate;
    task.version += 1;
    const label = (ymd: string) => ymd.split('-').reverse().join('/');
    this.appendEdit(
      task,
      actor,
      'Ngày khai',
      label(from),
      label(createdDate),
      '',
    );
    await task.save();

    return {
      message: `Đã chuyển nhiệm vụ sang ngày ${label(createdDate)}.`,
      data: task,
    };
  }

  // ================================================= giai đoạn 2: phân loại

  /**
   * Tab phân loại: việc của ngày, kèm danh mục trục / nội dung công việc và bộ
   * cột của từng trục.
   *
   * Trả cả MẪU BẢNG của mọi trục trong một lượt: chọn trục xong là client dựng
   * ngay bộ cột đúng như quản trị cấu hình, không phải gọi thêm một lượt cho
   * mỗi lần đổi trục.
   */
  async classifyBoard(userId: string, query: TeamReportClassifyQueryDto) {
    const actor = await this.requireEntryActor(userId);
    const reportDate = this.requireDate(query.reportDate);

    const filter: Record<string, unknown> = {
      departmentId: actor.departmentId,
      createdDate: { $lte: reportDate },
      $or: [{ isOpen: true }, { closedDate: reportDate }],
    };
    if (query.onlyUnclassified) filter.workContentId = null;

    const contentFilter = await this.workContentFilterOf(
      actor.departmentId,
      reportDate,
    );

    const [tasks, axes, contents, day] = await Promise.all([
      this.taskModel
        .find(filter)
        .sort({ axisId: 1, workContentId: 1, createdDate: -1, createdAt: 1 })
        .populate('axisId', 'code name sortOrder')
        .populate('workContentId', 'code name'),
      this.axisModel
        .find({ isActive: true })
        .select('code name sortOrder maxScore')
        .sort({ sortOrder: 1, code: 1 }),
      this.workContentModel
        .find(contentFilter)
        .select('code name axisId scoreGroupId sortOrder')
        .sort({ sortOrder: 1, code: 1 }),
      this.dayModel.findOne({
        departmentId: actor.departmentId,
        reportDate,
      }),
    ]);

    const templates = await this.templatesByAxis(
      axes.map((axis) => String(axis._id)),
    );
    const catalogs = await this.catalogsForTemplates(
      Object.values(templates).filter(Boolean),
      contentFilter,
    );

    const unclassified = tasks.filter((task) => !task.workContentId).length;
    const locks = await this.sentSummaryLocks(
      tasks.map((task) => task._id),
      actor.departmentId,
    );

    /* Điểm trục ngay trên màn phân loại: đội phải thấy mình đang được bao nhiêu
       TRƯỚC khi gửi, không phải chờ cấp trên mở ra mới biết. */
    const axisScores = await this.axisScoresOf(
      tasks.map((task) => ({
        axisId: this.axisIdOf(task) || null,
        formTemplateId: task.formTemplateId,
        formTemplateVersion: task.formTemplateVersion,
        fieldValues: task.fieldValues,
        catalogValues: task.catalogValues,
        reviewValues: task.reviewValues,
        reviewCatalogValues: task.reviewCatalogValues,
      })),
      Object.fromEntries(
        Object.values(templates)
          .filter((template): template is ResolvedTemplate => !!template)
          .map((template) => [`${template._id}:${template.version}`, template]),
      ),
      catalogs,
    );

    return {
      message: 'OK',
      data: {
        reportDate,
        axisScores,
        locked: !!day && day.status !== 'RETURNED',
        /** Vì sao ngày này không nhập / phân loại bù được - null là được. Cùng
            luật với bảng nhập, để hai tab không mỗi tab khoá một kiểu. */
        editBlockedReason: await this.addBlockedReason(
          actor.departmentId,
          reportDate,
          serverDateYmd(),
        ),
        day,
        tasks,
        /** Nhiệm vụ nằm trong báo cáo đã trình (chờ / đã duyệt) - khoá, tra theo id. */
        pendingLocks: Object.fromEntries(locks),
        axes,
        workContents: contents,
        /** Bộ cột theo trục, tra bằng id trục. null = trục chưa gán mẫu. */
        templates,
        /** Danh mục cho các cột kiểu chọn, tra theo loại danh mục. */
        catalogs,
        unclassified,
        /* Phải phân loại hết mới gửi được - cấp trên nhận một dòng chưa biết
           thuộc nội dung nào thì không cộng vào đâu được. */
        canSubmit: tasks.length > 0 && unclassified === 0,
      },
    };
  }

  /**
   * Lưu phân loại của một nhiệm vụ.
   *
   * Đổi trục là đổi cả bộ cột, nên giá trị cột của trục cũ phải bỏ đi - giữ lại
   * là mang theo một mớ khoá không thuộc mẫu nào, đọc ra không ai hiểu của cột
   * gì mà lại vẫn chiếm chỗ trong bản chụp.
   */
  async classifyTask(
    userId: string,
    id: string,
    dto: ClassifyTeamReportTaskDto,
  ) {
    const actor = await this.requireEntryActor(userId);
    const task = await this.requireOwnTask(actor, id);
    await this.assertDayEditable(actor.departmentId, serverDateYmd());
    this.assertClosedNotEdited(task);
    const lock = await this.taskLockOf(task);
    this.assertVersion(task, dto.version);
    const axisBefore = String(task.axisId ?? '');
    const contentBefore = String(task.workContentId ?? '');
    // Chặn sớm đường đổi trục / nội dung trực tiếp, trước khi đổi trục kéo theo
    // xoá giá trị và chép lại bộ cột.
    this.assertClassificationKept(
      lock,
      (dto.axisId !== undefined && (dto.axisId || '') !== axisBefore) ||
        (dto.workContentId !== undefined &&
          (dto.workContentId || '') !== contentBefore),
    );

    if (dto.axisId !== undefined) {
      const nextAxisId = dto.axisId
        ? this.requireObjectId(dto.axisId, 'Trục')
        : null;
      if (String(task.axisId ?? '') !== String(nextAxisId ?? '')) {
        task.axisId = nextAxisId;
        // Đổi trục thì nội dung công việc cũ không còn thuộc trục nữa.
        task.workContentId = null;
        task.fieldValues = {};
        task.catalogValues = {};
        task.reviewValues = {};
        task.reviewCatalogValues = {};
        await this.stampTemplate(task);
        await this.syncEntryColumns(task);
      }
    }

    if (dto.workContentId !== undefined) {
      task.workContentId = dto.workContentId
        ? await this.requireWorkContentOfAxis(
            dto.workContentId,
            task.axisId,
            await this.workContentFilterOf(actor.departmentId, serverDateYmd()),
          )
        : null;
    }

    // Tài liệu kiểm chứng gắn với nhiệm vụ, không theo cột - cột kiểu "tệp"
    // của mẫu chỉ là chỗ bày và sửa danh sách này.
    if (dto.evidence) task.evidence = await this.mapEvidence(dto.evidence);

    if (dto.fieldValues || dto.catalogValues) {
      await this.stampTemplate(task);
      const template = await this.templateOfTask(task);
      const before = this.snapshotValues(task, template);
      const merged = await this.applyColumnValues(
        task,
        template,
        { fieldValues: dto.fieldValues, catalogValues: dto.catalogValues },
        // Đội đang tự phân loại - cột sản phẩm / tên / hạn ghi ngược lên GĐ1.
        { syncEntryFields: true },
      );
      /* Tính lại ô tự chấm NGAY trong lượt này: đổi phần trăm hay đổi điểm gốc
         thì điểm quy đổi phải đổi theo cùng lúc, không thì bảng bày một con số
         thuộc về lần chấm trước. */
      task.fieldValues = await this.computeAutoColumns(
        template,
        merged.fieldValues,
        merged.catalogValues,
      );
      task.catalogValues = merged.catalogValues;
      task.markModified('fieldValues');
      task.markModified('catalogValues');
      // Đội tự chấm cũng vào nhật ký - trace được thì phải trace được cả hai bên.
      this.logValueChanges(task, template, before, actor, '');
    }

    /* Đổi nội dung công việc - dù chọn ở ô riêng hay ở cột của mẫu - thì nhóm
       điểm đi theo nội dung đó: quản trị đã gán nhóm cho từng nội dung đúng như
       cột "Điểm chuẩn" của phụ lục, để đội tự chọn là chọn lệch văn bản. */
    if (task.workContentId && String(task.workContentId) !== contentBefore) {
      await this.stampTemplate(task);
      const template = await this.templateOfTask(task);
      const before = this.snapshotValues(task, template);
      if (await this.applyContentScoreGroup(task, template)) {
        task.fieldValues = await this.computeAutoColumns(
          template,
          task.fieldValues ?? {},
          task.catalogValues ?? {},
        );
        task.markModified('fieldValues');
        task.markModified('catalogValues');
        this.logValueChanges(task, template, before, actor, '');
      }
    }

    /* Kiểm SAU khi áp xong: nội dung công việc đổi được cả qua ô riêng lẫn qua
       cột của mẫu, so trước-sau là bắt được cả hai đường. Chưa lưu gì nên ném
       ra là bỏ trọn lượt sửa này. */
    this.assertClassificationKept(
      lock,
      String(task.axisId ?? '') !== axisBefore ||
        String(task.workContentId ?? '') !== contentBefore,
    );

    task.version += 1;
    await task.save();
    await task.populate([
      { path: 'axisId', select: 'code name sortOrder' },
      { path: 'workContentId', select: 'code name' },
    ]);

    return { message: 'Đã lưu phân loại.', data: task };
  }

  // ===================================================== gửi lên cấp phòng

  /**
   * Gửi báo cáo ngày lên phòng.
   *
   * Chép TOÀN BỘ giá trị của từng nhiệm vụ vào `rows` chứ không giữ tham chiếu:
   * nhiệm vụ còn chạy tiếp những ngày sau, giữ tham chiếu thì mở lại báo cáo đã
   * duyệt sẽ ra số của hôm nay chứ không phải số đã trình.
   */
  async submitDay(userId: string, dto: SubmitTeamReportDayDto) {
    const actor = await this.requireActor(userId);
    const reportDate = this.requireDate(dto.reportDate);

    const existing = await this.dayModel.findOne({
      departmentId: actor.departmentId,
      reportDate,
    });
    if (existing && existing.status !== 'RETURNED') {
      throw new BadRequestException('Báo cáo ngày này đã gửi rồi.');
    }

    const tasks = await this.taskModel
      .find({
        departmentId: actor.departmentId,
        createdDate: { $lte: reportDate },
        $or: [{ isOpen: true }, { closedDate: reportDate }],
      })
      /* PHẢI populate cả trục: `snapshotOf` chép tên trục vào bản chụp, thiếu
         populate thì bản đã trình không có tên trục và cấp trên đọc ra một mớ
         nhiệm vụ không rõ thuộc trục nào. */
      .populate('axisId', 'code name')
      .populate('workContentId', 'code name');

    if (!tasks.length) {
      throw new BadRequestException('Chưa có nhiệm vụ nào để gửi.');
    }
    const missing = tasks.filter((task) => !task.workContentId).length;
    if (missing) {
      throw new BadRequestException(
        `Còn ${missing} nhiệm vụ chưa phân loại, chưa gửi được.`,
      );
    }

    /* Đóng việc đã là hành động riêng ngay trên màn phân loại, nên tới đây
       chỉ việc chép lại trạng thái đang có - không còn danh sách tích lúc gửi. */
    const rows: TeamReportDayRow[] = tasks.map((task) =>
      this.snapshotOf(task, !task.isOpen),
    );

    const recipientDepartmentId = await this.resolveRecipientDepartment(
      actor.departmentId,
    );
    if (!recipientDepartmentId) {
      throw new BadRequestException(
        'Không tìm được cấp trên nhận báo cáo. Kiểm tra lại cây đơn vị và tài khoản cấp trên.',
      );
    }

    const payload = {
      departmentId: actor.departmentId,
      reportDate,
      status: 'PENDING' as const,
      rows,
      sentById: actor.id,
      sentByName: actor.name,
      sentAt: new Date(),
      note: dto.note?.trim() ?? '',
      recipientDepartmentId,
      returnReason: '',
      decidedById: null,
      decidedByName: '',
      decidedAt: null,
    };

    /*
      upsert theo (đội, ngày) và bắt lỗi trùng khoá: cả đội dùng chung một tài
      khoản nên hai người bấm gửi gần như cùng lúc là chuyện thường, kiểm bằng
      findOne ở trên thôi thì vẫn lọt qua khe.
    */
    let day: TeamReportDayDocument | null;
    try {
      day = await this.dayModel.findOneAndUpdate(
        { departmentId: actor.departmentId, reportDate },
        { $set: payload },
        { upsert: true, new: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        throw new ConflictException(
          'Vừa có người khác gửi báo cáo ngày này. Tải lại để xem.',
        );
      }
      throw error;
    }

    return {
      message: `Đã gửi báo cáo ngày ${reportDate}.`,
      data: { dayId: String(day?._id), rowCount: rows.length },
    };
  }

  // ============================================== cấp trên: duyệt và gộp

  /** Hộp đến: báo cáo các đội gửi lên đơn vị của mình. */
  async inbox(userId: string, query: TeamReportInboxQueryDto) {
    const actor = await this.requireActor(userId);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(Math.max(1, query.limit ?? 20), 100);

    const filter: Record<string, unknown> = {
      recipientDepartmentId: actor.departmentId,
    };
    if (query.status) filter.status = query.status;
    if (query.departmentId) {
      filter.departmentId = this.requireObjectId(query.departmentId, 'Đội');
    }
    const range: Record<string, string> = {};
    if (query.fromDate) range.$gte = this.requireDate(query.fromDate);
    if (query.toDate) range.$lte = this.requireDate(query.toDate);
    if (Object.keys(range).length) filter.reportDate = range;

    const [data, total] = await Promise.all([
      this.dayModel
        .find(filter)
        .sort({ reportDate: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('departmentId', 'code name')
        .populate('sentById', 'fullName username'),
      this.dayModel.countDocuments(filter),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  async dayDetail(userId: string, id: string) {
    const actor = await this.requireActor(userId);
    const day = await this.dayModel
      .findById(this.requireObjectId(id, 'Báo cáo'))
      .populate('departmentId', 'code name')
      .populate('sentById', 'fullName username');
    if (!day) throw new NotFoundException('Không tìm thấy báo cáo.');

    const mine =
      String(day.recipientDepartmentId ?? '') === String(actor.departmentId) ||
      String(day.departmentId) === String(actor.departmentId);
    if (!mine) {
      throw new ForbiddenException('Báo cáo này không gửi tới đơn vị bạn.');
    }

    /*
      Trả kèm BỘ CỘT của từng mẫu có mặt trong báo cáo.

      Mỗi dòng đóng dấu mẫu và phiên bản riêng, mà quản trị có thể đã sửa mẫu
      sau ngày gửi - phải tra đúng phiên bản đã đóng dấu thì bảng mới bày lại
      được đúng bộ cột của hôm gửi.
    */
    const templates: Record<string, ResolvedTemplate> = {};
    for (const row of day.rows) {
      if (!row.formTemplateId) continue;
      const key = `${String(row.formTemplateId)}:${row.formTemplateVersion ?? 1}`;
      if (templates[key]) continue;
      const resolved = await this.formTemplatesService.resolveVersion(
        row.formTemplateId,
        row.formTemplateVersion ?? 1,
      );
      if (resolved) {
        templates[key] = { _id: String(row.formTemplateId), ...resolved };
      }
    }

    const catalogs = await this.catalogsForTemplates(Object.values(templates));
    const axisScores = await this.axisScoresOf(day.rows, templates, catalogs);

    return { message: 'OK', data: { day, templates, catalogs, axisScores } };
  }

  /**
   * Cấp trên chỉnh giá trị trên báo cáo đã nhận.
   *
   * Ghi vào CẢ bản chụp lẫn nhiệm vụ sống. Chỉ sửa bản chụp thì hôm sau đội vẫn
   * khai số cũ và cấp trên phải chỉnh lại y hệt mỗi ngày; chỉ sửa nhiệm vụ sống
   * thì bản đã trình lại không khớp con số đã duyệt.
   *
   * Trên nhiệm vụ sống thì ghi vào `reviewValues` chứ không đè lên `fieldValues`
   * của đội: phải đọc được cả hai để đối chiếu ai khai gì, ai chấm lại gì.
   */
  async reviewEdit(userId: string, id: string, dto: ReviewTeamReportDayDto) {
    const actor = await this.requireActor(userId);
    const day = await this.requireIncomingDay(actor, id);
    if (day.status === 'APPROVED') {
      throw new BadRequestException('Báo cáo đã duyệt, không chỉnh được nữa.');
    }

    // Lý do là tuỳ chọn - nhật ký đã ghi ai sửa, sửa gì, lúc nào.
    const reason = dto.reason?.trim() ?? '';

    const patches = dto.rows ?? [];
    if (!patches.length) throw new BadRequestException('Chưa chọn dòng nào.');

    const byTaskId = new Map(day.rows.map((row) => [String(row.taskId), row]));
    let changed = 0;

    for (const patch of patches) {
      const row = byTaskId.get(patch.taskId);
      if (!row) continue;

      const task = await this.taskModel.findOne({
        _id: this.requireObjectId(patch.taskId, 'Nhiệm vụ'),
        departmentId: day.departmentId,
      });
      if (!task) {
        throw new BadRequestException(
          `Không tìm thấy nhiệm vụ "${row.name}" để ghi giá trị đã chỉnh.`,
        );
      }

      const template = await this.templateOfTask(task);
      if (!template) {
        throw new BadRequestException(
          `Nhiệm vụ "${row.name}" chưa gắn mẫu bảng nên không chỉnh được.`,
        );
      }
      const titleOf = (key: string) =>
        template.columns.find((column) => column.key === key)?.title ?? key;

      // Ghi vào reviewValues của nhiệm vụ sống, và ghi thẳng giá trị chốt vào
      // bản chụp - bản chụp là thứ đã trình nên chỉ có một con số duy nhất.
      const merged = await this.applyColumnValues(task, template, {
        fieldValues: patch.fieldValues,
        catalogValues: patch.catalogValues,
      });

      for (const key of Object.keys(patch.fieldValues ?? {})) {
        const before = row.fieldValues?.[key];
        const value = merged.fieldValues[key] ?? '';
        if (String(before ?? '') === String(value)) continue;
        row.fieldValues = { ...(row.fieldValues ?? {}), [key]: value };
        task.reviewValues = { ...(task.reviewValues ?? {}), [key]: value };
        const label = titleOf(key);
        const from = this.text(before);
        const to = this.text(value);
        this.appendEdit(day, actor, label, from, to, reason);
        this.appendEdit(task, actor, label, from, to, reason);
        changed += 1;
      }

      for (const key of Object.keys(patch.catalogValues ?? {})) {
        const before = row.catalogValues?.[key]?.name ?? '';
        const picked = merged.catalogValues[key];
        const to = picked?.name ?? '';
        if (before === to) continue;
        const nextCatalog = { ...(row.catalogValues ?? {}) };
        if (picked) nextCatalog[key] = picked;
        else delete nextCatalog[key];
        row.catalogValues = nextCatalog;
        task.reviewCatalogValues = {
          ...(task.reviewCatalogValues ?? {}),
          ...(picked ? { [key]: picked } : {}),
        };
        const label = titleOf(key);
        this.appendEdit(day, actor, label, before, to, reason);
        this.appendEdit(task, actor, label, before, to, reason);
        changed += 1;
      }

      /*
        Cấp trên chỉnh điểm gốc hay mức phần trăm thì ô tự chấm cũng phải đổi
        theo - không tính lại là bản đã trình mang một con số thuộc về lần chấm
        trước, mà nó lại là con số cấp tỉnh đọc.

        Tính trên giá trị CHỐT (số đội khai đã ghép số cấp trên chỉnh), rồi ghi
        vào cả bản chụp lẫn `reviewValues` - hai nơi phải khớp nhau.
      */
      const finalField = { ...(task.fieldValues ?? {}), ...task.reviewValues };
      const finalCatalog = {
        ...(task.catalogValues ?? {}),
        ...task.reviewCatalogValues,
      };
      const recomputed = await this.computeAutoColumns(
        template,
        finalField,
        finalCatalog,
      );
      for (const column of template.columns) {
        if (!column.autoValue) continue;
        const value = recomputed[column.key] ?? '';
        if (String(row.fieldValues?.[column.key] ?? '') === String(value)) {
          continue;
        }
        row.fieldValues = { ...(row.fieldValues ?? {}), [column.key]: value };
        task.reviewValues = {
          ...(task.reviewValues ?? {}),
          [column.key]: value,
        };
      }

      task.markModified('reviewValues');
      task.markModified('reviewCatalogValues');
      task.version += 1;
      await task.save();
    }

    if (!changed) {
      throw new BadRequestException('Không có giá trị nào thay đổi.');
    }

    day.markModified('rows');
    await day.save();

    return { message: `Đã chỉnh ${changed} giá trị.`, data: day };
  }

  async decideDay(userId: string, id: string, dto: DecideTeamReportDayDto) {
    const actor = await this.requireActor(userId);
    const day = await this.requireIncomingDay(actor, id);
    if (day.status === 'APPROVED') {
      throw new BadRequestException('Báo cáo đã được duyệt.');
    }

    if (dto.decision === 'RETURN') {
      const reason = dto.reason?.trim() ?? '';
      if (!reason) throw new BadRequestException('Lý do trả lại là bắt buộc.');
      day.status = 'RETURNED';
      day.returnReason = reason;
    } else {
      day.status = 'APPROVED';
      day.returnReason = '';
    }
    day.decidedById = actor.id;
    day.decidedByName = actor.name;
    day.decidedAt = new Date();
    await day.save();

    return {
      message: dto.decision === 'RETURN' ? 'Đã trả lại.' : 'Đã duyệt.',
      data: day,
    };
  }

  /** Phòng gộp các báo cáo đội ĐÃ DUYỆT thành một bản, trình lên tỉnh. */
  async promote(userId: string, dto: PromoteTeamReportDto) {
    const actor = await this.requireActor(userId);
    const reportDate = this.requireDate(dto.reportDate);

    const days = await this.dayModel
      .find({
        _id: {
          $in: dto.dayIds.map((id) => this.requireObjectId(id, 'Báo cáo')),
        },
        recipientDepartmentId: actor.departmentId,
      })
      .populate('departmentId', 'code name');

    if (days.length !== dto.dayIds.length) {
      throw new BadRequestException(
        'Có báo cáo không thuộc đơn vị bạn hoặc không tồn tại.',
      );
    }
    const notApproved = days.filter((day) => day.status !== 'APPROVED');
    if (notApproved.length) {
      throw new BadRequestException(
        `Còn ${notApproved.length} báo cáo chưa duyệt, chưa gộp được.`,
      );
    }
    const wrongDate = days.filter((day) => day.reportDate !== reportDate);
    if (wrongDate.length) {
      throw new BadRequestException(
        'Một bản gộp chỉ được gồm báo cáo của cùng một ngày.',
      );
    }

    const rows = days.flatMap((day) => {
      const dept = day.departmentId as unknown as {
        _id?: Types.ObjectId;
        name?: string;
      } | null;
      /*
        Liệt kê từng trường, KHÔNG dùng `{...row}`: trải một tài liệu con của
        Mongoose ra chỉ được mấy thuộc tính nội bộ ($__, _doc, __parentArray),
        và vì có `_doc` nên Mongoose lấy đúng nó làm nguồn - hai trường thêm
        vào ở ngoài rơi mất, bản gộp ra dòng không có tên đội.

        Viết tay dài hơn nhưng trình biên dịch kiểm được, và thêm cột vào bản
        chụp thì bắt buộc phải sửa ở đây chứ không im lặng bỏ sót.
      */
      return day.rows.map((row) => ({
        taskId: row.taskId,
        name: row.name,
        deadline: row.deadline,
        product: row.product,
        axisId: row.axisId,
        axisName: row.axisName,
        workContentId: row.workContentId,
        workContentName: row.workContentName,
        formTemplateId: row.formTemplateId,
        formTemplateVersion: row.formTemplateVersion,
        fieldValues: row.fieldValues,
        catalogValues: row.catalogValues,
        evidenceCount: row.evidenceCount,
        closed: row.closed,
        teamDepartmentId: dept?._id ?? null,
        teamDepartmentName: dept?.name ?? '',
      }));
    });

    const recipientDepartmentId = await this.resolveRecipientDepartment(
      actor.departmentId,
    );
    if (!recipientDepartmentId) {
      throw new BadRequestException(
        'Không tìm được cấp trên nhận báo cáo. Kiểm tra lại cây đơn vị và tài khoản cấp trên.',
      );
    }

    const unitDay = await this.unitDayModel.findOneAndUpdate(
      { departmentId: actor.departmentId, reportDate },
      {
        $set: {
          departmentId: actor.departmentId,
          reportDate,
          status: 'PENDING',
          sourceDayIds: days.map((day) => day._id),
          rows,
          sentById: actor.id,
          sentByName: actor.name,
          sentAt: new Date(),
          note: dto.note?.trim() ?? '',
          recipientDepartmentId,
          returnReason: '',
        },
      },
      { upsert: true, new: true },
    );

    return {
      message: `Đã trình bản gộp ngày ${reportDate} lên cấp trên.`,
      data: { unitDayId: String(unitDay?._id), rowCount: rows.length },
    };
  }

  /** Hộp đến của tỉnh: bản gộp các phòng trình lên. */
  async unitInbox(userId: string, query: TeamReportInboxQueryDto) {
    const actor = await this.requireActor(userId);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(Math.max(1, query.limit ?? 20), 100);

    const filter: Record<string, unknown> = {
      recipientDepartmentId: actor.departmentId,
    };
    if (query.status) filter.status = query.status;
    const range: Record<string, string> = {};
    if (query.fromDate) range.$gte = this.requireDate(query.fromDate);
    if (query.toDate) range.$lte = this.requireDate(query.toDate);
    if (Object.keys(range).length) filter.reportDate = range;

    const [data, total] = await Promise.all([
      this.unitDayModel
        .find(filter)
        .sort({ reportDate: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('departmentId', 'code name'),
      this.unitDayModel.countDocuments(filter),
    ]);

    return buildPaginatedResponse(data, total, page, limit);
  }

  // ======================================== mẫu bảng động theo trục

  /**
   * Bộ cột của từng trục, tra bằng id trục.
   *
   * Quản trị gán mỗi trục đúng một mẫu đang hoạt động, nên tra một lượt cho cả
   * danh sách rồi phát cho client - đổi trục là dựng lại bảng ngay, không phải
   * gọi thêm lượt nào.
   */
  private async templatesByAxis(axisIds: string[]) {
    const templates = await this.formTemplateModel
      .find({
        axisIds: { $in: axisIds.map((id) => new Types.ObjectId(id)) },
        isActive: true,
      })
      .select('code name version columns headerGroups footer axisIds');

    const byAxis: Record<string, ResolvedTemplate | null> = {};
    for (const axisId of axisIds) byAxis[axisId] = null;
    for (const template of templates) {
      for (const axisId of template.axisIds ?? []) {
        byAxis[String(axisId)] = {
          _id: String(template._id),
          code: template.code,
          name: template.name,
          version: template.version,
          columns: template.columns,
          headerGroups: template.headerGroups,
          footer: template.footer,
        };
      }
    }
    return byAxis;
  }

  /** Mẫu đang gắn với nhiệm vụ, theo đúng phiên bản đã đóng dấu lúc phân loại. */
  private async templateOfTask(
    task: TeamReportTaskDocument,
  ): Promise<ResolvedTemplate | null> {
    if (!task.formTemplateId) return null;
    const resolved = await this.formTemplatesService.resolveVersion(
      task.formTemplateId,
      task.formTemplateVersion ?? 1,
    );
    if (!resolved) return null;
    return { _id: String(task.formTemplateId), ...resolved };
  }

  /**
   * Đóng dấu mẫu của trục lên nhiệm vụ.
   *
   * Ghi lại cả id lẫn phiên bản: quản trị sửa mẫu về sau thì nhiệm vụ cũ vẫn
   * bày đúng bộ cột lúc khai. Không có trục hoặc trục chưa gán mẫu thì xoá dấu
   * chứ không giữ dấu cũ - giữ lại là bày bộ cột của trục khác.
   */
  private async stampTemplate(task: TeamReportTaskDocument) {
    if (!task.axisId) {
      task.formTemplateId = null;
      task.formTemplateVersion = null;
      return;
    }
    const template = await this.formTemplateModel
      .findOne({ axisIds: task.axisId, isActive: true })
      .select('version');
    task.formTemplateId = template ? template._id : null;
    task.formTemplateVersion = template ? template.version : null;
  }

  /**
   * Ghi giá trị vào đúng các cột của mẫu.
   *
   * Bỏ qua khoá không thuộc mẫu và cột hệ thống tự tính: nhận bừa thì client
   * gửi khoá nào cũng lưu, và dữ liệu rác đó theo lên tận bản chụp của cấp
   * trên. Cột danh mục thì tra lại tên tại thời điểm ghi để bảng đọc được mà
   * không phải tra lại, và để tên giữ nguyên nếu danh mục đổi về sau.
   */
  private async applyColumnValues(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate | null,
    input: {
      fieldValues?: Record<string, string | number>;
      catalogValues?: Record<string, string>;
    },
    options: {
      /**
       * Ghi ngược lên trường giai đoạn 1 hay không.
       *
       * Bật khi người sửa đang chấm chính nhiệm vụ đó: cột "Sản phẩm" của mẫu
       * và ô sản phẩm ở bảng nhập là một thứ, sửa bên nào cũng phải sang bên
       * kia.
       */
      syncEntryFields?: boolean;
      /**
       * Bỏ qua ràng buộc "điểm phải nằm trong dải của nhóm điểm".
       *
       * Bật cho CẤP TRÊN chấm lại: họ là người quyết cuối cùng, chặn họ ở một
       * dải do danh mục khai sẵn là chặn đúng người có thẩm quyền sửa. Đội tự
       * khai thì vẫn giữ ràng buộc - bắt lỗi sớm ngay lúc gõ vẫn tốt hơn để số
       * sai đi lên tới tỉnh.
       */
      skipRangeCheck?: boolean;
    } = {},
  ) {
    const { syncEntryFields = false, skipRangeCheck = false } = options;
    const fieldValues = { ...(task.fieldValues ?? {}) };
    const catalogValues = { ...(task.catalogValues ?? {}) };
    if (!template) return { fieldValues, catalogValues };

    const byKey = new Map(
      template.columns
        .filter((column) => column.visible)
        .map((column) => [column.key, column]),
    );
    /*
      Ba cột này là bản sao của trường giai đoạn 1. Đội sửa ở bảng chấm thì phải
      ghi NGƯỢC lên trường gốc, không thì lần sau ai đó lưu bảng nhập là
      `syncEntryColumns` chép đè lại giá trị cũ và thứ vừa gõ biến mất.
    */
    const entryKeys = syncEntryFields
      ? this.entryColumnKeys(template)
      : ({} as ReturnType<typeof this.entryColumnKeys>);

    for (const [key, raw] of Object.entries(input.fieldValues ?? {})) {
      const column = byKey.get(key);
      // Ô tự tính và ô "Điều kiện, mức điểm" (chép từ nội dung) không nhận số gõ.
      if (
        !column ||
        column.autoValue ||
        column.semanticKey === 'work_content_note'
      ) {
        continue;
      }
      const value = String(raw ?? '').trim();

      if (key === entryKeys.product) task.product = value;
      else if (key === entryKeys.deadline) task.deadline = value;
      else if (key === entryKeys.title && value) task.name = value;

      if (!value) {
        delete fieldValues[key];
        continue;
      }
      if (column.dataType === 'number') {
        const parsed = Number(value.replace(',', '.'));
        if (!Number.isFinite(parsed)) {
          throw new BadRequestException(`Cột "${column.title}" phải là số.`);
        }
        if (!skipRangeCheck) {
          await this.assertNumberInRange(
            template,
            column,
            parsed,
            catalogValues,
          );
        }
        fieldValues[key] = parsed;
        continue;
      }
      if (column.dataType === 'date' && !isYmd(value)) {
        throw new BadRequestException(
          `Cột "${column.title}" phải có dạng YYYY-MM-DD.`,
        );
      }
      fieldValues[key] = value;
    }

    for (const [key, raw] of Object.entries(input.catalogValues ?? {})) {
      const column = byKey.get(key);
      if (!column) continue;
      const catalog = catalogOfSemantic(column.semanticKey);
      if (!catalog) continue;

      const id = String(raw ?? '').trim();
      if (!id) {
        delete catalogValues[key];
        // Bỏ chọn ở cột nội dung của mẫu = bỏ phân loại, như chọn "Chưa chọn"
        // ở ô riêng - không để trường cứng giữ nội dung cũ.
        if (column.semanticKey === 'work_content') task.workContentId = null;
        continue;
      }
      const name = await this.catalogName(catalog, id);
      if (!name) {
        throw new BadRequestException(
          `Giá trị chọn ở cột "${column.title}" không còn trong danh mục.`,
        );
      }
      catalogValues[key] = { id, name };

      /*
        Cột "Nội dung công việc" của mẫu CHÍNH LÀ phân loại của nhiệm vụ.

        Đồng bộ ngược lên trường cứng `workContentId` chứ không để hai nơi giữ
        hai giá trị: chỗ đếm "đã phân loại hết chưa" và chỗ gom nhóm đều đọc
        trường cứng, mà người dùng lại chọn ở cột của mẫu.
      */
      if (column.semanticKey === 'work_content') {
        // Soi theo phụ lục của đơn vị CÓ việc, không theo người đang sửa: phòng
        // chấm hộ việc của đội thì đội vẫn chỉ được dòng trong phụ lục của đội.
        task.workContentId = await this.requireWorkContentOfAxis(
          id,
          task.axisId,
          await this.workContentFilterOf(task.departmentId, serverDateYmd()),
        );
      }
    }

    return { fieldValues, catalogValues };
  }

  /**
   * Điểm từng trục của một tập dòng.
   *
   * Gom theo TRỤC chứ không theo mẫu: Trục 1, 3, 4 dùng chung một mẫu, gom theo
   * mẫu là ba trục dồn thành một khối và ra một con số không thuộc trục nào.
   *
   * Bộ cột thì lấy theo PHIÊN BẢN MỚI NHẤT trong số các dòng của trục đó - quản
   * trị sửa mẫu giữa kỳ thì các dòng mang hai phiên bản, mà dòng tổng chỉ có
   * một hàng nên phải chọn một bộ tiêu đề.
   */
  private async axisScoresOf(
    rows: ScoreRow[],
    templates: Record<string, ResolvedTemplate>,
    catalogs: ScoreCatalogs,
  ) {
    const byAxis = new Map<string, ScoreRow[]>();
    for (const row of rows) {
      const id = row.axisId ? String(row.axisId) : '';
      if (!id) continue;
      byAxis.set(id, [...(byAxis.get(id) ?? []), row]);
    }
    if (!byAxis.size) return [];

    const axes = await this.axesOf([...byAxis.keys()]);
    return axes.map((axis) =>
      this.axisScoreOf(
        axis,
        byAxis.get(String(axis._id)) ?? [],
        templates,
        catalogs,
      ),
    );
  }

  private axesOf(ids: string[]) {
    return this.axisModel
      .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
      .select('code name maxScore sortOrder')
      .sort({ sortOrder: 1, code: 1 });
  }

  /**
   * Điểm MỘT trục từ các dòng của nó - phần thuần tính toán của `axisScoresOf`,
   * tách ra để tính lại nhiều lần (điểm góp của từng việc) mà không truy vấn lại.
   */
  private axisScoreOf(
    axis: { _id: unknown; name: string; maxScore?: number | null },
    axisRows: ScoreRow[],
    templates: Record<string, ResolvedTemplate>,
    catalogs: ScoreCatalogs,
  ) {
    let key = '';
    let version = -1;
    for (const row of axisRows) {
      if (!row.formTemplateId) continue;
      const rowVersion = row.formTemplateVersion ?? 1;
      if (rowVersion > version) {
        version = rowVersion;
        key = `${String(row.formTemplateId)}:${rowVersion}`;
      }
    }
    const template = templates[key] ?? null;

    const totals = computeAxisFooter(
      axisRows,
      template?.columns ?? [],
      template?.footer as never,
      axis.maxScore ?? 0,
      catalogs,
    );

    return {
      axisId: String(axis._id),
      axisName: axis.name,
      maxScore: axis.maxScore ?? 0,
      taskCount: axisRows.length,
      /** Khoá mẫu để client bày dòng tổng dưới đúng bộ cột. */
      templateKey: key,
      /** Diễn giải công thức - để bảng ghi được "[(B/A)+(C/A)] / 2" như mẫu giấy. */
      formula: describeFooter(
        template?.columns ?? [],
        template?.footer as never,
        totals.columnTotals,
      ),
      ...totals,
    };
  }

  /**
   * Tính lại các ô `autoValue` - "Điểm tự chấm" và những cột cùng loại.
   *
   * Cột tự tính KHÔNG nhận giá trị client gửi lên (`applyColumnValues` bỏ qua
   * chúng), nên nếu không có chỗ nào tính thì ô đó trống vĩnh viễn: chọn xong
   * phần trăm mà điểm vẫn là dấu gạch.
   *
   * Công thức lấy từ CẤU HÌNH của cột (`kind`, `percentColumnKey`,
   * `baseColumnKey`) chứ không đoán theo tiêu đề, và dùng chung hàm
   * `computeAutoValue` với bản nghiệp vụ cũ - hai bản ra hai con số khác nhau
   * cho cùng một mẫu là hỏng hơn cả không tính.
   *
   * Trả về bộ giá trị MỚI, không sửa tại chỗ: chỗ gọi có nơi ghi vào nhiệm vụ
   * sống, có nơi ghi vào bản chụp của cấp trên.
   */
  private async computeAutoColumns(
    template: ResolvedTemplate | null,
    fieldValues: Record<string, string | number>,
    catalogValues: Record<string, { id: string; name: string }>,
  ): Promise<Record<string, string | number>> {
    const autos = (template?.columns ?? []).filter(
      (column) => column.visible && column.autoValue,
    );
    if (!autos.length) return fieldValues;

    const percentIds = new Set<string>();
    for (const column of autos) {
      const id = catalogValues[column.autoValue!.percentColumnKey]?.id;
      if (id) percentIds.add(id);
    }
    const levels = percentIds.size
      ? await this.qualityLevelModel
          .find({
            _id: { $in: [...percentIds].map((id) => new Types.ObjectId(id)) },
          })
          .select('percent')
      : [];
    const percentById = new Map(
      levels.map((row) => [String(row._id), row.percent] as const),
    );

    const next = { ...fieldValues };
    for (const column of autos) {
      const auto = column.autoValue!;
      const percentId = catalogValues[auto.percentColumnKey]?.id ?? '';
      const percent = percentId ? (percentById.get(percentId) ?? null) : null;

      const rawBase = next[auto.baseColumnKey];
      const base =
        rawBase === undefined ||
        rawBase === null ||
        String(rawBase).trim() === ''
          ? null
          : Number(rawBase);

      const value = computeAutoValue(
        auto.kind,
        percent,
        base !== null && Number.isFinite(base) ? base : null,
      );
      /* Thiếu đầu vào thì BỎ TRỐNG chứ không ghi 0: ô hiện 0 đọc ra thành "đã
         chấm 0 điểm", khác hẳn nghĩa "chưa chấm". */
      if (value === null) delete next[column.key];
      else next[column.key] = value;
    }
    return next;
  }

  /**
   * Cột nào của mẫu là bản sao của trường giai đoạn 1 nào.
   *
   * Một chỗ khai duy nhất cho CẢ HAI CHIỀU: bảng nhập ghi xuống cột, và người
   * phân loại gõ vào cột thì ghi ngược lên bảng nhập. Hai chiều mà dò cột theo
   * hai luật riêng thì chỉ cần lệch một cột là giá trị chạy vòng quanh rồi mất.
   */
  private entryColumnKeys(template: ResolvedTemplate | null) {
    if (!template) return {};
    const visible = template.columns.filter(
      (column) => column.visible && !column.autoValue,
    );

    /* Sản phẩm: CHỈ nhận đúng cột khoá 'product'. Không đoán theo tiêu đề - đoán
       trúng cột khác là đè mất thứ người ta đã gõ. */
    const product = visible.find(
      (column) => column.key === 'product' && column.dataType === 'text',
    );

    /*
      Tên việc: cột chữ tự do đầu tiên - ở mẫu mặc định đó là cột "Nhiệm vụ".
      PHẢI loại cột sản phẩm ra: mẫu Trục 2 không có cột tên việc dạng chữ (tên
      lấy từ danh mục), nên cột chữ tự do đầu tiên của nó chính là "Sản phẩm" -
      không loại thì tên nhiệm vụ bị ghi đè lên ô sản phẩm.
    */
    const title = visible.find(
      (column) =>
        column.semanticKey === 'custom' &&
        column.dataType === 'text' &&
        column.key !== 'note' &&
        column.key !== product?.key,
    );

    const deadline = visible.find(
      (column) => column.key === 'deadline' && column.dataType === 'date',
    );

    return {
      product: product?.key,
      title: title?.key,
      deadline: deadline?.key,
    };
  }

  /**
   * Chép những gì giai đoạn 1 đã khai vào đúng cột của mẫu.
   *
   * Mẫu của trục đã có sẵn cột tên nhiệm vụ, cột hạn và cột sản phẩm, mà bảng
   * nhập trong ngày cũng hỏi đúng ba thứ đó. Chạy lại mỗi lần giai đoạn 1 đổi,
   * chứ không phải chỉ điền một lần lúc chọn trục: chỉ điền một lần thì ai gõ
   * sản phẩm sau khi đã chọn trục sẽ thấy ô bên bảng chấm trống mãi.
   */
  private async syncEntryColumns(task: TeamReportTaskDocument) {
    const template = await this.templateOfTask(task);
    if (!template) return;

    const keys = this.entryColumnKeys(template);
    const fieldValues = { ...(task.fieldValues ?? {}) };

    if (keys.product) fieldValues[keys.product] = task.product ?? '';
    if (keys.title && task.name) fieldValues[keys.title] = task.name;
    if (keys.deadline) fieldValues[keys.deadline] = task.deadline ?? '';

    task.fieldValues = fieldValues;
    task.markModified('fieldValues');
  }

  /**
   * Số nhập phải nằm trong dải của nhóm điểm mà cột trỏ tới.
   *
   * CHẶN chứ không chỉ cảnh báo: cảnh báo suông thì con số sai vẫn đi lên tới
   * cấp tỉnh, tới đó mới phát hiện là phải trả ngược cả chuỗi.
   */
  private async assertNumberInRange(
    template: ResolvedTemplate,
    column: FormTemplateColumn,
    value: number,
    catalogValues: Record<string, { id: string; name: string }>,
  ) {
    if (!column.rangeFromColumnKey) return;
    const source = template.columns.find(
      (item) => item.key === column.rangeFromColumnKey,
    );
    if (!source || source.semanticKey !== 'score_group') return;

    const groupId = catalogValues[source.key]?.id;
    if (!groupId) return;

    const group = await this.scoreGroupModel
      .findById(groupId)
      .select('name minScore maxScore');
    if (!group) return;

    if (value < group.minScore || value > group.maxScore) {
      throw new BadRequestException(
        `Cột "${column.title}" phải trong ${group.minScore}-${group.maxScore} của nhóm "${group.name}".`,
      );
    }
  }

  /** Danh mục cho các cột kiểu chọn có mặt trong những mẫu đang dùng. */
  private async catalogsForTemplates(
    templates: Array<ResolvedTemplate | null>,
    workContentFilter: Record<string, unknown> = { isActive: true },
  ) {
    const needed = new Set<string>();
    for (const template of templates) {
      for (const column of template?.columns ?? []) {
        if (!column.visible) continue;
        const catalog = catalogOfSemantic(column.semanticKey);
        if (catalog) needed.add(catalog);
      }
    }

    const result: Record<string, Array<{ _id: string; name: string }>> = {};
    /*
      Nội dung công việc cũng là một danh mục cột chọn.

      Trả kèm `axisId` để màn nhập lọc lại theo trục đang chọn: bày cả 12 nội
      dung của mọi trục thì người dùng chọn nhầm, mà server lại chặn - hoá ra
      bắt họ đoán xem mục nào thuộc trục nào.
    */
    if (needed.has('work_content')) {
      result.work_content = (
        await this.workContentModel
          .find(workContentFilter)
          .select('name axisId')
          .sort({ sortOrder: 1, code: 1 })
      ).map((row) => ({
        _id: String(row._id),
        name: row.name,
        axisId: String(row.axisId),
      }));
    }
    if (needed.has('work_task')) {
      result.work_task = (
        await this.workTaskModel
          .find({ isActive: true })
          .select('name workContentId')
          .sort({ sortOrder: 1, code: 1 })
      ).map((row) => ({
        _id: String(row._id),
        name: row.name,
        workContentId: String(row.workContentId),
      }));
    }
    if (needed.has('score_group')) {
      result.score_group = (
        await this.scoreGroupModel
          .find({ isActive: true })
          .select('name minScore maxScore')
          .sort({ code: 1 })
      ).map((row) => ({
        _id: String(row._id),
        name: row.name,
        minScore: row.minScore,
        maxScore: row.maxScore,
      }));
    }
    if (needed.has('quality_level')) {
      result.quality_level = (
        await this.qualityLevelModel
          .find({ isActive: true })
          .select('name percent')
          .sort({ percent: -1 })
      ).map((row) => ({
        _id: String(row._id),
        name: row.name,
        percent: row.percent,
      }));
    }
    if (needed.has('criterion')) {
      result.criterion = (
        await this.criterionModel
          .find({ isActive: true })
          .select('name note maxScore')
          .sort({ sortOrder: 1, code: 1 })
      ).map((row) => ({
        _id: String(row._id),
        name: row.name,
        note: row.note,
        maxScore: row.maxScore,
      }));
    }
    return result;
  }

  /** Tên hiện tại của một mục danh mục; rỗng nghĩa là id không còn dùng được. */
  private async catalogName(catalog: string, id: string): Promise<string> {
    if (!Types.ObjectId.isValid(id)) return '';
    const objectId = new Types.ObjectId(id);
    if (catalog === 'work_content') {
      return (
        (await this.workContentModel.findById(objectId).select('name'))?.name ??
        ''
      );
    }
    if (catalog === 'work_task') {
      return (
        (await this.workTaskModel.findById(objectId).select('name'))?.name ?? ''
      );
    }
    if (catalog === 'score_group') {
      return (
        (await this.scoreGroupModel.findById(objectId).select('name'))?.name ??
        ''
      );
    }
    if (catalog === 'quality_level') {
      return (
        (await this.qualityLevelModel.findById(objectId).select('name'))
          ?.name ?? ''
      );
    }
    if (catalog === 'criterion') {
      return (
        (await this.criterionModel.findById(objectId).select('name'))?.name ??
        ''
      );
    }
    return '';
  }

  /** Nội dung công việc phải thuộc đúng trục đã chọn. */
  private async requireWorkContentOfAxis(
    id: string,
    axisId: Types.ObjectId | null,
    contentFilter?: Record<string, unknown>,
  ) {
    const content = await this.workContentModel
      .findById(this.requireObjectId(id, 'Nội dung công việc'))
      .select('axisId setIds');
    if (!content) {
      throw new BadRequestException('Nội dung công việc không tồn tại.');
    }
    if (axisId && String(content.axisId) !== String(axisId)) {
      throw new BadRequestException(
        'Nội dung công việc không thuộc trục đã chọn.',
      );
    }
    const setId = contentFilter?.setIds as Types.ObjectId | undefined;
    if (setId && !(content.setIds ?? []).some((item) => item.equals(setId))) {
      throw new BadRequestException(
        'Nội dung công việc không thuộc phụ lục của đơn vị.',
      );
    }
    return content._id;
  }

  /**
   * Ghi nhóm điểm của nội dung công việc đang chọn vào cột "Nhóm điểm" của mẫu,
   * và chép ghi chú của nội dung vào các cột `work_content_note` (Trục 2: cột
   * "Điều kiện, mức điểm") - cột đó chỉ đọc, đội không gõ.
   *
   * Nội dung không gán nhóm cố định ("Nhiệm vụ khác" - phụ lục ghi "căn cứ
   * nhiệm vụ cấp trên giao") thì XOÁ TRẮNG ô về "Chưa chọn" để đội tự chọn:
   * giữ nhóm của nội dung trước là mang một mức điểm không ai chọn cho việc này.
   *
   * Chỉ gọi khi nội dung vừa đổi. Trả false khi không có gì thay đổi.
   */
  private async applyContentScoreGroup(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate | null,
  ): Promise<boolean> {
    const column = template?.columns.find(
      (item) => item.visible && item.semanticKey === 'score_group',
    );
    const noteColumns = (template?.columns ?? []).filter(
      (item) => item.visible && item.semanticKey === 'work_content_note',
    );
    if ((!column && !noteColumns.length) || !task.workContentId) return false;
    const content = await this.workContentModel
      .findById(task.workContentId)
      .select('scoreGroupId note')
      .populate<{ scoreGroupId: { _id: Types.ObjectId; name: string } | null }>(
        'scoreGroupId',
        'name',
      );

    let changed = false;
    const note = content?.note?.trim() ?? '';
    for (const noteColumn of noteColumns) {
      if (String(task.fieldValues?.[noteColumn.key] ?? '') === note) continue;
      const rest = { ...(task.fieldValues ?? {}) };
      if (note) rest[noteColumn.key] = note;
      else delete rest[noteColumn.key];
      task.fieldValues = rest;
      changed = true;
    }
    if (!column) return changed;

    const group = content?.scoreGroupId;
    if (!group) {
      if (!task.catalogValues?.[column.key]) return changed;
      const rest = { ...task.catalogValues };
      delete rest[column.key];
      task.catalogValues = rest;
      return true;
    }
    if (task.catalogValues?.[column.key]?.id === String(group._id))
      return changed;
    task.catalogValues = {
      ...(task.catalogValues ?? {}),
      [column.key]: { id: String(group._id), name: group.name },
    };
    return true;
  }

  /**
   * Điều kiện lọc danh mục nội dung công việc cho một đơn vị.
   *
   * Mẫu báo cáo áp dụng cho đơn vị (theo năm của ngày báo cáo) có chọn bộ nội
   * dung thì chỉ bày nội dung thuộc bộ đó - khối An ninh không thấy dòng của
   * khối Cảnh sát. Mẫu không chọn bộ, hoặc đơn vị chưa có mẫu, thì giữ nguyên
   * hành vi cũ: bày toàn bộ danh mục.
   */
  private async workContentFilterOf(
    departmentId: Types.ObjectId | string | null,
    reportDate: string,
  ): Promise<Record<string, unknown>> {
    const filter: Record<string, unknown> = { isActive: true };
    const year = Number(reportDate.slice(0, 4));
    const resolved = await this.reportTemplatesService.resolveForDepartment(
      departmentId ? String(departmentId) : null,
      Number.isInteger(year) ? year : undefined,
    );
    // Mẫu trả về đã populate bộ - lấy `_id`; chưa populate thì chính là id.
    const setRef = resolved.data.template?.workContentSetId as unknown as
      { _id: Types.ObjectId } | Types.ObjectId | null | undefined;
    const setId =
      (setRef instanceof Types.ObjectId ? setRef : setRef?._id) ??
      (await this.blockSetIdOf(departmentId));
    if (setId) filter.setIds = setId;
    return filter;
  }

  /**
   * Bộ nội dung suy từ KHỐI chứa đơn vị - dùng khi mẫu báo cáo không chỉ định
   * bộ nào (chốt 2026-10-15).
   *
   * Cây đơn vị chỉ có 4 khối dưới tỉnh, mỗi khối đúng một phụ lục: An ninh →
   * PL2, Cảnh sát → PL3, Xây dựng lực lượng → PL4, Xã / Phường / Đặc khu / Đồn
   * → PL5. Suy theo MÃ khối và mã bộ để quản trị khỏi phải khai thêm một chỗ
   * nào - đổi tên khối hay tên bộ không làm gãy. Mẫu báo cáo chọn bộ cụ thể
   * thì mẫu thắng (ngoại lệ cho đơn vị đặc thù).
   */
  private async blockSetIdOf(
    departmentId: Types.ObjectId | string | null,
  ): Promise<Types.ObjectId | null> {
    if (!departmentId || !Types.ObjectId.isValid(String(departmentId))) {
      return null;
    }
    const department = await this.departmentModel
      .findById(departmentId)
      .select('code ancestors');
    if (!department) return null;
    const chain = [...(department.ancestors ?? []), department._id];
    const block = await this.departmentModel
      .findOne({
        _id: { $in: chain },
        code: { $in: Object.keys(BLOCK_CONTENT_SET) },
      })
      .select('code');
    const setCode = block?.code ? BLOCK_CONTENT_SET[block.code] : undefined;
    if (!setCode) return null;
    const set = await this.workContentSetModel
      .findOne({ code: setCode, isActive: true })
      .select('_id');
    return set?._id ?? null;
  }

  // ======================================== báo cáo tổng hợp theo kỳ của đội

  /**
   * Kho nhiệm vụ để tích chọn vào một bản tổng hợp.
   *
   * Chỉ trả việc ĐÃ SẴN SÀNG: đủ trục, đủ nội dung công việc, và không còn ô bắt
   * buộc nào của mẫu bỏ trống. Bày cả việc dở dang thì người lập phải tự đoán
   * dòng nào đủ điều kiện, mà đoán sai là báo cáo trình lên thiếu số.
   *
   * Không phân trang: tích chọn chỉ có nghĩa khi nhìn được cả kỳ một lượt. Chặn
   * bằng trần dòng và báo `truncated` thay vì cắt trang.
   */
  async summaryCandidates(
    userId: string,
    query: TeamReportSummaryCandidatesQueryDto,
  ) {
    const actor = await this.requireActor(userId);
    const { fromDate, toDate } = this.requirePeriod(
      query.fromDate,
      query.toDate,
    );

    /*
      Một nhiệm vụ thuộc về kỳ nếu nó CÒN SỐNG trong kỳ đó: khai trước lúc kỳ
      kết thúc, và chưa đóng hoặc đóng trong kỳ. Đây đúng là luật của bảng ngày,
      chỉ nới từ một ngày thành một khoảng.
    */
    /** Việc có còn sống trong kỳ không - luật của bảng ngày, nới ra một khoảng. */
    const inPeriod = (task: TeamReportTaskDocument) =>
      task.createdDate <= toDate &&
      (task.isOpen || (task.closedDate ?? '') >= fromDate);

    /*
      Phạm vi đơn vị: đội thì đúng đội mình, phòng thì cả các đội bên dưới.

      Phòng cũng phải lập bản trình lên tỉnh, mà việc thì nằm ở các đội - bó
      trong đúng đơn vị của người lập là kho của phòng lúc nào cũng rỗng.
    */
    const scope = await this.scopeDepartmentIds(actor.departmentId);
    /* Giữ nguyên ObjectId của `scope` chứ không dựng lại từ chuỗi gửi lên: bộ
       lọc so chuỗi với ObjectId thì không khớp gì và hỏng lặng lẽ - đúng cái
       bẫy đã gặp với trường đã populate. */
    const wanted = new Set((query.departmentIds ?? []).map((id) => String(id)));
    const picked = wanted.size
      ? scope.filter((id) => wanted.has(String(id)))
      : [];

    const all = query.scope === 'ALL';
    const filter: Record<string, unknown> = {
      departmentId: { $in: picked.length ? picked : scope },
      ...(all
        ? {}
        : {
            createdDate: { $lte: toDate },
            $or: [{ isOpen: true }, { closedDate: { $gte: fromDate } }],
          }),
    };
    /* Cấp trên chỉ thấy việc của đơn vị dưới đã được duyệt - xem
       `selectableTaskFilter`. Nằm trong $and vì điều kiện kỳ đã dùng $or. */
    const and: Record<string, unknown>[] = [
      await this.selectableTaskFilter(actor),
    ];
    if (query.q?.trim()) {
      const like = { $regex: this.likeRegex(query.q) };
      and.push({ $or: [{ name: like }, { product: like }] });
    }
    filter.$and = and;

    const tasks = await this.taskModel
      .find(filter)
      /* Quét cả kho thì việc MỚI phải sống sót qua trần: cắt mất việc vừa khai
         hôm qua để giữ lại việc từ năm ngoái là vô lý. Quét trong kỳ thì gom
         theo trục cho dễ nhìn, vì kỳ đã đủ hẹp. */
      .sort(
        all
          ? { createdDate: -1, axisId: 1, createdAt: -1 }
          : { axisId: 1, workContentId: 1, createdDate: -1, createdAt: 1 },
      )
      .limit(SUMMARY_CANDIDATES_MAX)
      .populate('axisId', 'code name sortOrder')
      .populate('workContentId', 'code name');

    const templates = await this.templatesByAxis([
      ...new Set(tasks.map((task) => this.axisIdOf(task)).filter(Boolean)),
    ]);

    /* Việc đã nằm trong một bản ĐÃ TRÌNH thì đánh dấu, KHÔNG loại bỏ: một việc
       kéo dài cả tháng nằm trong cả bản tuần lẫn bản tháng là chuyện bình
       thường. Người lập cần biết để khỏi trình trùng ngoài ý muốn, chứ không
       phải bị chặn. */
    const sentTaskIds = new Set(
      (
        await this.summaryModel
          .find({
            departmentId: actor.departmentId,
            status: { $ne: 'DRAFT' },
          })
          .select('rows.taskId')
      ).flatMap((summary) =>
        (summary.rows ?? []).map((row) => String(row.taskId)),
      ),
    );

    const ready = tasks.filter((task) =>
      this.isTaskReady(task, templates[this.axisIdOf(task)] ?? null),
    );

    /*
      Bộ lọc đội: ĐÚNG các đội trực thuộc đơn vị của người lập.

      Bày cả nhánh chứ không chỉ các đội có việc trong kho lần này - lọc ra
      trống cũng là một câu trả lời, còn đội biến mất khỏi danh sách thì người
      dùng tưởng mình nhớ nhầm. Giữ thứ tự cây đơn vị, không sắp lại theo bảng
      chữ cái: người dùng quen nhìn các đội theo đúng thứ tự trên sơ đồ phòng.
    */
    const names = await this.departmentNames(scope);
    const children = (await this.childDepartments(actor.departmentId))
      .filter((department) => department.isActive !== false)
      .map((department) => ({
        id: String(department._id),
        name: department.name ?? '',
      }));
    /* Phòng / xã cũng tự nhập việc của mình - đứng đầu bộ lọc, kẻo lọc theo
       đơn vị thì không còn cách nào chỉ xem riêng việc của chính phòng. Đội
       không có đơn vị con nên bộ lọc vẫn rỗng như cũ. */
    const departments = children.length
      ? [
          {
            id: String(actor.departmentId),
            name: names.get(String(actor.departmentId)) ?? '',
          },
          ...children,
        ]
      : children;

    return {
      message: 'OK',
      data: {
        fromDate,
        toDate,
        /** Rỗng với đội (không có đơn vị con), có các đội với phòng. */
        departments,
        tasks: ready.map((task) => ({
          task,
          alreadySent: sentTaskIds.has(String(task._id)),
          inPeriod: inPeriod(task),
          departmentName: names.get(String(task.departmentId ?? '')) ?? '',
        })),
        /** Tổng số việc trong kỳ, kể cả việc chưa sẵn sàng - để nói rõ đã lọc. */
        scanned: tasks.length,
        notReady: tasks.length - ready.length,
        truncated: tasks.length >= SUMMARY_CANDIDATES_MAX,
      },
    };
  }

  /**
   * Cấp trên chọn được để nhận bản tổng hợp.
   *
   * Tự dò trong module này chứ không gọi sang `personal-mission`: hai bản nghiệp
   * vụ phải gỡ rời được, mà một lời gọi chéo là đủ để dính vào nhau.
   *
   * Lấy MỌI cấp trên trong nhánh có quyền duyệt, không dừng ở cấp gần nhất như
   * bản ngày - bản tổng hợp là người lập tự quyết trình cho ai.
   */
  async summaryRecipients(userId: string, q?: string) {
    const actor = await this.requireActor(userId);
    /*
      Luồng quản trị đặt cho BÁO CÁO TỔNG HỢP đi trước: "phòng X trình về đội
      Y phụ trách". Người gửi không khớp luồng nào thì mới rơi về luật mặc
      định bên dưới - mọi cấp trên có quyền duyệt.
    */
    /*
      Luồng có BẢNG ĐƠN VỊ cố định: người trình không chọn ai, chỉ xem bản sẽ
      đi tới đâu với vai gì. Trả `units` để client bày bảng chỉ đọc.
    */
    const units = await this.routing.unitsFor('SUMMARY', userId);
    if (units) {
      return {
        message: 'OK',
        data: {
          people: [] as AdjustmentRecipient[],
          configured: true,
          units,
          finalReviewer: await this.routing.finalReviewerFor('SUMMARY', userId),
        },
      };
    }
    const routed = await this.routing.recipients('SUMMARY', userId, q);
    if (routed) {
      return {
        message: 'OK',
        data: { people: routed, configured: true, units: null },
      };
    }
    const department = await this.departmentModel
      .findById(actor.departmentId)
      .select('ancestors');
    const ancestors = department?.ancestors ?? [];
    if (!ancestors.length) return { message: 'OK', data: { people: [] } };

    const reviewerRoles = await this.roleModel
      .find({ permissions: Permission.TEAM_REPORT_REVIEW, isActive: true })
      .select('code');
    if (!reviewerRoles.length) return { message: 'OK', data: { people: [] } };

    const filter: Record<string, unknown> = {
      isActive: true,
      departmentId: { $in: [...ancestors].reverse() },
      'roleAssignments.roleCode': {
        $in: reviewerRoles.map((role) => role.code),
      },
    };
    if (q?.trim()) {
      const like = { $regex: this.likeRegex(q) };
      filter.$or = [{ fullName: like }, { username: like }];
    }

    const found = await this.userModel
      .find(filter)
      .select('fullName username departmentId')
      // Kèm đơn vị CHA: tài khoản đội thường mang tên đơn vị, bày "tên - đơn
      // vị" là lặp; "tên - đơn vị cha" mới nói được đội thuộc phòng / xã nào.
      .populate({
        path: 'departmentId',
        select: 'code name parentId',
        populate: { path: 'parentId', select: 'name' },
      })
      .sort({ fullName: 1, username: 1 })
      .limit(200);

    return {
      message: 'OK',
      data: {
        people: found.map((user) => {
          const dept = user.departmentId as unknown as {
            _id?: Types.ObjectId;
            name?: string;
            parentId?: { name?: string } | null;
          } | null;
          return {
            id: String(user._id),
            fullName: user.fullName?.trim() || user.username,
            departmentId: dept?._id ? String(dept._id) : null,
            departmentName: dept?.name ?? '',
            parentDepartmentName: dept?.parentId?.name ?? '',
          };
        }),
      },
    };
  }

  /**
   * Xem trước điểm của một TẬP NHIỆM VỤ, chưa lập báo cáo nào.
   *
   * Để người lập cân nhắc trước khi chốt: tích thêm bớt vài việc rồi nhìn tổng
   * điểm đổi theo. Không có nó thì phải lập bản, xem điểm, xoá đi, lập lại.
   *
   * Dùng LẠI đúng `axisScoresOf` của bản đã lập - xem trước mà tính bằng công
   * thức khác thì con số xem trước là con số không có thật.
   */
  async previewSummaryScore(userId: string, dto: PreviewTeamReportSummaryDto) {
    const actor = await this.requireActor(userId);
    const pickedIds = new Set(
      dto.taskIds.map((id) => String(this.requireObjectId(id, 'Nhiệm vụ'))),
    );
    const candidateIds = new Set(
      (dto.candidateIds ?? []).map((id) =>
        String(this.requireObjectId(id, 'Nhiệm vụ')),
      ),
    );
    const allIds = [...new Set([...pickedIds, ...candidateIds])];
    if (!allIds.length) {
      return { message: 'OK', data: { axisScores: [], taskScores: {} } };
    }

    const tasks = await this.taskModel
      .find({
        _id: { $in: allIds.map((id) => new Types.ObjectId(id)) },
        departmentId: {
          $in: await this.scopeDepartmentIds(actor.departmentId),
        },
      })
      .populate('axisId', 'code name');

    const templates = await this.templatesOfRows(
      tasks.map((task) => ({
        formTemplateId: task.formTemplateId,
        formTemplateVersion: task.formTemplateVersion,
      })) as never,
    );
    const catalogs = await this.catalogsForTemplates(Object.values(templates));
    const rowOf = new Map<string, ScoreRow>(
      tasks.map((task) => [
        String(task._id),
        {
          axisId: this.axisIdOf(task) || null,
          formTemplateId: task.formTemplateId,
          formTemplateVersion: task.formTemplateVersion,
          fieldValues: task.fieldValues,
          catalogValues: task.catalogValues,
          reviewValues: task.reviewValues,
          reviewCatalogValues: task.reviewCatalogValues,
        },
      ]),
    );

    const picked = [...pickedIds].filter((id) => rowOf.has(id));
    const axisScores = await this.axisScoresOf(
      picked.map((id) => rowOf.get(id)!),
      templates,
      catalogs,
    );

    /*
      Điểm ĐÃ CHẤM của riêng từng việc, đọc theo đúng công thức trục của nó -
      để người lập thấy việc nào được bao nhiêu mà không phải mở tab phân loại.

      - Trục tính tỉ lệ (1, 3, 4): trung bình các ô tự chấm trên "Điểm" chuẩn
        của việc, vd. tiến độ 25 + chất lượng 12,5 trên chuẩn 25 → 18,75 / 25.
      - Trục cộng dồn (2): tổng các ô điểm của việc, không có mẫu số.

      KHÔNG bày "tích vào thì tổng đổi bao nhiêu": con số đó có lúc âm (việc
      dưới 100% kéo tỉ lệ trục xuống), có lúc 0 (mục đã chạm trần) - đọc lên
      thành "tích vào bị trừ điểm", người dùng không hiểu được.
    */
    const axisIds = [
      ...new Set(
        [...rowOf.values()]
          .map((row) => (row.axisId ? String(row.axisId) : ''))
          .filter(Boolean),
      ),
    ];
    const axes = new Map(
      (await this.axesOf(axisIds)).map((axis) => [String(axis._id), axis]),
    );
    const taskScores: Record<string, { score: number; max: number | null }> =
      {};
    for (const id of candidateIds) {
      const row = rowOf.get(id);
      const axis = row?.axisId ? axes.get(String(row.axisId)) : undefined;
      if (!row || !axis) continue;
      const formula = this.axisScoreOf(
        axis,
        [row],
        templates,
        catalogs,
      ).formula;
      if (!formula) continue;
      const parts = formula.parts.map((part) => part.total);
      // Chưa ô điểm nào có số thì là "chưa chấm", không phải 0 điểm.
      if (parts.every((total) => total === null)) continue;
      const sum = parts.reduce<number>((acc, total) => acc + (total ?? 0), 0);
      if (formula.mode === 'sum') {
        taskScores[id] = { score: sum, max: null };
        continue;
      }
      const base = formula.base?.total ?? null;
      if (!base) continue;
      taskScores[id] = { score: sum / parts.length, max: base };
    }

    return { message: 'OK', data: { axisScores, taskScores } };
  }

  /**
   * Các kỳ đánh giá tháng để chọn khi lập báo cáo tháng: kỳ đang chạy và 5 kỳ
   * trước, mới nhất trước, kèm báo cáo tháng gần nhất của đơn vị cho từng kỳ.
   *
   * Server dựng danh sách chứ không để client tự tính: luật kỳ 15 → 14 phải
   * có đúng một chỗ, và client cần biết kỳ nào đã trình để cảnh báo.
   */
  async summaryMonthPeriods(userId: string) {
    const actor = await this.requireActor(userId);
    const today = serverDateYmd();
    const current = periodStartOf(today);
    const periods = Array.from({ length: 6 }, (_, index) => {
      const fromDate = shiftMonthYmd(current, -index);
      const toDate = shiftYmd(shiftMonthYmd(fromDate, 1), -1);
      return { fromDate, toDate };
    });

    const summaries = await this.summaryModel
      .find({
        departmentId: actor.departmentId,
        period: 'MONTH',
        fromDate: { $in: periods.map((item) => item.fromDate) },
      })
      .select('title status fromDate toDate sentAt createdAt')
      .sort({ createdAt: -1 });

    /* Số việc còn sống trong từng kỳ (luật của kho chọn nhiệm vụ) - kỳ rỗng
       thì không có gì để trình, không đáng cảnh báo "chưa trình". */
    const scope = await this.scopeDepartmentIds(actor.departmentId);
    const taskCounts = await Promise.all(
      periods.map((item) =>
        this.taskModel.countDocuments({
          departmentId: { $in: scope },
          createdDate: { $lte: item.toDate },
          $or: [{ isOpen: true }, { closedDate: { $gte: item.fromDate } }],
        }),
      ),
    );

    return {
      message: 'OK',
      data: periods.map((item, index) => {
        const [y, m] = item.toDate.split('-');
        const mine = summaries.filter(
          (summary) =>
            summary.fromDate === item.fromDate &&
            summary.toDate === item.toDate,
        );
        /* Bản "đứng" cho kỳ: ưu tiên bản đã đi (chờ / đã duyệt), không có mới
           tới bản bị trả, cuối cùng là nháp. */
        const rank = { APPROVED: 0, PENDING: 1, RETURNED: 2, DRAFT: 3 };
        const best = [...mine].sort(
          (a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9),
        )[0];
        return {
          ...item,
          label: `Kỳ tháng ${m}/${y}`,
          current: item.fromDate === current,
          /** Đã kết thúc - tới hạn lập báo cáo. */
          ended: item.toDate < today,
          taskCount: taskCounts[index],
          summaryCount: mine.length,
          latest: best
            ? {
                id: String(best._id),
                title: best.title,
                status: best.status,
              }
            : null,
        };
      }),
    };
  }

  /** Lập một bản tổng hợp ở trạng thái nháp - chưa đi đâu cả. */
  async createSummary(userId: string, dto: CreateTeamReportSummaryDto) {
    const actor = await this.requireActor(userId);
    this.assertCanCompose(actor);
    /*
      Đơn vị đứng ĐẦU cây thì không lập bản tổng hợp.

      Bản tổng hợp sinh ra để trình lên trên; ở gốc cây không còn ai để trình,
      lập xong chỉ nằm đó mãi ở dạng nháp. Xét theo CÂY ĐƠN VỊ chứ không theo
      việc có tài khoản cấp trên nào đang hoạt động hay không - hệ thống mới cài
      chưa kịp tạo tài khoản tỉnh thì các phòng vẫn phải soạn bản được.
    */
    const home = await this.departmentModel
      .findById(actor.departmentId)
      .select('ancestors');
    if (!home?.ancestors?.length) {
      throw new BadRequestException(
        'Đơn vị bạn đứng đầu chuỗi báo cáo nên không có cấp trên để trình. ' +
          'Bản tổng hợp do các đơn vị cấp dưới lập rồi trình lên.',
      );
    }
    const { fromDate, toDate } = this.requirePeriod(dto.fromDate, dto.toDate);
    /* Báo cáo THÁNG phải đúng một kỳ đánh giá 15 → 14: bảng thẩm định và luật
       khép kỳ nhập bù đều dựa vào đó, lệch một ngày là lọt hoặc khoá nhầm. */
    if (
      dto.period === 'MONTH' &&
      (fromDate !== periodStartOf(fromDate) ||
        toDate !== shiftYmd(shiftMonthYmd(fromDate, 1), -1))
    ) {
      throw new BadRequestException(
        'Báo cáo tháng phải đúng một kỳ đánh giá: từ ngày 15 tháng trước đến hết ngày 14 tháng này.',
      );
    }
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Tên báo cáo là bắt buộc.');

    const ids = [...new Set(dto.taskIds)].map((id) =>
      this.requireObjectId(id, 'Nhiệm vụ'),
    );
    const tasks = await this.taskModel
      .find({
        _id: { $in: ids },
        departmentId: {
          $in: await this.scopeDepartmentIds(actor.departmentId),
        },
      })
      .populate('axisId', 'code name')
      .populate('workContentId', 'code name');

    /* Đếm lại thay vì tin danh sách gửi lên: id lạ hoặc id ngoài nhánh của mình
       lọt vào thì báo cáo thiếu dòng mà không ai biết. */
    if (tasks.length !== ids.length) {
      throw new BadRequestException(
        'Một số nhiệm vụ không thuộc phạm vi đơn vị bạn hoặc không còn tồn tại.',
      );
    }
    await this.assertSelectableTasks(actor, ids);

    const templates = await this.templatesByAxis([
      ...new Set(tasks.map((task) => this.axisIdOf(task)).filter(Boolean)),
    ]);
    const notReady = tasks.filter(
      (task) => !this.isTaskReady(task, templates[this.axisIdOf(task)] ?? null),
    );
    if (notReady.length) {
      throw new BadRequestException(
        `Còn ${notReady.length} nhiệm vụ chưa sẵn sàng: ${notReady
          .map((task) => task.name)
          .slice(0, 3)
          .join(', ')}.`,
      );
    }

    const names = await this.departmentNames(
      tasks.map((task) => task.departmentId),
    );
    const summary = await this.summaryModel.create({
      departmentId: actor.departmentId,
      title,
      period: dto.period as TeamReportPeriod,
      fromDate,
      toDate,
      rows: tasks.map((task) =>
        this.snapshotOf(task, closedBy(task, toDate), names),
      ),
      status: 'DRAFT' as const,
      note: dto.note?.trim() ?? '',
    });

    return {
      message: `Đã lập báo cáo với ${tasks.length} nhiệm vụ.`,
      data: summary,
    };
  }

  /**
   * Trình bản tổng hợp lên cấp trên đã chọn.
   *
   * Chụp LẠI nhiệm vụ ngay lúc trình chứ không dùng bản chụp lúc lập: từ lúc lập
   * tới lúc trình đội vẫn chấm tiếp, trình đi con số của mấy hôm trước thì cấp
   * trên duyệt một thứ không còn đúng.
   */
  async sendSummary(userId: string, id: string, dto: SendTeamReportSummaryDto) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireOwnSummary(actor, id);

    if (summary.status !== 'DRAFT' && summary.status !== 'RETURNED') {
      throw new BadRequestException('Báo cáo này đã trình rồi.');
    }

    const { recipient, participants, final } = await this.resolveSummaryTargets(
      actor,
      dto.recipientId,
    );

    const tasks = await this.taskModel
      .find({
        _id: { $in: summary.rows.map((row) => row.taskId) },
        departmentId: {
          $in: await this.scopeDepartmentIds(actor.departmentId),
        },
      })
      .populate('axisId', 'code name')
      .populate('workContentId', 'code name');
    if (!tasks.length) {
      throw new BadRequestException('Báo cáo không còn nhiệm vụ nào để trình.');
    }
    /* Chặn việc của đơn vị dưới chưa được duyệt lọt lên - TRỪ việc đã nằm sẵn
       trong chính bản này.

       Từ 2026-10-19, bản con có việc đã được cấp trên gom (kể cả bản nháp / bị
       trả lại) thì không trả lại được nữa, và rút về chỉ làm được với bản chưa
       duyệt. Nên một việc đã nằm trong bản này thì bản con của nó KHÔNG thể rời
       khỏi trạng thái đã duyệt theo đường thường - còn gặp trường hợp đó chỉ là
       dữ liệu cũ (bản con bị trả trước khi có luật), chặn thì bản cha kẹt hẳn,
       không trình lại được. Việc THÊM MỚI vẫn bị chặn như cũ - chặn ngay lúc
       thêm (tạo bản / sửa danh sách nhiệm vụ), nên tới đây mọi dòng đều đã
       qua kiểm. */
    const alreadyIn = new Set(summary.rows.map((row) => String(row.taskId)));
    await this.assertSelectableTasks(
      actor,
      tasks
        .map((task) => task._id)
        .filter((taskId) => !alreadyIn.has(String(taskId))),
    );

    const names = await this.departmentNames(
      tasks.map((task) => task.departmentId),
    );
    summary.rows = tasks.map((task) =>
      this.snapshotOf(task, closedBy(task, summary.toDate), names),
    );
    summary.status = 'PENDING';
    summary.recipientId = recipient.id;
    summary.recipientName = recipient.name;
    summary.recipientDepartmentId = recipient.departmentId;
    // Duyệt 2 cấp (nếu luồng có duyệt cuối) - trình lại thì đi lại từ cấp 1.
    resetStages(summary, final);
    /* Trình lại sau khi bị trả: chụp lại bảng đơn vị theo cấu hình HIỆN TẠI và
       xoá ý kiến cũ - ý kiến lần trước nói về một bản số liệu đã khác; câu cũ
       vẫn còn trong nhật ký sửa. */
    summary.participants = participants;
    summary.markModified('participants');
    summary.sentById = actor.id;
    summary.sentByName = actor.name;
    summary.sentAt = new Date();
    // Mốc xét đúng hạn - chỉ ghi lần đầu, trình lại sau khi bị trả không đổi.
    if (!summary.firstSentAt) summary.firstSentAt = summary.sentAt;
    summary.returnReason = '';
    if (dto.note?.trim()) summary.note = dto.note.trim();
    // Bảng A chụp cùng lúc với nhiệm vụ - cấp trên duyệt đúng bảng đội vừa thấy.
    summary.criteria = await this.criteriaService.periodSnapshot(
      actor.departmentId,
      summary.fromDate,
      summary.toDate,
    );
    summary.markModified('criteria');
    // Tổng điểm KPI tập thể = điểm bảng A + điểm bảng B của bản chụp vừa trình.
    const templates = await this.templatesOfRows(summary.rows);
    const axisScores = await this.axisScoresOf(
      summary.rows,
      templates,
      await this.catalogsForTemplates(Object.values(templates)),
    );
    const sumOf = (pick: (axis: (typeof axisScores)[number]) => number) =>
      axisScores.reduce((sum, axis) => sum + pick(axis), 0);
    const round = (value: number) => Math.round(value * 100) / 100;
    summary.conclusion = {
      totalScore: round(
        sumOf((axis) => axis.convertedScore ?? 0) +
          (summary.criteria.total ?? 0),
      ),
      maxScore: round(sumOf((axis) => axis.maxScore) + summary.criteria.max),
      proposedRating: dto.conclusion.proposedRating,
      compilerName: dto.conclusion.compilerName.trim(),
      compilerPhone: dto.conclusion.compilerPhone.trim(),
      leaderName: dto.conclusion.leaderName.trim(),
    };
    const listOf = (role: 'COORDINATE' | 'INFORM') =>
      participants
        .filter((item) => item.role === role)
        .map((item) => item.departmentName)
        .join(', ');
    const extra = [
      listOf('COORDINATE') ? `phối hợp: ${listOf('COORDINATE')}` : '',
      listOf('INFORM') ? `nhận để biết: ${listOf('INFORM')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    this.appendEdit(
      summary,
      actor,
      'Trạng thái',
      'nháp',
      extra
        ? `đã trình ${recipient.name} (chủ trì); ${extra}`
        : `đã trình ${recipient.name}`,
      '',
    );
    await summary.save();
    await this.notifier.sent(
      await this.summarySubject(summary),
      {
        handlerId: summary.recipientId,
        participants: summary.participants,
        detail: `${summary.rows.length} nhiệm vụ · tự chấm ${summary.conclusion.totalScore}/${summary.conclusion.maxScore}`,
      },
      actor.id,
    );

    return {
      message: `Đã trình báo cáo lên ${recipient.name}${
        participants.length
          ? `, kèm ${participants.length} đơn vị phối hợp / nhận để biết`
          : ''
      }.`,
      data: summary,
    };
  }

  /**
   * Rút bản đã trình về nháp.
   *
   * Lúc chờ duyệt, nhiệm vụ trong bản bị khoá với cấp nhập. Bản tháng nằm chờ
   * cả tuần là cả tuần đội không cập nhật được tiến độ - phải có đường tự gỡ,
   * không thì cách duy nhất là gọi điện xin cấp trên trả lại.
   *
   * Chỉ rút được khi cấp trên CHƯA ĐỤNG gì: chưa chấm lại, chưa duyệt cấp 1,
   * phối hợp chưa gửi ý kiến. Đã đụng thì rút về là xoá ngang công của họ -
   * lúc đó phải để cấp trên trả lại.
   */
  async recallSummary(userId: string, id: string) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireOwnSummary(actor, id);

    if (summary.status !== 'PENDING') {
      throw new BadRequestException('Chỉ rút được bản đang chờ duyệt.');
    }
    if (!this.canRecall(summary)) {
      throw new BadRequestException(
        'Cấp trên đã chấm, duyệt hoặc góp ý bản này nên không rút về được - ' +
          'đề nghị cấp trên trả lại.',
      );
    }

    const sentTo = summary.recipientName;
    summary.status = 'DRAFT';
    summary.stage = 'FIRST';
    summary.firstApproval = null;
    /* Rút ngay sau lần trình ĐẦU thì coi như chưa trình. Rút một lần trình lại
       (sau khi bị trả) thì giữ mốc lần đầu - đơn vị đã nộp từ trước rồi. */
    if (
      summary.firstSentAt &&
      summary.sentAt &&
      summary.firstSentAt.getTime() === summary.sentAt.getTime()
    ) {
      summary.firstSentAt = null;
    }
    summary.sentAt = null;
    // Phối hợp / nhận để biết cũng rút theo: hộp đến của họ chỉ bày bản đã trình.
    this.appendEdit(
      summary,
      actor,
      'Trạng thái',
      `đã trình ${sentTo}`,
      'nháp',
      'Đơn vị lập rút về',
    );
    await summary.save();

    return { message: 'Đã rút báo cáo về nháp.', data: summary };
  }

  /**
   * Bản đang chờ duyệt mà cấp trên chưa đụng gì - rút về được.
   *
   * "Đụng" = có dòng nhật ký SAU lúc trình của một tài khoản khác tài khoản đã
   * trình (chấm lại, ý kiến phối hợp...) hoặc đã có lượt duyệt cấp 1. So theo
   * tài khoản chứ không theo đơn vị: tài khoản duyệt có thể cùng đơn vị lập.
   */
  private canRecall(summary: TeamReportSummaryDocument) {
    if (summary.status !== 'PENDING') return false;
    if (summary.stage !== 'FIRST' || summary.firstApproval) return false;
    const sentAt = summary.sentAt?.getTime() ?? 0;
    const sender = String(summary.sentById ?? '');
    return !(summary.edits ?? []).some(
      (edit) =>
        new Date(edit.at).getTime() >= sentAt &&
        String(edit.byId ?? '') !== sender,
    );
  }

  /** Danh sách bản tổng hợp đội đã lập. */
  async listSummaries(userId: string, query: TeamReportSummaryListQueryDto) {
    const actor = await this.requireActor(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const base: Record<string, unknown> = {
      departmentId: actor.departmentId,
    };
    /* Tìm ở SERVER: tìm trên trang đang xem thì bản nằm trang sau báo "không
       khớp" dù vẫn còn đó - người dùng tưởng báo cáo đã mất. */
    if (query.q?.trim()) {
      base.title = { $regex: this.likeRegex(query.q) };
    }
    // Lọc loại báo cáo nằm trong `base`: số đếm theo trạng thái là của loại đang xem.
    if (query.period) base.period = query.period;
    const filter = query.status ? { ...base, status: query.status } : base;

    const [rows, total, byStatus] = await Promise.all([
      this.summaryModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      this.summaryModel.countDocuments(filter),
      /* Đếm theo trạng thái trên CÙNG từ khoá, bỏ qua bộ lọc trạng thái - để dải
         lọc hiện "Trả lại (2)" ngay cả khi đang đứng ở "Tất cả". */
      this.summaryModel.aggregate<{ _id: string; count: number }>([
        { $match: base },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    return {
      ...buildPaginatedResponse(rows, total, page, limit, 'OK'),
      statusCounts: Object.fromEntries(
        byStatus.map((item) => [item._id, item.count]),
      ) as Record<string, number>,
    };
  }

  /**
   * Hộp đến bản tổng hợp của cấp trên.
   *
   * Lọc theo ĐƠN VỊ nhận chứ không theo đúng người được chọn: cả phòng dùng
   * chung tài khoản, mà kể cả khi không thì trưởng phòng đi vắng vẫn phải có
   * người mở ra duyệt. Lọc theo cá nhân là báo cáo kẹt trong một tài khoản.
   * Tên người được trình đích danh vẫn lưu ở `recipientName` để biết ai được
   * nhắm tới.
   */
  async summaryInbox(userId: string, query: TeamReportSummaryListQueryDto) {
    const actor = await this.requireActor(userId);
    await this.assertCanReceiveSummary(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    /* CHỈ bản gán đích danh cho tài khoản này - đơn vị tách người gửi và
       người duyệt, cùng đơn vị mà không được gán thì không thấy. */
    // Duyệt 2 cấp: "Chờ duyệt" là bản đang ở bước của tôi - xem team-report.stages.
    const filter: Record<string, unknown> = leadInboxFilter(
      actor.id,
      query.status,
    );
    // Lọc ở SERVER: hộp đến của phòng / tỉnh nhận từ hàng chục đơn vị, lọc
    // trên trang đang xem là bỏ sót những bản nằm trang sau.
    if (query.departmentId) {
      filter.departmentId = this.requireObjectId(query.departmentId, 'Đơn vị');
    }
    if (query.period) filter.period = query.period;
    if (query.fromDate && isYmd(query.fromDate)) {
      filter.toDate = { $gte: query.fromDate };
    }
    if (query.toDate && isYmd(query.toDate)) {
      filter.fromDate = { $lte: query.toDate };
    }
    if (query.q?.trim()) {
      filter.title = { $regex: this.likeRegex(query.q) };
    }

    const [rows, total] = await Promise.all([
      this.summaryModel
        .find(filter)
        .sort({ sentAt: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('departmentId', 'code name'),
      this.summaryModel.countDocuments(filter),
    ]);
    await relabelPopulated(this.departmentModel, rows);

    return {
      ...buildPaginatedResponse(rows, total, page, limit, 'OK'),
      counts: await this.summaryInboxCounts(actor, query, 'LEAD'),
    };
  }

  /** Các đơn vị từng trình bản tổng hợp tới đơn vị tôi - cho ô lọc hộp đến. */
  async summaryInboxSenders(userId: string) {
    const actor = await this.requireActor(userId);
    const ids = await this.summaryModel.distinct(
      'departmentId',
      leadInboxFilter(actor.id),
    );
    const departments = await this.departmentModel
      .find({ _id: { $in: ids } })
      .select('code name sortOrder')
      .sort({ sortOrder: 1, name: 1 });
    const labels = await departmentLabels(this.departmentModel, ids);
    return {
      message: 'OK',
      data: departments.map((d) => ({
        id: String(d._id),
        code: d.code,
        name: labels.get(String(d._id)) ?? d.name,
      })),
    };
  }

  /**
   * Người này có được mở hộp đến BÁO CÁO TỔNG HỢP không: có quyền duyệt, hoặc
   * nằm trong vế "gửi cho ai" của một luồng tổng hợp, hoặc đã có bản trình
   * tới đơn vị mình. Route không gác mã quyền vì luồng có thể trỏ tới tài
   * khoản đội.
   */
  async canReceiveSummary(userId: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(userId)) return false;
    const user = await this.userModel
      .findById(userId)
      .select('roleAssignments departmentId');
    if (!user) return false;
    const codes = (user.roleAssignments ?? []).map((a) => a.roleCode);
    const reviewer = await this.roleModel.exists({
      code: { $in: codes },
      permissions: Permission.TEAM_REPORT_REVIEW,
      isActive: true,
    });
    if (reviewer) return true;
    if (await this.routing.isListedRecipient('SUMMARY', userId)) return true;
    if (!user.departmentId) return false;
    const addressed = await this.summaryModel.exists({
      $or: [
        { recipientId: user._id },
        { finalRecipientId: user._id },
        { 'participants.userId': user._id },
      ],
      status: { $ne: 'DRAFT' },
    });
    return Boolean(addressed);
  }

  private async assertCanReceiveSummary(userId: string) {
    if (!(await this.canReceiveSummary(userId))) {
      throw new ForbiddenException(
        'Chưa có báo cáo nào trình tới đơn vị bạn, và bạn không có quyền duyệt báo cáo.',
      );
    }
  }

  /** Đội lập đọc được bản của mình; cấp trên đọc được bản trình tới đơn vị mình. */
  async summaryDetail(userId: string, id: string) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireVisibleSummary(actor, id);
    const viewerRole = this.summaryRoleOf(summary, actor);
    // Phối hợp / nhận để biết mở ra lần đầu thì ghi "đã xem" - đội gửi cần
    // biết các nơi đã đọc chưa, không thì không biết có nên nhắc.
    if (viewerRole === 'COORDINATOR' || viewerRole === 'INFORMED') {
      const mine = this.participantOf(summary, actor);
      if (mine && !mine.seenAt) {
        mine.seenAt = new Date();
        summary.markModified('participants');
        await summary.save();
      }
    }
    const templates = await this.templatesOfRows(summary.rows);
    const catalogs = await this.catalogsForTemplates(Object.values(templates));
    const axisScores = await this.axisScoresOf(
      summary.rows,
      templates,
      catalogs,
    );
    /*
      Tên đơn vị lập trả RIÊNG, không populate vào `summary.departmentId`.

      Populate rồi thì trường đó thành tài liệu chứ không còn là ObjectId, mà
      chỗ khác vẫn đem nó đi so và đi lọc - đúng cái bẫy đã làm hỏng vài chỗ
      trước đây. Người duyệt cần biết đang đọc bản của ai, nên phải có tên.
    */
    const [names, levelCode] = await Promise.all([
      departmentLabels(this.departmentModel, [summary.departmentId]),
      // Cấp của đơn vị lập - bản in gọi đơn vị con là "Đội" (phòng) hay "Tổ" (xã).
      departmentLevelCode(this.departmentModel, summary.departmentId),
    ]);
    return {
      message: 'OK',
      data: {
        summary:
          viewerRole === 'INFORMED' ? this.withoutOpinions(summary) : summary,
        department: {
          id: String(summary.departmentId),
          name: names.get(String(summary.departmentId)) ?? '',
          levelCode,
        },
        /** Vai của người xem: client dựa vào đây để khoá chấm / duyệt. */
        viewerRole,
        /** Đúng người đang cầm bản (duyệt 2 cấp) - mới hiện nút duyệt / sửa. */
        canDecide: isHandler(summary, actor.id),
        /** Duyệt cuối được chọn trả về người duyệt cấp 1 thay vì đơn vị lập. */
        canReturnToPrevious:
          (isHandler(summary, actor.id) || isClosingApprover(summary, actor.id)) &&
          canReturnToPrevious(summary),
        returnedToFirst: summary.returnedToFirst ?? null,
        /** Người đã chốt bản - trả lại được cả khi đã duyệt. */
        canReturnApproved: isClosingApprover(summary, actor.id),
        /** Đơn vị lập rút về được - cấp trên chưa đụng gì. */
        canRecall: viewerRole === 'OWNER' && this.canRecall(summary),
        templates,
        catalogs,
        axisScores,
        criteria: await this.criteriaOfSummary(summary),
      },
    };
  }

  /**
   * Bảng A bày kèm bản tổng hợp.
   *
   * Bản đã trình đọc ĐÚNG bản chụp - cấp trên phải thấy số đã trình chứ không
   * phải số đội sửa sau đó. Bản nháp / bị trả lại thì đội còn chấm tiếp được,
   * đọc bảng sống để người lập thấy con số sẽ đi lên khi trình.
   */
  private async criteriaOfSummary(
    summary: TeamReportSummaryDocument,
  ): Promise<TeamReportSummaryCriteria | null> {
    const live = summary.status === 'DRAFT' || summary.status === 'RETURNED';
    // Bản trình trước khi bảng A vào tổng điểm: không có bản chụp và tổng điểm
    // đã chốt chỉ gồm bảng B - trả null để màn hình giữ đúng con số cũ.
    if (!live) return summary.criteria ?? null;
    return this.criteriaService.periodSnapshot(
      summary.departmentId,
      summary.fromDate,
      summary.toDate,
    );
  }

  /**
   * Hộp đến "Phối hợp" hoặc "Nhận để biết": bản tổng hợp có đơn vị tôi ở đúng
   * vai đó. Lọc theo ĐƠN VỊ như hộp đến chủ trì.
   */
  async summaryParticipantInbox(
    userId: string,
    role: 'COORDINATE' | 'INFORM',
    query: TeamReportSummaryListQueryDto,
  ) {
    const actor = await this.requireActor(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const filter: Record<string, unknown> = {
      participants: {
        $elemMatch: { userId: actor.id, role },
      },
      status: { $ne: 'DRAFT' },
    };
    if (query.status) filter.status = query.status;
    if (query.departmentId) {
      filter.departmentId = this.requireObjectId(query.departmentId, 'Đơn vị');
    }
    if (query.period) filter.period = query.period;
    if (query.fromDate && isYmd(query.fromDate)) {
      filter.toDate = { $gte: query.fromDate };
    }
    if (query.toDate && isYmd(query.toDate)) {
      filter.fromDate = { $lte: query.toDate };
    }
    if (query.q?.trim()) {
      filter.title = { $regex: this.likeRegex(query.q) };
    }

    const [rows, total] = await Promise.all([
      this.summaryModel
        .find(filter)
        .sort({ sentAt: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('departmentId', 'code name'),
      this.summaryModel.countDocuments(filter),
    ]);
    await relabelPopulated(this.departmentModel, rows);

    // Hộp "nhận để biết" không được thấy ý kiến phối hợp, kể cả ở danh sách.
    const data: object[] =
      role === 'INFORM' ? rows.map((row) => this.withoutOpinions(row)) : rows;
    return {
      ...buildPaginatedResponse(data, total, page, limit, 'OK'),
      counts: await this.summaryInboxCounts(actor, query, role),
    };
  }

  /**
   * Số đếm cho huy hiệu đỏ trên các tab hộp đến bản tổng hợp.
   *
   * - `boxes` = VIỆC ĐANG CHỜ TÔI ở mỗi hộp, không theo bộ lọc: chủ trì - bản
   *   chờ tôi duyệt; phối hợp - bản còn chờ duyệt mà tôi chưa gửi ý kiến;
   *   nhận để biết - bản tôi chưa mở.
   * - `statuses` = số bản theo trạng thái trong hộp đang xem, THEO đúng bộ lọc
   *   đang chọn (đơn vị, loại, kỳ, tên) - để số trên tab khớp danh sách bấm ra.
   */
  private async summaryInboxCounts(
    actor: Actor,
    query: TeamReportSummaryListQueryDto,
    box: 'LEAD' | 'COORDINATE' | 'INFORM',
  ) {
    const extra: Record<string, unknown> = {};
    if (query.departmentId && Types.ObjectId.isValid(query.departmentId)) {
      extra.departmentId = new Types.ObjectId(query.departmentId);
    }
    if (query.period) extra.period = query.period;
    if (query.fromDate && isYmd(query.fromDate)) {
      extra.toDate = { $gte: query.fromDate };
    }
    if (query.toDate && isYmd(query.toDate)) {
      extra.fromDate = { $lte: query.toDate };
    }
    if (query.q?.trim()) extra.title = { $regex: this.likeRegex(query.q) };

    const inBox = (status?: string): Record<string, unknown> =>
      box === 'LEAD'
        ? { ...leadInboxFilter(actor.id, status), ...extra }
        : {
            participants: { $elemMatch: { userId: actor.id, role: box } },
            status: status ? status : { $ne: 'DRAFT' },
            ...extra,
          };
    const count = (where: Record<string, unknown>) =>
      this.summaryModel.countDocuments(where);

    const [lead, coordinate, inform, pending, approved, returned, all] =
      await Promise.all([
        count(leadInboxFilter(actor.id, 'PENDING')),
        count({
          participants: {
            $elemMatch: {
              userId: actor.id,
              role: 'COORDINATE',
              comment: { $in: ['', null] },
            },
          },
          status: 'PENDING',
        }),
        count({
          participants: {
            $elemMatch: { userId: actor.id, role: 'INFORM', seenAt: null },
          },
          status: { $ne: 'DRAFT' },
        }),
        count(inBox('PENDING')),
        count(inBox('APPROVED')),
        count(inBox('RETURNED')),
        count(inBox()),
      ]);
    return {
      boxes: { LEAD: lead, COORDINATE: coordinate, INFORM: inform },
      statuses: {
        PENDING: pending,
        APPROVED: approved,
        RETURNED: returned,
        ALL: all,
      },
    };
  }

  /**
   * Đơn vị PHỐI HỢP gửi ý kiến cho đơn vị chủ trì.
   *
   * Mỗi đơn vị một ô ý kiến, gửi lại là sửa chính ô đó - chủ trì đọc một câu
   * chốt của mỗi nơi, không phải dò một chuỗi hội thoại. Chỉ gửi được khi bản
   * còn chờ duyệt: đã quyết rồi thì ý kiến không còn ai để đọc mà làm theo.
   */
  async commentSummary(
    userId: string,
    id: string,
    dto: CommentTeamReportSummaryDto,
  ) {
    const actor = await this.requireActor(userId);
    const summary = await this.summaryModel.findById(
      this.requireObjectId(id, 'Báo cáo'),
    );
    if (!summary) throw new NotFoundException('Không tìm thấy báo cáo.');
    if (this.summaryRoleOf(summary, actor) !== 'COORDINATOR') {
      throw new ForbiddenException(
        'Chỉ đơn vị phối hợp mới gửi được ý kiến cho bản này.',
      );
    }
    if (summary.status !== 'PENDING') {
      throw new BadRequestException(
        'Báo cáo đã được chủ trì xử lý - không gửi ý kiến được nữa.',
      );
    }
    const comment = dto.comment.trim();
    const mine = this.participantOf(summary, actor)!;
    const before = mine.comment;
    mine.comment = comment;
    mine.commentedByName = comment ? actor.name : '';
    mine.commentedAt = comment ? new Date() : null;
    mine.seenAt = mine.seenAt ?? new Date();
    summary.markModified('participants');
    this.appendEdit(
      summary,
      actor,
      `${OPINION_FIELD} (${mine.departmentName})`,
      before,
      comment,
      '',
    );
    await summary.save();
    if (comment !== before) {
      await this.notifier.commented(
        await this.summarySubject(summary),
        handlerIdOf(summary),
        { departmentName: mine.departmentName, comment },
        actor.id,
      );
    }
    return {
      message: comment ? 'Đã gửi ý kiến cho đơn vị chủ trì.' : 'Đã xoá ý kiến.',
      data: summary,
    };
  }

  /**
   * Tên bản + đơn vị lập để ghi vào thông báo. Dùng ĐÚNG tiêu đề của bản
   * (VD "Báo cáo tổng hợp 15/09/2026 - 14/10/2026") - người nhận phải nhận ra
   * ngay bản mình thấy trong hộp duyệt, không phải một cái tên tự đặt khác.
   *
   * Bản của phòng / xã (có đơn vị con) mở về màn "Tạo báo cáo của đơn vị",
   * bản của đội mở về "Tạo báo cáo" - hai màn khác route.
   */
  private async summarySubject(summary: TeamReportSummaryDocument) {
    const [names, hasChildren] = await Promise.all([
      this.departmentNames([summary.departmentId]),
      this.departmentModel.exists({ ancestors: summary.departmentId }),
    ]);
    return {
      flow: 'SUMMARY' as const,
      label: summary.title?.trim() || 'Báo cáo tổng hợp',
      fromName: names.get(String(summary.departmentId)) ?? 'Đơn vị',
      ownHref: hasChildren ? '/team-report/summary/unit' : undefined,
    };
  }

  /** Cấp trên duyệt hoặc trả lại một bản tổng hợp. */
  async decideSummary(userId: string, id: string, dto: DecideTeamReportDayDto) {
    const actor = await this.requireActor(userId);
    await this.assertCanReceiveSummary(userId);
    const summary = await this.summaryModel.findById(
      this.requireObjectId(id, 'Báo cáo'),
    );
    if (!summary) throw new NotFoundException('Không tìm thấy báo cáo.');
    if (summary.status === 'DRAFT') {
      throw new BadRequestException('Báo cáo này chưa được trình lên.');
    }
    /*
      Đã duyệt rồi vẫn TRẢ LẠI được - duyệt xong mới phát hiện sai số / thiếu
      việc là chuyện có thật, mà trước đây đường duy nhất là đơn vị lập bản mới
      trong khi bản sai vẫn nằm đó "đã duyệt". Chỉ người CHỐT bản (duyệt cuối nếu
      là bản 2 cấp) mới trả được, và chỉ trả chứ không duyệt lại.

      Trả về là mọi khoá theo bản này tự nhả (trục / nội dung của các việc, bảng
      A của kỳ, gợi ý điểm bảng thẩm định - đều chỉ xét bản chờ / đã duyệt).
      Đơn vị trình lại thì đi lại từ cấp 1 như mọi lần trả.
    */
    if (summary.status === 'APPROVED') {
      if (dto.decision !== 'RETURN') {
        throw new BadRequestException('Báo cáo đã được duyệt.');
      }
      if (!isClosingApprover(summary, actor.id)) {
        throw new ForbiddenException(
          'Chỉ người đã duyệt chốt bản này mới trả lại được.',
        );
      }
      /* Việc đã được cấp trên gom vào BẤT KỲ bản tổng hợp nào của họ - kể cả
         nháp hay bị trả lại - thì không trả về được nữa (user chốt 2026-10-19,
         thay luật cũ chỉ chặn bản chờ / đã duyệt). Trả về là bản cấp trên kẹt
         những việc không còn được tính, tới lúc trình mới vỡ ra. Muốn đội sửa
         thì cấp trên bỏ các việc đó khỏi bản của mình trước.

         CHỈ xét bản của đơn vị CẤP TRÊN (`ancestors`). Bản của đơn vị CẤP DƯỚI
         cũng chứa đúng các việc này - chính là nguồn bản này gom lên (xã gom
         việc của tổ) - xét cả chúng là bản xã / phòng nào có gom việc của
         tổ / đội đều không trả lại được. */
      const owner = await this.departmentModel
        .findById(summary.departmentId)
        .select('ancestors');
      const ancestorIds = (owner?.ancestors ?? []) as Types.ObjectId[];
      const upper = ancestorIds.length
        ? await this.summaryModel
            .findOne({
              _id: { $ne: summary._id },
              departmentId: { $in: ancestorIds },
              'rows.taskId': { $in: summary.rows.map((row) => row.taskId) },
            })
            .select('title status')
        : null;
      if (upper) {
        const state =
          upper.status === 'APPROVED'
            ? 'đã được duyệt'
            : upper.status === 'PENDING'
              ? 'đang chờ duyệt'
              : upper.status === 'RETURNED'
                ? 'đang bị trả lại'
                : 'đang nháp';
        throw new BadRequestException(
          `Nhiệm vụ của bản này đã được đưa vào báo cáo tổng hợp "${upper.title}" (${state}) - không trả lại được. ` +
            (upper.status === 'DRAFT' || upper.status === 'RETURNED'
              ? 'Bỏ các nhiệm vụ đó khỏi báo cáo kia trước rồi mới trả lại bản này.'
              : 'Báo cáo kia phải được trả lại (hoặc rút về) và bỏ các nhiệm vụ đó ra trước.'),
        );
      }
    } else if (!isHandler(summary, actor.id)) {
      // Duyệt 2 cấp: chỉ người ĐANG CẦM bản mới quyết - cấp 1 đã chuyển lên
      // thì hết quyền, duyệt cuối chưa tới lượt thì chưa có quyền.
      throw new ForbiddenException(
        summary.status === 'PENDING' && isApprover(summary, actor.id)
          ? 'Báo cáo đang chờ cấp duyệt khác - bạn không quyết ở bước này.'
          : 'Báo cáo này không trình tới tài khoản bạn.',
      );
    }

    const wasApproved = summary.status === 'APPROVED';
    const firstName = summary.firstApproval?.byName ?? '';
    let outcome: 'RETURNED' | 'RETURNED_TO_PREVIOUS' | 'FORWARDED' | 'APPROVED' =
      'RETURNED';
    if (dto.decision === 'RETURN') {
      const reason = dto.reason?.trim() ?? '';
      if (!reason) throw new BadRequestException('Lý do trả lại là bắt buộc.');
      if (resolveReturnTarget(summary, dto.returnTo) === 'PREVIOUS') {
        // Về người duyệt cấp 1: bản lại chờ cấp 1 duyệt, đơn vị lập chưa phải sửa.
        applyReturnToPrevious(summary, actor, reason);
        outcome = 'RETURNED_TO_PREVIOUS';
      } else {
        // Về đơn vị lập; trình lại thì đi lại từ cấp 1.
        summary.status = 'RETURNED';
        summary.returnReason = reason;
      }
    } else {
      outcome = applyApprove(summary, actor);
      summary.returnReason = '';
    }
    summary.markModified('firstApproval');
    summary.markModified('returnedToFirst');
    if (outcome !== 'FORWARDED' && outcome !== 'RETURNED_TO_PREVIOUS') {
      summary.decidedById = actor.id;
      summary.decidedByName = actor.name;
      summary.decidedAt = new Date();
    }
    this.appendEdit(
      summary,
      actor,
      'Trạng thái',
      wasApproved
        ? 'đã duyệt'
        : summary.firstApproval && outcome !== 'FORWARDED'
          ? 'chờ duyệt cuối'
          : 'đã trình',
      outcome === 'RETURNED'
        ? wasApproved
          ? 'trả lại sau khi đã duyệt'
          : 'trả lại'
        : outcome === 'RETURNED_TO_PREVIOUS'
          ? `trả về ${firstName || 'người duyệt cấp 1'}${wasApproved ? ' sau khi đã duyệt' : ''}`
          : outcome === 'FORWARDED'
            ? `duyệt cấp 1, chuyển ${summary.finalRecipientName} duyệt cuối`
            : 'đã duyệt',
      dto.reason?.trim() ?? '',
    );
    await summary.save();
    await this.notifier.decided(
      await this.summarySubject(summary),
      summary,
      outcome,
      actor,
      dto.reason?.trim() ?? '',
    );

    return {
      message:
        outcome === 'RETURNED'
          ? 'Đã trả lại.'
          : outcome === 'RETURNED_TO_PREVIOUS'
            ? `Đã trả về ${firstName || 'người duyệt cấp 1'}.`
            : outcome === 'FORWARDED'
              ? `Đã duyệt cấp 1 - chuyển ${summary.finalRecipientName} duyệt cuối.`
              : 'Đã duyệt.',
      data: summary,
    };
  }

  /**
   * Đội chấm lại ngay trên bản tổng hợp - CHỈ khi bản còn nháp.
   *
   * Ghi thẳng vào NHIỆM VỤ SỐNG rồi chụp lại dòng, không sửa riêng bản chụp:
   * bản nháp chưa trình đi đâu nên nhiệm vụ vẫn là nguồn duy nhất. Sửa riêng
   * bản chụp là con số ở đây một đằng, bảng ngày một nẻo, không ai biết bên nào
   * đúng.
   *
   * Đã trình rồi thì đội hết quyền: bản đó cấp trên đang cầm, đổi số dưới tay
   * họ mà không ai báo là chuyện khác hẳn.
   */
  async editSummaryRows(
    userId: string,
    id: string,
    dto: EditTeamReportSummaryDto,
  ) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireOwnSummary(actor, id);
    /*
      Sửa được khi bản CHƯA TRÌNH, hoặc BỊ TRẢ LẠI.

      Bị trả lại đúng là lúc đội cần sửa nhất - cấp trên vừa nói thiếu chỗ nào
      thì phải chữa được rồi trình lại. Chặn ở đó thì đường duy nhất là lập một
      bản mới, mà lý do trả lại lại nằm ở bản cũ.
    */
    if (summary.status !== 'DRAFT' && summary.status !== 'RETURNED') {
      throw new BadRequestException(
        'Báo cáo đang chờ cấp trên duyệt nên đội không sửa được. Chờ duyệt hoặc chờ trả lại.',
      );
    }

    const inSummary = new Set(summary.rows.map((row) => String(row.taskId)));
    let changed = 0;

    for (const patch of dto.rows) {
      if (!inSummary.has(patch.taskId)) {
        throw new BadRequestException(
          'Có nhiệm vụ không nằm trong báo cáo này.',
        );
      }
      const task = await this.requireScopedTask(actor, patch.taskId);
      /*
        Việc đã chốt thì phải mở lại đã - cùng luật với tab Phân loại.

        Chỉ áp cho việc của CHÍNH đơn vị mình. Phòng gộp việc của các đội thì
        không có nút mở lại việc của đội, chặn ở đây là phòng không chấm nổi
        dòng nào đã đóng - mà đóng trước khi tổng hợp cả tuần mới là chuyện
        thường. Ai sửa gì vẫn vào nhật ký như mọi lượt khác.
      */
      if (String(task.departmentId) === String(actor.departmentId)) {
        this.assertClosedNotEdited(task);
      }

      const template = await this.templateOfTask(task);
      const before = this.snapshotValues(task, template);
      const merged = await this.applyColumnValues(
        task,
        template,
        { fieldValues: patch.fieldValues, catalogValues: patch.catalogValues },
        // Đội tự chấm nên cột sản phẩm / tên / hạn ghi ngược lên giai đoạn 1.
        { syncEntryFields: true },
      );
      task.fieldValues = await this.computeAutoColumns(
        template,
        merged.fieldValues,
        merged.catalogValues,
      );
      task.catalogValues = merged.catalogValues;
      task.markModified('fieldValues');
      task.markModified('catalogValues');
      // Đội sửa cũng vào nhật ký của cả nhiệm vụ lẫn báo cáo - trace được hết.
      changed += this.logValueChanges(
        task,
        template,
        before,
        actor,
        '',
        summary,
      );
      /* Tài liệu kiểm chứng: thuộc NHIỆM VỤ (không theo cột), nên ghi thẳng
         vào nhiệm vụ sống - lần chụp lại bên dưới mang theo. Bổ sung tệp lúc
         bản bị trả lại là chuyện thường (cấp trên chê thiếu căn cứ). */
      if (patch.evidence !== undefined) {
        task.evidence = await this.mapEvidence(patch.evidence);
        task.markModified('evidence');
        changed += 1;
      }
      task.version += 1;
      await task.save();
    }

    /* Chụp lại TOÀN BỘ dòng chứ không chỉ dòng vừa sửa: rẻ như nhau mà không
       phải lo dòng nào lỡ lệch với nhiệm vụ. */
    const tasks = await this.taskModel
      .find({
        _id: { $in: summary.rows.map((row) => row.taskId) },
        departmentId: {
          $in: await this.scopeDepartmentIds(actor.departmentId),
        },
      })
      .populate('axisId', 'code name')
      .populate('workContentId', 'code name');
    const names = await this.departmentNames(
      tasks.map((task) => task.departmentId),
    );
    summary.rows = tasks.map((task) =>
      this.snapshotOf(task, closedBy(task, summary.toDate), names),
    );
    await summary.save();

    return { message: `Đã chấm lại ${changed} nhiệm vụ.`, data: summary };
  }

  /**
   * Thêm / bớt nhiệm vụ của một bản đã lập.
   *
   * Chỉ ĐỘI làm, và chỉ khi bản chưa trình hoặc bị trả lại - cùng luật với sửa
   * điểm. Đội là người quyết bản báo cáo gồm những việc gì; cấp trên thấy thiếu
   * thì trả lại kèm lý do, chứ không tự bốc thêm việc vào bản của đội.
   *
   * Nhiệm vụ thêm vào phải SẴN SÀNG như lúc lập, không thì bản trình lên có
   * dòng thiếu số mà kho ban đầu đã lọc ra rồi.
   */
  async changeSummaryTasks(
    userId: string,
    id: string,
    dto: ChangeTeamReportSummaryTasksDto,
  ) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireOwnSummary(actor, id);
    if (summary.status !== 'DRAFT' && summary.status !== 'RETURNED') {
      throw new BadRequestException(
        'Báo cáo đang chờ cấp trên duyệt nên đội không đổi được danh sách nhiệm vụ.',
      );
    }

    const current = new Set(summary.rows.map((row) => String(row.taskId)));
    const removing = new Set(dto.remove ?? []);
    const adding = (dto.add ?? []).filter((taskId) => !current.has(taskId));

    if (adding.length) {
      const ids = adding.map((taskId) =>
        this.requireObjectId(taskId, 'Nhiệm vụ'),
      );
      const tasks = await this.taskModel
        .find({
          _id: { $in: ids },
          departmentId: {
            $in: await this.scopeDepartmentIds(actor.departmentId),
          },
        })
        .populate('axisId', 'code name');
      if (tasks.length !== ids.length) {
        throw new BadRequestException(
          'Một số nhiệm vụ không thuộc phạm vi đơn vị bạn hoặc không còn tồn tại.',
        );
      }
      await this.assertSelectableTasks(actor, ids);

      const templates = await this.templatesByAxis([
        ...new Set(tasks.map((task) => this.axisIdOf(task)).filter(Boolean)),
      ]);
      const notReady = tasks.filter(
        (task) =>
          !this.isTaskReady(task, templates[this.axisIdOf(task)] ?? null),
      );
      if (notReady.length) {
        throw new BadRequestException(
          `Còn ${notReady.length} nhiệm vụ chưa sẵn sàng: ${notReady
            .map((task) => task.name)
            .slice(0, 3)
            .join(', ')}.`,
        );
      }
      for (const task of tasks) current.add(String(task._id));
    }

    for (const taskId of removing) current.delete(taskId);
    if (!current.size) {
      throw new BadRequestException(
        'Báo cáo phải còn ít nhất một nhiệm vụ. Muốn bỏ hết thì xoá cả bản.',
      );
    }

    /* Chụp lại TOÀN BỘ theo tập mới - vừa gọn vừa không phải lo dòng cũ lệch
       với nhiệm vụ sau khi đội chấm thêm. */
    const tasks = await this.taskModel
      .find({
        _id: { $in: [...current].map((taskId) => new Types.ObjectId(taskId)) },
        departmentId: {
          $in: await this.scopeDepartmentIds(actor.departmentId),
        },
      })
      .populate('axisId', 'code name')
      .populate('workContentId', 'code name');
    const names = await this.departmentNames(
      tasks.map((task) => task.departmentId),
    );
    summary.rows = tasks.map((task) =>
      this.snapshotOf(task, closedBy(task, summary.toDate), names),
    );

    if (adding.length) {
      this.appendEdit(
        summary,
        actor,
        'Danh sách nhiệm vụ',
        '',
        `thêm ${adding.length} nhiệm vụ`,
        '',
      );
    }
    if (removing.size) {
      this.appendEdit(
        summary,
        actor,
        'Danh sách nhiệm vụ',
        '',
        `bỏ ${removing.size} nhiệm vụ`,
        '',
      );
    }
    await summary.save();

    return {
      message: `Báo cáo còn ${summary.rows.length} nhiệm vụ.`,
      data: summary,
    };
  }

  /**
   * Cấp trên chỉnh số trên bản tổng hợp đã nhận.
   *
   * Giống hệt cách chỉnh trên báo cáo ngày: ghi giá trị chốt vào bản chụp, và
   * ghi vào `reviewValues` của nhiệm vụ sống để đối chiếu - số đội khai vẫn còn
   * nguyên bên cạnh.
   */
  async reviewSummary(userId: string, id: string, dto: ReviewTeamReportDayDto) {
    const actor = await this.requireActor(userId);
    await this.assertCanReceiveSummary(userId);
    // Lý do là tuỳ chọn - nhật ký đã ghi ai sửa, sửa gì, lúc nào.
    const reason = dto.reason?.trim() ?? '';

    const summary = await this.summaryModel.findById(
      this.requireObjectId(id, 'Báo cáo'),
    );
    if (!summary) throw new NotFoundException('Không tìm thấy báo cáo.');
    // Duyệt 2 cấp: người đọc được chưa chắc là người đang cầm bản.
    if (!isApprover(summary, actor.id)) {
      throw new ForbiddenException(
        'Báo cáo này không trình tới tài khoản bạn.',
      );
    }
    if (summary.status === 'PENDING' && !isHandler(summary, actor.id)) {
      throw new BadRequestException(
        'Báo cáo đang ở bước của cấp duyệt khác - không chấm lại được lúc này.',
      );
    }
    /*
      CHỈ bản đang chờ duyệt.

      Trả lại rồi là trao bóng cho đội - đội đang sửa để trình lại, mà cấp trên
      cũng sửa cùng lúc thì hai bên ghi đè nhau trên cùng một dòng. Mỗi trạng
      thái đúng một bên được ghi.
    */
    if (summary.status !== 'PENDING') {
      throw new BadRequestException(
        summary.status === 'RETURNED'
          ? 'Bản này đã trả lại cho đội - chờ đội sửa và trình lại.'
          : 'Chỉ chỉnh được bản đang chờ duyệt.',
      );
    }

    const byTaskId = new Map(
      summary.rows.map((row) => [String(row.taskId), row]),
    );
    let changed = 0;

    for (const patch of dto.rows ?? []) {
      const row = byTaskId.get(patch.taskId);
      if (!row) continue;

      /* Tìm theo PHẠM VI của đơn vị lập bản, không theo đúng đơn vị đó: bản của
         phòng gồm việc của các đội, khoá cứng vào `summary.departmentId` là
         tỉnh không chỉnh nổi dòng nào. */
      const task = await this.taskModel.findOne({
        _id: this.requireObjectId(patch.taskId, 'Nhiệm vụ'),
        departmentId: {
          $in: await this.scopeDepartmentIds(summary.departmentId),
        },
      });
      if (!task) {
        throw new BadRequestException(
          `Không tìm thấy nhiệm vụ "${row.name}" để ghi giá trị đã chỉnh.`,
        );
      }
      /*
        Chấm trên BẢN CHỤP, không trên nhiệm vụ sống (chốt 2026-10-15).

        Đội được cập nhật tiến độ trong lúc bản chờ duyệt - mỗi kỳ chấm đúng
        tình trạng tại kỳ đó. Ghi vào nhiệm vụ sống rồi chép ngược lại bản chụp
        như trước là kéo luôn tiến độ kỳ sau của đội vào bản đang duyệt.

        Dựng một nhiệm vụ NHÁP từ bản chụp để dùng lại đúng đường ghi giá trị
        (kiểm cột, tra tên danh mục, ô tự tính) - không có công thức thứ hai.
        Cấp trên chấm tự do, không chặn theo dải nhóm điểm.
      */
      const scratch = new this.taskModel({
        _id: task._id,
        departmentId: task.departmentId,
        name: row.name,
        deadline: row.deadline,
        product: row.product,
        axisId: row.axisId,
        workContentId: row.workContentId,
        formTemplateId: row.formTemplateId,
        formTemplateVersion: row.formTemplateVersion,
        fieldValues: { ...(row.fieldValues ?? {}) },
        catalogValues: { ...(row.catalogValues ?? {}) },
        createdDate: task.createdDate,
      });
      const template = await this.templateOfTask(scratch);
      if (!template) {
        throw new BadRequestException(
          `Nhiệm vụ "${row.name}" chưa gắn mẫu bảng nên không chỉnh được.`,
        );
      }
      const before = this.snapshotValues(scratch, template);
      const rowBefore = {
        fieldValues: { ...(row.fieldValues ?? {}) },
        catalogValues: { ...(row.catalogValues ?? {}) },
      };
      const merged = await this.applyColumnValues(
        scratch,
        template,
        { fieldValues: patch.fieldValues, catalogValues: patch.catalogValues },
        { syncEntryFields: true, skipRangeCheck: true },
      );
      scratch.fieldValues = await this.computeAutoColumns(
        template,
        merged.fieldValues,
        merged.catalogValues,
      );
      scratch.catalogValues = merged.catalogValues;

      const rowChanged = this.logValueChanges(
        scratch,
        template,
        before,
        actor,
        reason,
        summary,
      );
      if (!rowChanged) continue;
      changed += rowChanged;

      row.name = scratch.name;
      row.deadline = scratch.deadline;
      row.product = scratch.product;
      row.fieldValues = scratch.fieldValues;
      row.catalogValues = scratch.catalogValues;
      if (
        String(scratch.workContentId ?? '') !== String(row.workContentId ?? '')
      ) {
        row.workContentId = scratch.workContentId;
        row.workContentName =
          (
            await this.workContentModel
              .findById(scratch.workContentId)
              .select('name')
          )?.name ?? '';
      }

      await this.carryReviewToTask(
        task,
        template,
        rowBefore,
        scratch,
        actor,
        summary.title,
        reason,
      );
    }

    if (!changed) {
      throw new BadRequestException('Không có giá trị nào thay đổi.');
    }

    /* Tổng điểm KPI tập thể chạy theo điểm đã chấm lại - bảng thẩm định lấy
       con số này làm "tự chấm", để số cũ lúc trình là lệch với bản đã duyệt. */
    if (summary.conclusion) {
      const templates = await this.templatesOfRows(summary.rows);
      const axisScores = await this.axisScoresOf(
        summary.rows,
        templates,
        await this.catalogsForTemplates(Object.values(templates)),
      );
      // Bảng A không chấm lại ở đây - cộng nguyên số đã chụp lúc trình.
      summary.conclusion.totalScore =
        Math.round(
          (axisScores.reduce(
            (sum, axis) => sum + (axis.convertedScore ?? 0),
            0,
          ) +
            (summary.criteria?.total ?? 0)) *
            100,
        ) / 100;
      summary.markModified('conclusion');
    }

    summary.markModified('rows');
    await summary.save();

    return { message: `Đã chỉnh ${changed} giá trị.`, data: summary };
  }

  /**
   * Chép số cấp trên vừa chấm lại sang nhiệm vụ sống - CHỈ ở những ô đội chưa
   * động tới kể từ lúc trình.
   *
   * Cấp trên sửa nhóm điểm, mức chất lượng... thì kỳ sau đội nên đi tiếp từ số
   * đã sửa, không phải số cũ bị gạch. Nhưng ô nào đội đã cập nhật sau khi trình
   * (tiến độ mới) thì giữ của đội - đó là tình trạng kỳ sau, đè lên là xoá công
   * đội vừa làm. Mẫu của nhiệm vụ đã đổi (khác bản chụp) thì không chép gì.
   */
  private async carryReviewToTask(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate,
    rowBefore: {
      fieldValues: Record<string, string | number>;
      catalogValues: Record<string, { id: string; name: string }>;
    },
    reviewed: TeamReportTaskDocument,
    actor: Actor,
    summaryTitle: string,
    reason: string,
  ) {
    if (
      String(task.formTemplateId ?? '') !== template._id ||
      (task.formTemplateVersion ?? 1) !== template.version
    ) {
      return;
    }
    const before = this.snapshotValues(task, template);
    const fieldValues = { ...(task.fieldValues ?? {}) };
    const catalogValues = { ...(task.catalogValues ?? {}) };
    for (const column of template.columns) {
      const key = column.key;
      if (catalogOfSemantic(column.semanticKey)) {
        const untouched =
          (task.catalogValues?.[key]?.id ?? '') ===
          (rowBefore.catalogValues[key]?.id ?? '');
        if (!untouched) continue;
        const next = reviewed.catalogValues?.[key];
        if (next) catalogValues[key] = next;
        else delete catalogValues[key];
      } else {
        const untouched =
          String(task.fieldValues?.[key] ?? '') ===
          String(rowBefore.fieldValues[key] ?? '');
        if (!untouched) continue;
        const next = reviewed.fieldValues?.[key];
        if (next === undefined || next === '') delete fieldValues[key];
        else fieldValues[key] = next;
      }
    }
    task.fieldValues = await this.computeAutoColumns(
      template,
      fieldValues,
      catalogValues,
    );
    task.catalogValues = catalogValues;
    task.markModified('fieldValues');
    task.markModified('catalogValues');
    const carried = this.logValueChanges(
      task,
      template,
      before,
      actor,
      reason || `Cấp trên chấm lại trong "${summaryTitle}"`,
    );
    if (!carried) return;
    task.version += 1;
    await task.save();
  }

  async deleteSummary(userId: string, id: string) {
    const actor = await this.requireActor(userId);
    const summary = await this.requireOwnSummary(actor, id);
    /*
      Xoá được bản NHÁP và bản BỊ TRẢ LẠI - cả hai đều đang nằm ở tay đơn vị
      lập, không ai khác đang cầm. Bản bị trả lại hay là lập sai kỳ / sai tập
      việc, lập bản mới gọn hơn sửa. Không bản nào khác trỏ tới nó: khoá nhiệm
      vụ, bảng A, gợi ý thẩm định đều chỉ xét bản chờ / đã duyệt.
    */
    if (summary.status !== 'DRAFT' && summary.status !== 'RETURNED') {
      throw new BadRequestException(
        'Chỉ xoá được bản nháp hoặc bản bị trả lại. Bản đang chờ duyệt thì rút về trước.',
      );
    }
    await summary.deleteOne();
    return { message: 'Đã xoá báo cáo.', data: { id } };
  }

  // ==================================================================== nội bộ

  /** Đầu kỳ không được sau cuối kỳ, và cả hai phải đúng dạng ngày. */
  private requirePeriod(from: string, to: string) {
    const fromDate = this.requireDate(from);
    const toDate = this.requireDate(to);
    if (fromDate > toDate) {
      throw new BadRequestException('Đầu kỳ phải trước hoặc bằng cuối kỳ.');
    }
    return { fromDate, toDate };
  }

  /**
   * Id trục dạng chuỗi, dùng được cả khi `axisId` đã populate thành tài liệu.
   *
   * Sau `populate` thì trường này là một Document chứ không còn là ObjectId -
   * đây đúng là cái bẫy đã làm hỏng vài chỗ trước đây, nên tách hẳn ra một chỗ.
   */
  private axisIdOf(task: TeamReportTaskDocument): string {
    const axis = task.axisId;
    if (!axis) return '';
    const populated = axis as unknown as { _id?: Types.ObjectId };
    return populated._id ? String(populated._id) : String(axis);
  }

  /**
   * Nhiệm vụ đã đủ điều kiện đi vào báo cáo chưa.
   *
   * Cùng một luật với nhãn "Sẵn sàng gửi" trên màn phân loại: đủ trục, đủ nội
   * dung công việc, và mọi ô BẮT BUỘC của mẫu đều có giá trị. Bỏ qua cột hệ
   * thống tự tính - người dùng không gõ được vào đó nên đòi họ điền là đòi một
   * thứ không có cách nào làm.
   */
  private isTaskReady(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate | null,
  ): boolean {
    if (!task.axisId || !task.workContentId) return false;
    if (!template) return false;

    for (const column of template.columns) {
      if (!column.visible || !column.required || column.autoValue) continue;
      if (column.semanticKey === 'stt') continue;

      const filled = catalogOfSemantic(column.semanticKey)
        ? !!(
            task.reviewCatalogValues?.[column.key] ??
            task.catalogValues?.[column.key]
          )
        : String(
            task.reviewValues?.[column.key] ??
              task.fieldValues?.[column.key] ??
              '',
          ).trim() !== '';
      if (!filled) return false;
    }
    return true;
  }

  /**
   * Những đơn vị mà một người được phép lấy nhiệm vụ về làm báo cáo tổng hợp:
   * đơn vị của chính họ, cộng cả nhánh bên dưới.
   *
   * Một luật cho cả hai cấp, không rẽ nhánh theo vai trò. Đội không có đơn vị
   * con nên tập này thu về đúng đội đó - y như trước. Phòng thì có các đội bên
   * dưới, nên gộp được việc của các đội vào một bản trình lên tỉnh.
   *
   * Xét theo CÂY ĐƠN VỊ chứ không theo quyền: quyền chỉ nói người này được bấm
   * nút gì, còn lấy được việc của ai là chuyện của cây tổ chức.
   */
  /**
   * Nhiệm vụ nào cấp trên được đưa vào bản tổng hợp của mình - điều kiện Mongo.
   *
   * - Việc của CHÍNH đơn vị mình (phòng / xã tự nhập): luôn được.
   * - Việc của đơn vị dưới: chỉ khi nằm trong một bản tổng hợp của đơn vị đó
   *   ĐANG Ở trạng thái đã duyệt. Việc chỉ thành "của phòng" khi phòng đã duyệt
   *   nó; bản bị trả lại (kể cả trả sau khi đã duyệt) là việc quay về đội, phòng
   *   không được tính nữa cho tới khi đội trình lại và được duyệt.
   *
   * Đội không có đơn vị con nên điều kiện thu về đúng việc của đội.
   */
  private async selectableTaskFilter(
    actor: Actor,
  ): Promise<Record<string, unknown>> {
    const children = (await this.childDepartments(actor.departmentId)).map(
      (child) => child._id,
    );
    if (!children.length) return { departmentId: actor.departmentId };
    const approved = await this.summaryModel
      .find({ departmentId: { $in: children }, status: 'APPROVED' })
      .select('rows.taskId');
    const approvedIds = [
      ...new Set(
        approved.flatMap((summary) =>
          (summary.rows ?? []).map((row) => String(row.taskId)),
        ),
      ),
    ].map((id) => new Types.ObjectId(id));
    return {
      $or: [
        { departmentId: actor.departmentId },
        { departmentId: { $in: children }, _id: { $in: approvedIds } },
      ],
    };
  }

  /**
   * Chặn việc của đơn vị dưới chưa được duyệt (hoặc vừa bị trả lại) lọt vào
   * bản của cấp trên - ở mọi đường ghi, không chỉ ẩn khỏi kho chọn.
   */
  private async assertSelectableTasks(actor: Actor, taskIds: Types.ObjectId[]) {
    if (!taskIds.length) return;
    const allowed = await this.taskModel
      .find({
        _id: { $in: taskIds },
        ...(await this.selectableTaskFilter(actor)),
      })
      .select('_id');
    const ok = new Set(allowed.map((task) => String(task._id)));
    const blocked = taskIds.filter((id) => !ok.has(String(id)));
    if (!blocked.length) return;
    const names = await this.taskModel
      .find({ _id: { $in: blocked } })
      .select('name')
      .limit(3);
    throw new BadRequestException(
      `Có ${blocked.length} nhiệm vụ của đơn vị cấp dưới chưa được duyệt hoặc ` +
        `đã bị trả lại nên chưa đưa vào báo cáo được: ${names
          .map((task) => task.name)
          .join(
            ', ',
          )}${blocked.length > 3 ? '…' : ''}. Bỏ các nhiệm vụ này ra, ` +
        'hoặc chờ đơn vị trình lại và được duyệt.',
    );
  }

  private async scopeDepartmentIds(
    departmentId: Types.ObjectId,
  ): Promise<Types.ObjectId[]> {
    const children = await this.childDepartments(departmentId);
    return [departmentId, ...children.map((child) => child._id)];
  }

  /**
   * Các đơn vị nằm dưới một đơn vị, theo đúng thứ tự cây.
   *
   * Lấy CẢ đơn vị đã tắt: việc của một đội vừa giải thể vẫn phải gộp được vào
   * báo cáo kỳ này. Riêng ô lọc trên màn thì chỉ bày đơn vị còn hoạt động - bày
   * đội đã tắt ra chỉ tổ người dùng chọn vào rồi thấy trống.
   */
  private async childDepartments(departmentId: Types.ObjectId) {
    return this.departmentModel
      .find({ ancestors: departmentId })
      .select('name sortOrder isActive')
      .sort({ sortOrder: 1, name: 1 });
  }

  /** Tên các đơn vị, để chép vào bản chụp và bày ở bộ lọc. */
  private async departmentNames(
    ids: Array<Types.ObjectId | string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter(Boolean).map((id) => String(id)))];
    if (!unique.length) return new Map();
    const departments = await this.departmentModel
      .find({ _id: { $in: unique } })
      .select('name');
    return new Map(
      departments.map((department) => [
        String(department._id),
        department.name ?? '',
      ]),
    );
  }

  /**
   * Nhiệm vụ nằm trong phạm vi của người này - đơn vị mình hoặc nhánh dưới.
   *
   * Khác `requireOwnTask` (chỉ đúng đơn vị mình, dùng cho bảng nhập của đội):
   * chỗ này dành cho báo cáo tổng hợp, nơi phòng chạm được vào việc của các đội.
   */
  private async requireScopedTask(actor: Actor, id: string) {
    const task = await this.taskModel.findOne({
      _id: this.requireObjectId(id, 'Nhiệm vụ'),
      departmentId: { $in: await this.scopeDepartmentIds(actor.departmentId) },
    });
    if (!task) throw new NotFoundException('Không tìm thấy nhiệm vụ.');
    return task;
  }

  private async requireOwnSummary(actor: Actor, id: string) {
    this.assertCanCompose(actor);
    const summary = await this.summaryModel.findOne({
      _id: this.requireObjectId(id, 'Báo cáo'),
      departmentId: actor.departmentId,
    });
    if (!summary) throw new NotFoundException('Không tìm thấy báo cáo.');
    return summary;
  }

  /**
   * Bản mà tôi được phép ĐỌC: bản đội tôi lập, hoặc bản trình tới đơn vị tôi.
   *
   * Không populate `departmentId` ở đây - chỗ gọi còn so nó với đơn vị của
   * người dùng, mà tài liệu đã populate thì so không bao giờ khớp.
   */
  private async requireVisibleSummary(actor: Actor, id: string) {
    const summary = await this.summaryModel.findById(
      this.requireObjectId(id, 'Báo cáo'),
    );
    if (!summary) throw new NotFoundException('Không tìm thấy báo cáo.');

    if (!this.summaryRoleOf(summary, actor)) {
      throw new ForbiddenException('Báo cáo này không thuộc đơn vị bạn.');
    }
    return summary;
  }

  /**
   * Tài khoản CHỈ DUYỆT không lập, sửa, trình hay xoá báo cáo nào - kể cả báo
   * cáo cấp phòng (vai này có quyền duyệt, mà quyền duyệt cũng mở đường lập
   * bản của phòng). Đơn vị tách người nhập và người duyệt.
   */
  private assertCanCompose(actor: Actor) {
    if (actor.reviewOnly) {
      throw new ForbiddenException(
        'Tài khoản duyệt chỉ nhận và duyệt báo cáo, không lập hay trình báo cáo.',
      );
    }
  }

  /**
   * Đơn vị người xem đứng ở vai nào với bản này; null = không được đọc.
   *
   * - OWNER: đơn vị lập - đứng trước mọi vai, phòng tự trình cho chính mình thì
   *   vẫn là người lập.
   * - RECIPIENT: đơn vị CHỦ TRÌ - chấm lại, duyệt, trả lại.
   * - COORDINATOR: đơn vị PHỐI HỢP - xem, gửi ý kiến cho chủ trì.
   * - INFORMED: đơn vị NHẬN ĐỂ BIẾT - chỉ xem, không thấy ý kiến phối hợp.
   */
  private summaryRoleOf(
    summary: TeamReportSummaryDocument,
    actor: Actor,
  ): 'OWNER' | 'RECIPIENT' | 'COORDINATOR' | 'INFORMED' | null {
    const dept = String(actor.departmentId);
    // Tài khoản chỉ-duyệt cùng đơn vị KHÔNG phải người lập: bản của đội do
    // tài khoản gửi lo, tài khoản duyệt chỉ thấy bản được gán cho mình.
    if (String(summary.departmentId) === dept && !actor.reviewOnly) {
      return 'OWNER';
    }
    if (summary.status === 'DRAFT') return null;
    if (isApprover(summary, actor.id)) return 'RECIPIENT';
    const mine = this.participantOf(summary, actor);
    if (!mine) return null;
    return mine.role === 'COORDINATE' ? 'COORDINATOR' : 'INFORMED';
  }

  /** Dòng tham gia (phối hợp / nhận để biết) của đơn vị người xem, nếu có. */
  private participantOf(summary: TeamReportSummaryDocument, actor: Actor) {
    return (summary.participants ?? []).find((item) =>
      item.userId
        ? String(item.userId) === String(actor.id)
        : // Bản cũ chưa ghi tài khoản - còn cách nhận theo đơn vị.
          String(item.departmentId) === String(actor.departmentId),
    );
  }

  /**
   * Bản chụp đã bỏ ý kiến phối hợp - cho đơn vị NHẬN ĐỂ BIẾT. Bỏ cả dòng nhật
   * ký ghi ý kiến, không thì đọc nhật ký là ra đúng câu đã giấu.
   */
  private withoutOpinions(summary: TeamReportSummaryDocument) {
    const plain = summary.toObject() as TeamReportSummary & {
      _id: Types.ObjectId;
    };
    return {
      ...plain,
      participants: (plain.participants ?? []).map((item) => ({
        ...item,
        comment: '',
        commentedByName: '',
        commentedAt: null,
      })),
      edits: (plain.edits ?? []).filter(
        (edit) => !String(edit.field ?? '').startsWith(OPINION_FIELD),
      ),
    };
  }

  /**
   * Bản trình đi đâu.
   *
   * - Luồng có BẢNG NƠI NHẬN cố định: theo đúng các tài khoản quản trị gán vai
   *   - người trình không chọn gì, `recipientId` gửi lên (nếu có) bị bỏ qua.
   * - Còn lại: người trình chọn một người trong danh sách được trình, như cũ.
   */
  private async resolveSummaryTargets(
    actor: Actor,
    recipientId: string | undefined,
  ): Promise<{
    recipient: {
      id: Types.ObjectId | null;
      name: string;
      departmentId: Types.ObjectId | null;
    };
    participants: TeamReportParticipant[];
    final: {
      id: Types.ObjectId;
      name: string;
      departmentId: Types.ObjectId;
    } | null;
  }> {
    const fixed = await this.routing.fixedTargets('SUMMARY', actor);
    if (fixed) return fixed;
    if (!recipientId) {
      throw new BadRequestException('Chọn người cấp trên nhận báo cáo.');
    }
    return {
      recipient: await this.requireSummaryRecipient(actor, recipientId),
      participants: [],
      final: null,
    };
  }

  /**
   * Bản công khai cho các service khác trong module (bảng điểm cộng / trừ) -
   * cùng một luật chọn người nhận, không nhân đôi.
   */
  async requireSummaryRecipientFor(userId: string, recipientId: string) {
    const actor = await this.requireActor(userId);
    return this.requireSummaryRecipient(actor, recipientId);
  }

  /** Người nhận phải là cấp trên có quyền duyệt - không trình ngang, không tự trình. */
  private async requireSummaryRecipient(actor: Actor, recipientId: string) {
    const allowed = await this.summaryRecipients(String(actor.id));
    const picked = allowed.data.people.find(
      (person) => person.id === recipientId,
    );
    if (!picked) {
      throw new BadRequestException(
        'Người nhận không hợp lệ - phải là cấp trên có quyền duyệt báo cáo.',
      );
    }
    return {
      id: this.requireObjectId(picked.id, 'Người nhận'),
      name: picked.fullName,
      departmentId: picked.departmentId
        ? this.requireObjectId(picked.departmentId, 'Đơn vị')
        : null,
    };
  }

  /**
   * Mẫu của các dòng trong một bản chụp, tra bằng "<id mẫu>:<phiên bản>".
   *
   * Phải tra ĐÚNG PHIÊN BẢN đã đóng dấu trên từng dòng: quản trị có thể đã sửa
   * mẫu sau ngày trình, lấy bản mới nhất thì bảng bày ra một bộ cột khác với bộ
   * cột lúc gửi.
   */
  private async templatesOfRows(rows: TeamReportDayRow[]) {
    const templates: Record<string, ResolvedTemplate> = {};
    for (const row of rows) {
      if (!row.formTemplateId) continue;
      const key = `${String(row.formTemplateId)}:${row.formTemplateVersion ?? 1}`;
      if (templates[key]) continue;
      const resolved = await this.formTemplatesService.resolveVersion(
        row.formTemplateId,
        row.formTemplateVersion ?? 1,
      );
      if (resolved) {
        templates[key] = { _id: String(row.formTemplateId), ...resolved };
      }
    }
    return templates;
  }

  /**
   * Số liệu cho trang THỐNG KÊ của tài khoản đang đăng nhập - bản nghiệp vụ
   * báo cáo ngày cấp đội.
   *
   * Phạm vi tự suy từ vai trò: có quyền duyệt (phòng / xã / tỉnh) thì gộp cả
   * đơn vị cấp dưới và có bảng theo từng đơn vị; đội thì chỉ đơn vị mình.
   * Điểm trục tính bằng đúng `axisScoresOf` của bảng phân loại / báo cáo
   * tổng hợp - không có công thức thứ hai.
   */
  async dashboard(userId: string, query: TeamReportDashboardQueryDto) {
    const actor = await this.requireActor(userId);
    const user = await this.userModel
      .findById(actor.id)
      .select('roleAssignments');
    const codes = (user?.roleAssignments ?? []).map((a) => a.roleCode);
    const reviewer = Boolean(
      await this.roleModel.exists({
        code: { $in: codes },
        permissions: Permission.TEAM_REPORT_REVIEW,
        isActive: true,
      }),
    );

    const today = serverDateYmd();
    const toDate = query.toDate && isYmd(query.toDate) ? query.toDate : today;
    const fromDate =
      query.fromDate && isYmd(query.fromDate)
        ? query.fromDate
        : shiftYmd(toDate, -29);
    if (fromDate > toDate) {
      throw new BadRequestException('Từ ngày phải trước đến ngày.');
    }

    const scope = reviewer
      ? await this.scopeDepartmentIds(actor.departmentId)
      : [actor.departmentId];
    const department = await this.departmentModel
      .findById(actor.departmentId)
      .select('name');

    const [tasks, summaries] = await Promise.all([
      this.taskModel
        .find({
          departmentId: { $in: scope },
          $or: [
            { isOpen: true },
            { closedDate: { $gte: fromDate, $lte: toDate } },
            { createdDate: { $gte: fromDate, $lte: toDate } },
          ],
        })
        .select(
          'departmentId isOpen createdDate closedDate axisId workContentId formTemplateId formTemplateVersion fieldValues catalogValues reviewValues reviewCatalogValues',
        ),
      this.summaryModel
        .find({
          departmentId: { $in: scope },
          fromDate: { $lte: toDate },
          toDate: { $gte: fromDate },
        })
        .select(
          'departmentId title status period fromDate toDate sentAt decidedAt rows',
        )
        .sort({ sentAt: -1, createdAt: -1 }),
    ]);

    /* ------------------------------------------------------- ô số */
    const open = tasks.filter((task) => task.isOpen);
    const unclassified = open.filter(
      (task) => !task.axisId || !task.workContentId,
    ).length;
    const closedInPeriod = tasks.filter(
      (task) =>
        !task.isOpen &&
        task.closedDate >= fromDate &&
        task.closedDate <= toDate,
    ).length;
    const createdInPeriod = tasks.filter(
      (task) => task.createdDate >= fromDate && task.createdDate <= toDate,
    ).length;

    const byStatus = { DRAFT: 0, PENDING: 0, APPROVED: 0, RETURNED: 0 };
    for (const summary of summaries) byStatus[summary.status] += 1;

    /* ------------------------------------------- xu hướng theo ngày */
    const daily: Array<{ date: string; created: number; closed: number }> = [];
    for (let d = fromDate; d <= toDate; d = shiftYmd(d, 1)) {
      daily.push({
        date: d,
        created: tasks.filter((task) => task.createdDate === d).length,
        closed: tasks.filter((task) => !task.isOpen && task.closedDate === d)
          .length,
      });
    }

    /* ---------------------------------------------- điểm theo trục */
    const scored = tasks.filter(
      (task) =>
        task.axisId &&
        task.formTemplateId &&
        ((task.createdDate >= fromDate && task.createdDate <= toDate) ||
          task.isOpen),
    );
    const templates: Record<string, ResolvedTemplate> = {};
    for (const task of scored) {
      const key = `${String(task.formTemplateId)}:${task.formTemplateVersion ?? 1}`;
      if (templates[key]) continue;
      const resolved = await this.formTemplatesService.resolveVersion(
        task.formTemplateId!,
        task.formTemplateVersion ?? 1,
      );
      if (resolved) {
        templates[key] = { _id: String(task.formTemplateId), ...resolved };
      }
    }
    const catalogs = await this.catalogsForTemplates(Object.values(templates));
    const axisScores = await this.axisScoresOf(
      scored.map((task) => ({
        axisId: this.axisIdOf(task) || null,
        formTemplateId: task.formTemplateId,
        formTemplateVersion: task.formTemplateVersion,
        fieldValues: task.fieldValues,
        catalogValues: task.catalogValues,
        reviewValues: task.reviewValues,
        reviewCatalogValues: task.reviewCatalogValues,
      })),
      templates,
      catalogs,
    );

    /* ----------------------------------------- bảng theo đơn vị con */
    let units: Array<{
      departmentId: string;
      name: string;
      openTasks: number;
      unclassified: number;
      closedInPeriod: number;
      summaries: { PENDING: number; APPROVED: number; RETURNED: number };
    }> = [];
    if (reviewer) {
      const children = await this.childDepartments(actor.departmentId);
      units = children
        .filter((child) => child.isActive !== false)
        .map((child) => {
          const id = String(child._id);
          const mine = tasks.filter((task) => String(task.departmentId) === id);
          const mineSummaries = summaries.filter(
            (summary) => String(summary.departmentId) === id,
          );
          return {
            departmentId: id,
            name: child.name,
            openTasks: mine.filter((task) => task.isOpen).length,
            unclassified: mine.filter(
              (task) => task.isOpen && (!task.axisId || !task.workContentId),
            ).length,
            closedInPeriod: mine.filter(
              (task) =>
                !task.isOpen &&
                task.closedDate >= fromDate &&
                task.closedDate <= toDate,
            ).length,
            summaries: {
              PENDING: mineSummaries.filter((s) => s.status === 'PENDING')
                .length,
              APPROVED: mineSummaries.filter((s) => s.status === 'APPROVED')
                .length,
              RETURNED: mineSummaries.filter((s) => s.status === 'RETURNED')
                .length,
            },
          };
        })
        .filter(
          (unit) =>
            unit.openTasks ||
            unit.closedInPeriod ||
            unit.summaries.PENDING ||
            unit.summaries.APPROVED ||
            unit.summaries.RETURNED,
        );
    }

    const names = await this.departmentNames(
      summaries.map((summary) => summary.departmentId),
    );
    const recentSummaries = summaries.slice(0, 8).map((summary) => ({
      id: String(summary._id),
      title: summary.title,
      status: summary.status,
      period: summary.period,
      fromDate: summary.fromDate,
      toDate: summary.toDate,
      departmentName: names.get(String(summary.departmentId)) ?? '',
      rowCount: summary.rows?.length ?? 0,
      sentAt: summary.sentAt ?? null,
      decidedAt: summary.decidedAt ?? null,
    }));

    return {
      message: 'OK',
      data: {
        level: reviewer ? 'UNIT' : 'TEAM',
        departmentName: department?.name ?? '',
        fromDate,
        toDate,
        tiles: {
          openTasks: open.length,
          unclassified,
          createdInPeriod,
          closedInPeriod,
          summaries: byStatus,
        },
        daily,
        axisScores,
        units,
        recentSummaries,
      },
    };
  }

  private async requireActor(userId: string): Promise<Actor> {
    const user = await this.userModel
      .findById(this.requireObjectId(userId, 'Người dùng'))
      .select('fullName username departmentId roleAssignments');
    if (!user) throw new NotFoundException('Không tìm thấy người dùng.');
    if (!user.departmentId) {
      throw new BadRequestException(
        'Tài khoản chưa gắn đơn vị nên chưa dùng được báo cáo ngày.',
      );
    }
    return {
      id: user._id,
      name: user.fullName?.trim() || user.username,
      departmentId: new Types.ObjectId(String(user.departmentId)),
      reviewOnly: isReviewOnlyUser(user),
    };
  }

  /**
   * Người được nhập / phân loại việc của CHÍNH đơn vị mình - xem
   * `canEnterUnitTasks`. Các route nhập không gắn `@Permissions` (guard đòi đủ
   * mọi quyền, không nói được "hoặc"), nên chặn phải nằm ở đây.
   *
   * Việc phòng / xã tự nhập mang `departmentId` của phòng / xã, nên tự rơi vào
   * kho chọn của "báo cáo của đơn vị" (`scopeDepartmentIds` gồm cả đơn vị mình).
   */
  private async requireEntryActor(userId: string): Promise<Actor> {
    const actor = await this.requireActor(userId);
    const user = await this.userModel
      .findById(actor.id)
      .select('roleAssignments');
    const roleCodes = (user?.roleAssignments ?? []).map(
      (assignment) => assignment.roleCode,
    );
    const roles = await this.roleModel
      .find({ code: { $in: roleCodes }, isActive: true })
      .select('permissions');
    const permissions = new Set(roles.flatMap((role) => role.permissions));
    if (!canEnterUnitTasks(roleCodes, permissions)) {
      throw new ForbiddenException(
        'Bạn không có quyền thực hiện thao tác này.',
      );
    }
    return actor;
  }

  /**
   * Việc đã chốt thì không sửa nữa - phải mở lại trước.
   *
   * Chặn ở server chứ không chỉ khoá ô trên màn: khoá ô chỉ là chuyện bày biện,
   * một tab mở sẵn từ trước lúc đóng vẫn gửi được lượt lưu như thường.
   *
   * KHÔNG áp cho `closeTask`/`reopenTask` (đó chính là đường mở ra), cũng không
   * áp cho cấp trên chấm lại: cấp trên đọc bản đã trình, mà việc đóng trước khi
   * gửi là chuyện bình thường.
   */
  private assertClosedNotEdited(task: TeamReportTaskDocument) {
    if (task.isOpen) return;
    throw new BadRequestException(
      'Nhiệm vụ đã chốt nên không sửa được. Bấm "Mở lại" nếu cần sửa tiếp.',
    );
  }

  private async requireOwnTask(actor: Actor, id: string) {
    const task = await this.taskModel.findOne({
      _id: this.requireObjectId(id, 'Nhiệm vụ'),
      departmentId: actor.departmentId,
    });
    if (!task) throw new NotFoundException('Không tìm thấy nhiệm vụ.');
    return task;
  }

  /**
   * Báo cáo đang nằm ở hộp thư của mình.
   *
   * KHÔNG populate `departmentId`: chỗ gọi còn dùng nó làm điều kiện truy vấn
   * nhiệm vụ, mà truyền cả tài liệu đã populate vào bộ lọc thì không khớp gì và
   * hỏng lặng lẽ. Cần tên đơn vị thì tra riêng.
   */
  private async requireIncomingDay(actor: Actor, id: string) {
    const day = await this.dayModel.findById(
      this.requireObjectId(id, 'Báo cáo'),
    );
    if (!day) throw new NotFoundException('Không tìm thấy báo cáo.');
    if (
      String(day.recipientDepartmentId ?? '') !== String(actor.departmentId)
    ) {
      throw new ForbiddenException('Báo cáo này không gửi tới đơn vị bạn.');
    }
    return day;
  }

  /**
   * Số bản của client phải khớp bản trên server.
   *
   * Đây là toàn bộ cơ chế chống đè: cả đội gõ chung một bảng qua một tài khoản
   * nên không có cách nào phân biệt hai người, chỉ còn cách so số bản.
   */
  private assertVersion(task: TeamReportTaskDocument, version: number) {
    if (task.version !== version) {
      throw new ConflictException(
        'Dòng này vừa được người khác sửa. Tải lại rồi nhập tiếp.',
      );
    }
  }

  /** Báo cáo của ngày đã gửi thì khoá - trừ khi cấp trên đã trả lại. */
  private async assertDayEditable(
    departmentId: Types.ObjectId,
    reportDate: string,
  ) {
    const day = await this.dayModel
      .findOne({ departmentId, reportDate })
      .select('status');
    if (day && day.status !== 'RETURNED') {
      throw new BadRequestException(
        'Báo cáo ngày này đã gửi lên trên, không sửa được nữa.',
      );
    }
  }

  /**
   * Báo cáo tổng hợp ĐÃ TRÌNH (chờ duyệt hoặc đã duyệt) chứa từng nhiệm vụ - tra
   * theo id nhiệm vụ. Chỉ chặn CẤP NHẬP (đơn vị chủ nhiệm vụ); cấp trên chấm lại
   * và gom vào báo cáo của mình theo đường riêng, không qua đây.
   *
   * Chờ duyệt hay đã duyệt đều chỉ khoá TRỤC và NỘI DUNG CÔNG VIỆC (chốt
   * 2026-10-15). Báo cáo giữ bản chụp và cấp trên chấm lại trên bản chụp, nên
   * việc còn dở vẫn cập nhật tiến độ hằng ngày cho kỳ sau mà không đổi số của
   * bản đã trình - mỗi kỳ chấm đúng tình trạng tại kỳ đó. Phân loại thì chốt:
   * đổi trục là cùng một việc bị tính vào trục A ở bản tuần, trục B ở bản tháng.
   *
   * Việc đã hoàn thành lúc trình (`closedInReport`) thì khoá hẳn - không mở lại.
   *
   * Tìm theo MỌI báo cáo chứa nhiệm vụ, không riêng của đội: bản của phòng cũng
   * gom việc của các đội.
   */
  private async sentSummaryLocks(
    taskIds: Types.ObjectId[],
    viewerDepartmentId?: Types.ObjectId,
  ) {
    const locks = new Map<string, TeamReportTaskLock>();
    if (!taskIds.length) return locks;
    const wanted = new Set(taskIds.map(String));
    const summaries = await this.summaryModel
      .find({
        status: { $in: ['PENDING', 'APPROVED'] },
        'rows.taskId': { $in: taskIds },
      })
      .select(
        'departmentId title status stage recipientName finalRecipientName decidedByName sentAt rows.taskId rows.closed',
      )
      // Bản chờ duyệt đứng trước: đang ở cấp trên, nói nó mới đúng.
      .sort({ status: -1, sentAt: 1 });
    const closedIn = new Set<string>();
    for (const summary of summaries) {
      for (const row of summary.rows) {
        if (row.closed) closedIn.add(String(row.taskId));
      }
    }
    for (const summary of summaries) {
      const approved = summary.status === 'APPROVED';
      const holder = approved
        ? summary.decidedByName
        : summary.stage === 'FINAL' && summary.finalRecipientName
          ? summary.finalRecipientName
          : summary.recipientName;
      for (const row of summary.rows) {
        const id = String(row.taskId);
        if (!wanted.has(id) || locks.has(id)) continue;
        locks.set(id, {
          summaryId: String(summary._id),
          title: summary.title,
          status: approved ? 'APPROVED' : 'PENDING',
          holder,
          sentAt: summary.sentAt ? summary.sentAt.toISOString() : null,
          own:
            !!viewerDepartmentId &&
            String(summary.departmentId) === String(viewerDepartmentId),
          closedInReport: closedIn.has(id),
        });
      }
    }
    return locks;
  }

  private async taskLockOf(task: TeamReportTaskDocument) {
    return (
      (await this.sentSummaryLocks([task._id])).get(String(task._id)) ?? null
    );
  }

  /** Đã trình (chờ hoặc đã duyệt): trục và nội dung công việc không đổi được nữa. */
  private assertClassificationKept(
    lock: TeamReportTaskLock | null,
    classificationChanged: boolean,
  ) {
    if (!lock || !classificationChanged) return;
    throw new BadRequestException(
      lock.status === 'APPROVED'
        ? `Nhiệm vụ đã được ${lock.holder || 'cấp trên'} duyệt trong "${lock.title}" - ` +
            'trục và nội dung công việc đã chốt, không đổi được. Các ô khác vẫn cập nhật bình thường.'
        : `Nhiệm vụ đang nằm trong "${lock.title}" chờ ${lock.holder || 'cấp trên'} duyệt - ` +
            'trục và nội dung công việc giữ nguyên tới khi có kết quả. Tiến độ và các ô khác vẫn cập nhật bình thường.',
    );
  }

  /**
   * Bản chụp một nhiệm vụ tại lúc gửi.
   *
   * Giá trị CHỐT là số cấp trên chỉnh ghép đè lên số đội khai - bản đã trình
   * chỉ có một con số duy nhất, không phải hai. Chép luôn id và phiên bản mẫu
   * để về sau bày lại đúng bộ cột của hôm gửi.
   */
  private snapshotOf(
    task: TeamReportTaskDocument,
    closed: boolean,
    departmentNames?: Map<string, string>,
  ): TeamReportDayRow {
    const axis = task.axisId as unknown as {
      _id?: Types.ObjectId;
      name?: string;
    } | null;
    const content = task.workContentId as unknown as {
      _id?: Types.ObjectId;
      name?: string;
    } | null;
    return {
      taskId: task._id,
      name: task.name,
      departmentId: task.departmentId ?? null,
      departmentName:
        departmentNames?.get(String(task.departmentId ?? '')) ?? '',
      deadline: task.deadline,
      product: task.product ?? '',
      axisId: axis?._id ?? null,
      axisName: axis?.name ?? '',
      workContentId: content?._id ?? null,
      workContentName: content?.name ?? '',
      formTemplateId: task.formTemplateId,
      formTemplateVersion: task.formTemplateVersion,
      fieldValues: {
        ...(task.fieldValues ?? {}),
        ...(task.reviewValues ?? {}),
      },
      catalogValues: {
        ...(task.catalogValues ?? {}),
        ...(task.reviewCatalogValues ?? {}),
      },
      evidenceCount: task.evidence?.length ?? 0,
      // Chụp cả danh sách tệp: cấp trên mở bản đã trình phải tải được đúng
      // tệp lúc gửi, dù đội có đổi tệp trên nhiệm vụ về sau.
      evidence: (task.evidence ?? []).map((item) => ({
        uploadId: item.uploadId,
        name: item.name,
        classification: item.classification ?? null,
      })),
      closed,
    };
  }

  /**
   * Chụp lại giá trị mọi cột của một nhiệm vụ, để lát nữa so ra ai đổi gì.
   *
   * Chỉ lấy cột của mẫu chứ không lấy cả `fieldValues`: khoá rác còn sót từ mẫu
   * cũ mà đem so thì nhật ký đầy những dòng đổi một cột không còn tồn tại.
   */
  private snapshotValues(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate | null,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    for (const column of template?.columns ?? []) {
      out[column.key] = catalogOfSemantic(column.semanticKey)
        ? (task.catalogValues?.[column.key]?.name ?? '')
        : String(task.fieldValues?.[column.key] ?? '');
    }
    return out;
  }

  /**
   * Ghi vào nhật ký MỌI ô vừa đổi giá trị.
   *
   * Sửa ở đâu cũng phải để lại vết: sau này còn tra được con số trên báo cáo đã
   * duyệt do ai đặt, lúc nào, vì sao. Không ghi thì bản đã trình chỉ còn một
   * con số trần, cãi nhau không có gì để đối chiếu.
   *
   * So THEO CỘT chứ không ghi thẳng thứ client gửi lên: cột tự tính đổi theo mà
   * client không hề gửi, và ô gửi lên trùng giá trị cũ thì không phải một lần
   * sửa.
   */
  private logValueChanges(
    task: TeamReportTaskDocument,
    template: ResolvedTemplate | null,
    before: Record<string, string>,
    actor: Actor,
    reason: string,
    also?: TeamReportSummaryDocument | TeamReportDayDocument,
  ): number {
    const after = this.snapshotValues(task, template);
    let changed = 0;
    for (const column of template?.columns ?? []) {
      const from = before[column.key] ?? '';
      const to = after[column.key] ?? '';
      if (from === to) continue;
      this.appendEdit(task, actor, column.title, from, to, reason);
      if (also) this.appendEdit(also, actor, column.title, from, to, reason);
      changed += 1;
    }
    return changed;
  }

  private appendEdit(
    doc:
      | TeamReportTaskDocument
      | TeamReportDayDocument
      | TeamReportSummaryDocument,
    actor: Actor,
    field: string,
    from: string,
    to: string,
    reason: string,
  ) {
    doc.edits = [
      ...(doc.edits ?? []),
      {
        byId: actor.id,
        byName: actor.name,
        byDepartmentId: actor.departmentId,
        field,
        from,
        to,
        reason,
        at: new Date(),
      },
    ];
    doc.markModified('edits');
  }

  /**
   * Đơn vị nhận báo cáo: đơn vị GẦN NHẤT phía trên có người duyệt được.
   *
   * KHÔNG lấy thẳng đơn vị cha. Cây đơn vị có những cấp gom thuần tổ chức -
   * "Khối An ninh", "Khối Cảnh sát", "Khối Xây dựng lực lượng" - không gắn tài
   * khoản nào và không nhận báo cáo. Lấy cha thì báo cáo của phòng rơi vào một
   * khối rỗng, nằm đó không ai nhìn thấy.
   *
   * Vì vậy đi ngược `ancestors` từ gần lên xa, dừng ở đơn vị đầu tiên có tài
   * khoản đang hoạt động mang vai trò duyệt được báo cáo ngày.
   */
  private async resolveRecipientDepartment(departmentId: Types.ObjectId) {
    const department = await this.departmentModel
      .findById(departmentId)
      .select('ancestors');
    const ancestors = department?.ancestors ?? [];
    if (!ancestors.length) return null;

    const reviewerRoles = await this.roleModel
      .find({ permissions: Permission.TEAM_REPORT_REVIEW, isActive: true })
      .select('code');
    if (!reviewerRoles.length) return null;
    const roleCodes = reviewerRoles.map((role) => role.code);

    // ancestors xếp từ gốc xuống cha, nên đảo lại để xét cấp gần trước.
    const candidates = [...ancestors].reverse();
    const staffed = await this.userModel
      .find({
        isActive: true,
        departmentId: { $in: candidates },
        'roleAssignments.roleCode': { $in: roleCodes },
      })
      .select('departmentId')
      .distinct('departmentId');

    const hasAccount = new Set(staffed.map((id) => String(id)));
    for (const candidate of candidates) {
      if (hasAccount.has(String(candidate))) {
        return new Types.ObjectId(String(candidate));
      }
    }
    return null;
  }

  private async workContentName(id: Types.ObjectId) {
    const content = await this.workContentModel.findById(id).select('name');
    return content?.name ?? '';
  }

  /**
   * Danh sách tệp kiểm chứng để lưu. Độ mật chép từ bản ghi tệp trên server,
   * không lấy từ client - xem UploadsService.classificationsOf.
   */
  private async mapEvidence(list: CreateTeamReportTaskDto['evidence']) {
    const items = list ?? [];
    if (items.length > MAX_EVIDENCE_FILES) {
      throw new BadRequestException(
        `Mỗi nhiệm vụ chỉ được đính kèm tối đa ${MAX_EVIDENCE_FILES} văn bản kiểm chứng.`,
      );
    }
    const classifications = await this.uploadsService.classificationsOf(
      items.map((item) => item.uploadId),
    );
    return items.map((item) => ({
      uploadId: this.requireObjectId(item.uploadId, 'Tệp'),
      name: item.name?.trim() ?? '',
      url: '',
      classification: classifications.get(item.uploadId) ?? null,
    }));
  }

  private requireDate(value?: string): string {
    const raw = value?.trim();
    if (!raw) return serverDateYmd();
    if (!isYmd(raw)) {
      throw new BadRequestException('Ngày báo cáo phải có dạng YYYY-MM-DD.');
    }
    return raw;
  }

  private optionalDate(value?: string): string {
    const raw = value?.trim() ?? '';
    if (!raw) return '';
    if (!isYmd(raw)) {
      throw new BadRequestException('Hạn hoàn thành phải có dạng YYYY-MM-DD.');
    }
    return raw;
  }

  private requireObjectId(value: string, label: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(value)) {
      throw new BadRequestException(`${label} không hợp lệ.`);
    }
    return new Types.ObjectId(value);
  }

  private likeRegex(value: string) {
    return new RegExp(value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }

  private text(value: string | number | null | undefined): string {
    if (value === null || value === undefined) return '';
    return String(value);
  }
}
