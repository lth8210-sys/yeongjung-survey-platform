import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  Timestamp,
  runTransaction,
  updateDoc,
  where,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  writeBatch,
} from 'firebase/firestore';
import { db, getFirebaseStatusMessage, isFirebaseConfigured } from './config';
import { fetchOwnViewerGrantSurveyIds } from './viewerGrants';
import { protectRespondentPii, protectAnswerFields } from './piiProtection';
import { submitSurveyResponseViaServer } from './submitResponseServer';
import {
  BRANCH_ACTIONS,
  CONDITION_COMBINATORS,
  CONDITION_OPERATORS,
  FORM_TYPE_CONFIGS,
  FORM_TYPES,
  OTHER_OPTION_VALUE,
  QUESTION_TYPES,
  RESPONSE_PROCESSING_STATUSES,
  RESPONSE_STATUSES,
  SURVEY_STATUSES,
} from './surveyConstants';
import {
  createSectionId,
  getScaleQuestionConfig,
  isAnswerEmpty,
  isNonResponseQuestionType,
  isScaleQuestionType,
  isSelectableQuestionType,
  normalizeBranchAction,
  normalizeBranchCondition,
  normalizeBranching,
  normalizeConditionCombinator,
  normalizeConditionOperator,
  normalizeQuestion,
  normalizeQuestions,
  normalizeQuestionType,
  sanitizeQuestionOptions,
  supportsPlaceholder,
} from './surveyNormalize';
import {
  canManageAllSurveys,
  normalizeSurveyVisibility,
  SURVEY_VISIBILITIES,
  USER_ROLES,
} from './users';
import { logger } from '../utils/logger';

export {
  BRANCH_ACTIONS,
  CONDITION_COMBINATORS,
  CONDITION_OPERATORS,
  FORM_TYPE_CONFIGS,
  FORM_TYPES,
  OTHER_OPTION_VALUE,
  QUESTION_TYPES,
  RESPONSE_PROCESSING_STATUSES,
  RESPONSE_STATUSES,
  SURVEY_STATUSES,
} from './surveyConstants';
export {
  createBranchRuleId,
  createConditionId,
  createQuestionId,
  createSectionId,
  getMaxSelections,
  getScaleQuestionConfig,
  isAnswerEmpty,
  isNonResponseQuestionType,
  isScaleQuestionType,
  isSelectableQuestionType,
  normalizeBranchAction,
  normalizeBranchCondition,
  normalizeBranching,
  normalizeConditionCombinator,
  normalizeConditionOperator,
  normalizeQuestion,
  normalizeQuestions,
  normalizeQuestionType,
  sanitizeQuestionOptions,
  supportsPlaceholder,
} from './surveyNormalize';

/**
 * updateSurvey에서 저장할 questions/draftQuestions/sections 조합을 결정한다.
 * publishDraft=true(빌더의 일반 저장)면 항상 공개 문항(questions)을 즉시 갱신한다.
 * publishDraft=false는 아직 UI에 연결되지 않은 향후 초안-게시 분리용 경로이며,
 * 현재 questions가 이미 존재하면 draftQuestions만 갱신하고 questions는 보존한다.
 * (회귀 이력: b5c175e에서 이 분기가 추가된 뒤 빌더가 publishDraft를 넘기지 않아
 *  기존 설문 편집 저장이 공개 문항에 반영되지 않는 회귀가 있었다 — surveys.js 테스트로 고정.)
 */
export function resolveQuestionPayload({
  currentData = {},
  normalizedQuestions,
  normalizedSections,
  publishDraft = false,
}) {
  if (publishDraft) {
    return {
      questions: normalizedQuestions,
      draftQuestions: normalizedQuestions,
      sections: normalizedSections,
    };
  }

  return {
    draftQuestions: normalizedQuestions,
    ...(Array.isArray(currentData.questions) && currentData.questions.length > 0
      ? {}
      : { questions: normalizedQuestions }),
    ...(Array.isArray(currentData.sections) && currentData.sections.length > 0
      ? {}
      : { sections: normalizedSections }),
  };
}

function ensureFirestoreReady() {
  if (!isFirebaseConfigured || !db) {
    throw new Error(getFirebaseStatusMessage() || 'Firestore가 아직 설정되지 않았습니다.');
  }
}

const surveysCollection = db ? collection(db, 'surveys') : null;
const responsesCollection = db ? collection(db, 'responses') : null;
const draftResponsesCollection = db ? collection(db, 'draftResponses') : null;
const auditLogsCollection = db ? collection(db, 'audit_logs') : null;
const surveyReportsCollection = db ? collection(db, 'survey_reports') : null;
const warnedAuditLogFailures = new Set();

const LEGACY_PUBLISHED_STATUSES = ['active'];

function isPermissionDeniedError(error) {
  return (
    error?.code === 'permission-denied' ||
    String(error?.message ?? '').includes('Missing or insufficient permissions')
  );
}

function logFirestoreReadDenied(path, error) {
  if (!isPermissionDeniedError(error)) {
    return;
  }

  if (error && typeof error === 'object') {
    error.firestorePath = path;
  }

  logger.error('[Firestore permission-denied]', {
    path,
    code: error?.code ?? '',
    message: error?.message ?? '',
  });
}

export const QUOTA_CLOSE_MODES = {
  BLOCK: 'block',
  ALLOW_OVER: 'allow_over',
  ADMIN_ONLY: 'admin_only',
};

export const DEFAULT_AGE_QUOTA_CONFIG = {
  enabled: false,
  totalTarget: 520,
  baseYear: 2026,
  closeMode: QUOTA_CLOSE_MODES.BLOCK,
  ageGroups: [
    { id: 'age_0_19', label: '0~19세', minAge: 0, maxAge: 19 },
    { id: 'age_20_39', label: '20~39세', minAge: 20, maxAge: 39 },
    { id: 'age_40_64', label: '40~64세', minAge: 40, maxAge: 64 },
    { id: 'age_65_plus', label: '65세 이상', minAge: 65, maxAge: null },
  ],
  targets: {},
};

const TARGETED_FORM_TYPES = new Set([
  FORM_TYPES.TARGETED_SURVEY,
  FORM_TYPES.TARGETED_PARTICIPATION_APPLICATION,
]);

function createLocalId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildDraftResponseId(userId, surveyId) {
  return `${String(userId ?? '').trim()}_${String(surveyId ?? '').trim()}`;
}

function mapResponseDoc(item) {
  const data = item.data();

  return {
    id: item.id,
    ...data,
    deleted: Boolean(data.deleted),
    status: normalizeResponseStatus(data.status ?? data.applicationStatus),
    applicationStatus: normalizeResponseProcessingStatus(data.applicationStatus),
  };
}

function getIsoTimestamp() {
  return new Date().toISOString();
}

export function normalizeSurveyStatus(status) {
  if (status === SURVEY_STATUSES.DELETED) {
    return SURVEY_STATUSES.DELETED;
  }

  if (status === SURVEY_STATUSES.DRAFT) {
    return SURVEY_STATUSES.DRAFT;
  }

  if (status === SURVEY_STATUSES.PUBLISHED || LEGACY_PUBLISHED_STATUSES.includes(status)) {
    return SURVEY_STATUSES.PUBLISHED;
  }

  if (status === SURVEY_STATUSES.CLOSED) {
    return SURVEY_STATUSES.CLOSED;
  }

  return SURVEY_STATUSES.DRAFT;
}

export function normalizeFormType(formType) {
  if (Object.values(FORM_TYPES).includes(formType)) {
    return formType;
  }

  return FORM_TYPES.GENERAL_SURVEY;
}

export function supportsBranchingFormType(formType) {
  return Object.values(FORM_TYPES).includes(normalizeFormType(formType));
}

export function isApplicationFormType(formType) {
  const normalizedFormType = normalizeFormType(formType);
  return (
    normalizedFormType === FORM_TYPES.TARGETED_PARTICIPATION_APPLICATION ||
    normalizedFormType === FORM_TYPES.GENERAL_APPLICATION
  );
}

export function canPubliclyReadSurvey(status) {
  const normalizedStatus = normalizeSurveyStatus(status);
  return (
    normalizedStatus === SURVEY_STATUSES.PUBLISHED || normalizedStatus === SURVEY_STATUSES.CLOSED
  );
}

export function canSubmitSurveyResponse(status) {
  return normalizeSurveyStatus(status) === SURVEY_STATUSES.PUBLISHED;
}

export function getClosedSurveyMessage(formType) {
  return isApplicationFormType(formType)
    ? '접수가 마감되었습니다.'
    : '응답이 마감되었습니다.';
}

export function normalizeResponseProcessingStatus(status) {
  if (Object.values(RESPONSE_PROCESSING_STATUSES).includes(status)) {
    return status;
  }

  return RESPONSE_PROCESSING_STATUSES.RECEIVED;
}

export function getResponseProcessingStatusMeta(status) {
  switch (normalizeResponseProcessingStatus(status)) {
    case RESPONSE_PROCESSING_STATUSES.REVIEWING:
      return { label: '검토중', className: 'status-chip reviewing-chip' };
    case RESPONSE_PROCESSING_STATUSES.APPROVED:
      return { label: '승인', className: 'status-chip approved-chip' };
    case RESPONSE_PROCESSING_STATUSES.COMPLETED:
      return { label: '완료', className: 'status-chip completed-chip' };
    case RESPONSE_PROCESSING_STATUSES.REJECTED:
      return { label: '반려', className: 'status-chip rejected-chip' };
    case RESPONSE_PROCESSING_STATUSES.CANCELED:
      return { label: '취소', className: 'status-chip canceled-chip' };
    case RESPONSE_PROCESSING_STATUSES.RECEIVED:
    default:
      return { label: '접수됨', className: 'status-chip received-chip' };
  }
}

export function normalizeResponseStatus(status) {
  const legacyStatusMap = {
    [RESPONSE_PROCESSING_STATUSES.RECEIVED]: RESPONSE_STATUSES.SUBMITTED,
    [RESPONSE_PROCESSING_STATUSES.REVIEWING]: RESPONSE_STATUSES.IN_REVIEW,
    [RESPONSE_PROCESSING_STATUSES.APPROVED]: RESPONSE_STATUSES.APPROVED,
    [RESPONSE_PROCESSING_STATUSES.COMPLETED]: RESPONSE_STATUSES.COMPLETED,
    [RESPONSE_PROCESSING_STATUSES.REJECTED]: RESPONSE_STATUSES.REJECTED,
    [RESPONSE_PROCESSING_STATUSES.CANCELED]: RESPONSE_STATUSES.CANCELLED,
    canceled: RESPONSE_STATUSES.CANCELLED,
    cancelled: RESPONSE_STATUSES.CANCELLED,
  };
  const normalizedStatus = legacyStatusMap[status] ?? status;

  if (Object.values(RESPONSE_STATUSES).includes(normalizedStatus)) {
    return normalizedStatus;
  }

  return RESPONSE_STATUSES.SUBMITTED;
}

export function getResponseStatusMeta(status) {
  switch (normalizeResponseStatus(status)) {
    case RESPONSE_STATUSES.IN_REVIEW:
      return { label: '검토중', className: 'status-chip response-status-reviewing' };
    case RESPONSE_STATUSES.APPROVED:
      return { label: '승인', className: 'status-chip response-status-approved' };
    case RESPONSE_STATUSES.COMPLETED:
      return { label: '완료', className: 'status-chip response-status-completed' };
    case RESPONSE_STATUSES.REJECTED:
      return { label: '반려', className: 'status-chip response-status-rejected' };
    case RESPONSE_STATUSES.CANCELLED:
      return { label: '취소', className: 'status-chip response-status-cancelled' };
    case RESPONSE_STATUSES.FOLLOW_UP:
      return { label: '연계필요', className: 'status-chip response-status-follow-up' };
    case RESPONSE_STATUSES.SUBMITTED:
    default:
      return { label: '접수됨', className: 'status-chip response-status-submitted' };
  }
}

// 신청형 화면에서만 사용하는 읽기 전용 현황 집계다. responseCount는 정원·제출
// 트랜잭션의 기존 계약을 유지하므로 여기서 수정하거나 대체하지 않는다.
export function getApplicationResponseCounts(responses = []) {
  return (Array.isArray(responses) ? responses : []).reduce(
    (counts, response) => {
      if (!response || response.deleted === true) {
        return counts;
      }

      counts.totalSubmitted += 1;

      if (normalizeResponseStatus(response.status ?? response.applicationStatus) === RESPONSE_STATUSES.CANCELLED) {
        counts.cancelled += 1;
      } else {
        counts.activeApplications += 1;
      }

      return counts;
    },
    { activeApplications: 0, cancelled: 0, totalSubmitted: 0 },
  );
}

// 응답 삭제는 상태별로 정원 반환 여부가 다르다. 취소 응답은 취소 transaction에서
// 이미 정원·quota·lock을 반환했으므로, 삭제 시에는 이력 soft delete만 수행한다.
export function getResponseDeletionOutcome(response = {}) {
  if (response?.deleted === true) {
    return { deleted: false, capacityReleased: false };
  }

  return {
    deleted: true,
    capacityReleased:
      normalizeResponseStatus(response?.status ?? response?.applicationStatus) !== RESPONSE_STATUSES.CANCELLED,
  };
}

export function getDraftSurveyMessage(formType) {
  return isApplicationFormType(formType)
    ? '아직 공개되지 않은 신청서입니다.'
    : '공개되지 않은 설문입니다.';
}

export function getUnavailableSurveyMessage(formType, status) {
  const normalizedStatus = normalizeSurveyStatus(status);

  if (normalizedStatus === SURVEY_STATUSES.DELETED) {
    return '삭제되었거나 더 이상 공개되지 않는 설문입니다.';
  }

  if (normalizedStatus === SURVEY_STATUSES.CLOSED) {
    return getClosedSurveyMessage(formType);
  }

  return getDraftSurveyMessage(formType);
}

export function getFormTypeMeta(formType) {
  const normalizedFormType = normalizeFormType(formType);
  return {
    value: normalizedFormType,
    ...FORM_TYPE_CONFIGS[normalizedFormType],
  };
}

export function normalizeSurveyConfiguration(survey = {}) {
  const safeSurvey =
    survey && typeof survey === 'object' && !Array.isArray(survey) ? survey : {};
  const normalizedFormType = normalizeFormType(safeSurvey.formType);
  const defaults = FORM_TYPE_CONFIGS[normalizedFormType].defaults;
  const maxResponses =
    typeof safeSurvey.maxResponses === 'number' && Number.isFinite(safeSurvey.maxResponses)
      ? Math.max(1, Math.floor(safeSurvey.maxResponses))
      : null;
  const responseCount =
    typeof safeSurvey.responseCount === 'number' && Number.isFinite(safeSurvey.responseCount)
      ? Math.max(0, Math.floor(safeSurvey.responseCount))
      : 0;
  const normalizeDateTimeField = (value) =>
    typeof value === 'string' && value.trim() ? value.trim() : '';
  const normalizeTextField = (value) =>
    typeof value === 'string' && value.trim() ? value.trim() : '';

  return {
    formType: normalizedFormType,
    branchingEnabled:
      typeof safeSurvey.branchingEnabled === 'boolean'
        ? safeSurvey.branchingEnabled
        : defaults.branchingEnabled,
    quotaEnabled:
      typeof safeSurvey.quotaEnabled === 'boolean' ? safeSurvey.quotaEnabled : defaults.quotaEnabled,
    duplicateCheckEnabled:
      typeof safeSurvey.duplicateCheckEnabled === 'boolean'
        ? safeSurvey.duplicateCheckEnabled
        : defaults.duplicateCheckEnabled,
    slotDuplicateCheckEnabled:
      typeof safeSurvey.slotDuplicateCheckEnabled === 'boolean'
        ? safeSurvey.slotDuplicateCheckEnabled
        : defaults.slotDuplicateCheckEnabled,
    oneSlotPerPersonEnabled:
      typeof safeSurvey.oneSlotPerPersonEnabled === 'boolean'
        ? safeSurvey.oneSlotPerPersonEnabled
        : defaults.oneSlotPerPersonEnabled,
    applicantListView:
      typeof safeSurvey.applicantListView === 'boolean'
        ? safeSurvey.applicantListView
        : defaults.applicantListView,
    processingStatusEnabled:
      typeof safeSurvey.processingStatusEnabled === 'boolean'
        ? safeSurvey.processingStatusEnabled
        : defaults.processingStatusEnabled,
    maxResponses:
      typeof safeSurvey.maxResponses === 'number' && Number.isFinite(safeSurvey.maxResponses)
        ? maxResponses
        : null,
    responseCount,
    opensAt: normalizeDateTimeField(safeSurvey.opensAt),
    closesAt: normalizeDateTimeField(safeSurvey.closesAt),
    applicationGuide: normalizeTextField(safeSurvey.applicationGuide),
    scheduleSummary: normalizeTextField(safeSurvey.scheduleSummary),
    cautionText: normalizeTextField(safeSurvey.cautionText),
    allowResponseEdit:
      typeof safeSurvey.allowResponseEdit === 'boolean' ? safeSurvey.allowResponseEdit : false,
    completionMessage: normalizeTextField(safeSurvey.completionMessage),
    adminNotificationEnabled:
      typeof safeSurvey.adminNotificationEnabled === 'boolean'
        ? safeSurvey.adminNotificationEnabled
        : false,
  };
}

function normalizeSurveyTemplateMetadata(metadata = {}) {
  const safeMetadata =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const templateVersion = Number(safeMetadata.templateVersion);

  return {
    templateId:
      typeof safeMetadata.templateId === 'string' && safeMetadata.templateId.trim()
        ? safeMetadata.templateId.trim()
        : '',
    templateVersion: Number.isFinite(templateVersion) ? Math.max(1, Math.floor(templateVersion)) : null,
    templateCategory:
      typeof safeMetadata.templateCategory === 'string' ? safeMetadata.templateCategory.trim() : '',
    templateType:
      typeof safeMetadata.templateType === 'string' ? safeMetadata.templateType.trim() : '',
    organization:
      typeof safeMetadata.organization === 'string' ? safeMetadata.organization.trim() : '',
    programType:
      typeof safeMetadata.programType === 'string' ? safeMetadata.programType.trim() : '',
    supportsYearCompare: Boolean(safeMetadata.supportsYearCompare),
    supportsFollowUp: Boolean(safeMetadata.supportsFollowUp),
    supportsAssetMapping: Boolean(safeMetadata.supportsAssetMapping),
    defaultFormType:
      typeof safeMetadata.defaultFormType === 'string' ? safeMetadata.defaultFormType.trim() : '',
  };
}

function getPersistableTemplateMetadata(metadata = {}) {
  const normalizedMetadata = normalizeSurveyTemplateMetadata(metadata);

  return Object.entries(normalizedMetadata).reduce((result, [key, value]) => {
    if (value !== '' && value !== null) {
      result[key] = value;
    }

    return result;
  }, {});
}

export function normalizeMaxResponses(value) {
  if (value === '' || value === null || value === undefined) {
    return null;
  }

  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return null;
  }

  return Math.floor(numericValue);
}

function normalizeQuotaNumber(value, fallback = 0) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? Math.max(0, Math.floor(numericValue)) : fallback;
}

// 취소는 기존 사용량을 정확히 한 건 반환하는 작업이다. 0 미만을 0으로 보정하면
// 이미 깨진 운영 데이터를 숨긴 채 응답만 취소할 수 있으므로, 정합성 오류로 중단한다.
export function decrementCancellationCounter(value, label, operationLabel = '신청 취소') {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue < 1) {
    const error = new Error(`${label} 값이 1 미만이거나 올바르지 않아 ${operationLabel}를 중단했습니다.`);
    error.code = 'failed-precondition';
    throw error;
  }

  return Math.floor(numericValue) - 1;
}

function normalizeQuotaId(value, fallback) {
  const normalizedValue = String(value ?? '').trim();
  return normalizedValue || fallback;
}

export function createDefaultAgeQuotaConfig(overrides = {}) {
  const baseConfig = {
    ...DEFAULT_AGE_QUOTA_CONFIG,
    ageGroups: DEFAULT_AGE_QUOTA_CONFIG.ageGroups.map((group) => ({ ...group })),
  };

  const totalTarget = normalizeQuotaNumber(overrides.totalTarget ?? baseConfig.totalTarget, 520);
  const ageGroups = Array.isArray(overrides.ageGroups) ? overrides.ageGroups : baseConfig.ageGroups;
  const targets = ageGroups.reduce((result, ageGroup) => {
    const ageGroupId = normalizeQuotaId(ageGroup.id, createLocalId('age'));
    result[ageGroupId] = 0;
    return result;
  }, {});

  return normalizeAgeQuotaConfig({
    ...baseConfig,
    ...overrides,
    totalTarget,
    ageGroups,
    targets: overrides.targets ?? targets,
  });
}

export function distributeAgeQuotaTargets(config = {}) {
  const normalizedConfig = normalizeAgeQuotaConfig(config);
  const totalTarget = normalizeQuotaNumber(normalizedConfig.totalTarget, 0);
  const groupCount = normalizedConfig.ageGroups.length;
  const baseGroupTarget = groupCount > 0 ? Math.floor(totalTarget / groupCount) : 0;
  let remainingTarget = totalTarget;

  const targets = normalizedConfig.ageGroups.reduce((result, ageGroup, index) => {
    const isLastGroup = index === groupCount - 1;
    const target = isLastGroup ? remainingTarget : Math.min(baseGroupTarget, remainingTarget);
    result[ageGroup.id] = target;
    remainingTarget -= target;
    return result;
  }, {});

  return {
    ...normalizedConfig,
    targets,
  };
}

export function normalizeAgeQuotaConfig(config = {}) {
  const safeConfig = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const fallback = DEFAULT_AGE_QUOTA_CONFIG;
  const ageGroupsSource = Array.isArray(safeConfig.ageGroups) && safeConfig.ageGroups.length > 0
    ? safeConfig.ageGroups
    : fallback.ageGroups;
  const ageGroups = ageGroupsSource.map((group, index) => {
    const minAge = Number(group?.minAge);
    const rawMaxAge = group?.maxAge;
    const maxAge = rawMaxAge === null || rawMaxAge === undefined || rawMaxAge === ''
      ? null
      : Number(rawMaxAge);

    return {
      id: normalizeQuotaId(group?.id, `age_${index + 1}`),
      label: String(group?.label ?? `연령대 ${index + 1}`).trim() || `연령대 ${index + 1}`,
      minAge: Number.isFinite(minAge) ? Math.max(0, Math.floor(minAge)) : 0,
      maxAge: Number.isFinite(maxAge) ? Math.max(0, Math.floor(maxAge)) : null,
    };
  });
  const sourceTargets =
    safeConfig.targets && typeof safeConfig.targets === 'object' && !Array.isArray(safeConfig.targets)
      ? safeConfig.targets
      : {};
  const targets = ageGroups.reduce((result, ageGroup) => {
    result[ageGroup.id] = normalizeQuotaNumber(sourceTargets?.[ageGroup.id], 0);
    return result;
  }, {});

  return {
    enabled: Boolean(safeConfig.enabled),
    totalTarget: normalizeQuotaNumber(safeConfig.totalTarget, 0),
    baseYear: normalizeQuotaNumber(safeConfig.baseYear, new Date().getFullYear()),
    closeMode: Object.values(QUOTA_CLOSE_MODES).includes(safeConfig.closeMode)
      ? safeConfig.closeMode
      : QUOTA_CLOSE_MODES.BLOCK,
    ageGroups,
    targets,
  };
}

export function createEmptyAgeQuotaCounts(config = {}) {
  const normalizedConfig = normalizeAgeQuotaConfig(config);
  return {
    total: 0,
    cells: normalizedConfig.ageGroups.reduce((result, ageGroup) => {
      result[ageGroup.id] = 0;
      return result;
    }, {}),
  };
}

export function normalizeAgeQuotaCounts(counts = {}, config = {}) {
  const emptyCounts = createEmptyAgeQuotaCounts(config);
  const safeCounts = counts && typeof counts === 'object' && !Array.isArray(counts) ? counts : {};

  return {
    ...emptyCounts,
    total: normalizeQuotaNumber(safeCounts.total, emptyCounts.total),
    cells: Object.keys(emptyCounts.cells).reduce((result, ageGroupId) => {
      result[ageGroupId] = normalizeQuotaNumber(safeCounts.cells?.[ageGroupId], 0);
      return result;
    }, {}),
  };
}

export function resolveAgeQuota(input = {}, config = {}) {
  const normalizedConfig = normalizeAgeQuotaConfig(config);
  const rawBirthYear = typeof input === 'object' && input !== null ? input.birthYear : input;
  const trimmedBirthYear = typeof rawBirthYear === 'string' ? rawBirthYear.trim() : rawBirthYear;
  const birthYear =
    trimmedBirthYear === '' || trimmedBirthYear === null || trimmedBirthYear === undefined
      ? NaN
      : Number(trimmedBirthYear);
  const age = Number.isFinite(birthYear) ? normalizedConfig.baseYear - Math.floor(birthYear) : null;
  const ageGroup = Number.isFinite(age)
    ? normalizedConfig.ageGroups.find((group) =>
        age >= group.minAge && (group.maxAge === null || age <= group.maxAge),
      ) ?? null
    : null;

  if (!ageGroup || !Number.isFinite(age) || age < 0) {
    return {
      valid: false,
      birthYear: Number.isFinite(birthYear) ? Math.floor(birthYear) : null,
      age,
      ageGroup,
    };
  }

  return {
    valid: true,
    birthYear: Math.floor(birthYear),
    age,
    ageGroup,
  };
}

export function buildAgeQuotaDashboard(config = {}, counts = {}) {
  const normalizedConfig = normalizeAgeQuotaConfig(config);
  const normalizedCounts = normalizeAgeQuotaCounts(counts, normalizedConfig);
  const rows = normalizedConfig.ageGroups.map((ageGroup, ageGroupIndex) => {
    const target = normalizeQuotaNumber(normalizedConfig.targets?.[ageGroup.id], 0);
    const current = normalizeQuotaNumber(normalizedCounts.cells?.[ageGroup.id], 0);
    const percent = target > 0 ? Math.round((current / target) * 100) : 0;
    const shortage = Math.max(0, target - current);
    const status =
      target > 0 && current > target
        ? '초과응답'
        : target > 0 && current >= target
          ? '마감'
          : percent >= 80
            ? '진행중'
            : '부족';

    return {
      ageGroupId: ageGroup.id,
      ageGroupLabel: ageGroup.label,
      ageGroupIndex,
      current,
      target,
      percent,
      shortage,
      status,
    };
  });
  const targetTotal = rows.reduce((sum, row) => sum + row.target, 0);
  const currentTotal = normalizedCounts.total || rows.reduce((sum, row) => sum + row.current, 0);
  const shortageRows = rows
    .filter((row) => row.shortage > 0)
    .sort((first, second) => {
      if (second.shortage !== first.shortage) {
        return second.shortage - first.shortage;
      }

      if (first.percent !== second.percent) {
        return first.percent - second.percent;
      }

      return first.ageGroupIndex - second.ageGroupIndex;
    });

  return {
    config: normalizedConfig,
    counts: normalizedCounts,
    rows,
    currentTotal,
    targetTotal,
    percent: targetTotal > 0 ? Math.round((currentTotal / targetTotal) * 100) : 0,
    overQuotaCount: rows.reduce((sum, row) => sum + Math.max(0, row.current - row.target), 0),
    closedCellCount: rows.filter((row) => row.target > 0 && row.current >= row.target).length,
    shortageRows,
    shortageTop: shortageRows.slice(0, 5),
  };
}

export function isQuotaReached(survey = {}) {
  const normalizedConfiguration = normalizeSurveyConfiguration(survey);

  if (!normalizedConfiguration.quotaEnabled || !normalizedConfiguration.maxResponses) {
    return false;
  }

  return normalizedConfiguration.responseCount >= normalizedConfiguration.maxResponses;
}

export function getEffectiveSurveyStatus(survey = {}) {
  const safeSurvey =
    survey && typeof survey === 'object' && !Array.isArray(survey) ? survey : {};

  if (safeSurvey.deleted || safeSurvey.status === SURVEY_STATUSES.DELETED) {
    return SURVEY_STATUSES.DELETED;
  }

  if (isQuotaReached(survey)) {
    return SURVEY_STATUSES.CLOSED;
  }

  return normalizeSurveyStatus(safeSurvey.status);
}

export function getQuotaSummary(survey = {}) {
  const normalizedConfiguration = normalizeSurveyConfiguration(survey);

  return {
    quotaEnabled: normalizedConfiguration.quotaEnabled,
    responseCount: normalizedConfiguration.responseCount,
    maxResponses: normalizedConfiguration.maxResponses,
    isFull: isQuotaReached({
      ...survey,
      ...normalizedConfiguration,
    }),
  };
}

// responseCount는 신청형에서 취소 transaction과 함께 감소하는 현재 정원 점유 수다.
// 일반 설문의 응답 이력 수와 같은 표현으로 보이지 않도록, 화면은 formType에 맞춰
// 기존 schema 판별 기준만 사용해 문구를 결정한다.
export function getSurveyCountDisplay(survey = {}) {
  const quotaSummary = getQuotaSummary(survey);
  const count = quotaSummary.responseCount;

  if (isApplicationFormType(survey.formType)) {
    return quotaSummary.quotaEnabled && quotaSummary.maxResponses
      ? `현재 신청 ${count}건 / 정원 ${quotaSummary.maxResponses}건`
      : `현재 신청 ${count}건`;
  }

  return quotaSummary.quotaEnabled && quotaSummary.maxResponses
    ? `응답 ${count}건 / 최대 ${quotaSummary.maxResponses}건`
    : `응답 ${count}건 / 제한 없음`;
}

function toComparableTime(value) {
  if (!value) {
    return null;
  }

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function formatPublicDateTime(value) {
  const comparableTime = toComparableTime(value);

  if (comparableTime === null) {
    return '';
  }

  return new Date(comparableTime).toLocaleString('ko-KR');
}

export function getReceptionPeriodText(survey = {}) {
  const { opensAt = '', closesAt = '' } = normalizeSurveyConfiguration(survey);

  if (opensAt && closesAt) {
    return `${formatPublicDateTime(opensAt)} ~ ${formatPublicDateTime(closesAt)}`;
  }

  if (opensAt) {
    return `${formatPublicDateTime(opensAt)}부터 접수`;
  }

  if (closesAt) {
    return `${formatPublicDateTime(closesAt)}까지 접수`;
  }

  return '별도 기간 안내 없음';
}

export function getPublicSurveyState(survey = {}, now = Date.now()) {
  const safeSurvey =
    survey && typeof survey === 'object' && !Array.isArray(survey) ? survey : {};
  const normalizedStatus = normalizeSurveyStatus(safeSurvey.status);
  const quotaSummary = getQuotaSummary(safeSurvey);
  const opensAt = toComparableTime(safeSurvey.opensAt);
  const closesAt = toComparableTime(safeSurvey.closesAt);

  if (normalizedStatus === SURVEY_STATUSES.DELETED || safeSurvey.deleted) {
    return {
      key: 'deleted',
      label: '삭제됨',
      message: '삭제되었거나 더 이상 공개되지 않는 설문입니다.',
      canViewForm: false,
      canSubmit: false,
    };
  }

  if (normalizedStatus === SURVEY_STATUSES.DRAFT) {
    return {
      key: 'draft',
      label: isApplicationFormType(safeSurvey.formType) ? '비공개' : '비공개',
      message: getDraftSurveyMessage(safeSurvey.formType),
      canViewForm: false,
      canSubmit: false,
    };
  }

  if (normalizedStatus === SURVEY_STATUSES.CLOSED || quotaSummary.isFull || (closesAt && now > closesAt)) {
    return {
      key: 'closed',
      label: isApplicationFormType(safeSurvey.formType) ? '접수 마감' : '응답 마감',
      message: getClosedSurveyMessage(safeSurvey.formType),
      canViewForm: false,
      canSubmit: false,
    };
  }

  if (opensAt && now < opensAt) {
    return {
      key: 'scheduled',
      label: isApplicationFormType(safeSurvey.formType) ? '접수 예정' : '응답 예정',
      message: isApplicationFormType(safeSurvey.formType)
        ? '접수 예정입니다.'
        : '응답 예정입니다.',
      canViewForm: false,
      canSubmit: false,
    };
  }

  return {
    key: 'open',
    label: isApplicationFormType(safeSurvey.formType) ? '접수 중' : '응답 진행 중',
    message: isApplicationFormType(safeSurvey.formType)
      ? '현재 접수 중입니다.'
      : '현재 응답을 받고 있습니다.',
    canViewForm: true,
    canSubmit: true,
  };
}

export function formatScaleAnswer(answer, question = {}) {
  const scaleConfig = getScaleQuestionConfig(question);
  const normalizedAnswer = String(answer ?? '').trim();

  if (!scaleConfig || !normalizedAnswer) {
    return normalizedAnswer;
  }

  const numericValue = Number(normalizedAnswer);

  if (!Number.isFinite(numericValue)) {
    return normalizedAnswer;
  }

  if (numericValue === scaleConfig.min && scaleConfig.minLabel) {
    return `${numericValue} (${scaleConfig.minLabel})`;
  }

  if (numericValue === scaleConfig.max && scaleConfig.maxLabel) {
    return `${numericValue} (${scaleConfig.maxLabel})`;
  }

  if (scaleConfig.preset === 'nps10') {
    if (numericValue <= 6) {
      return `${numericValue} (추천 의향 낮음)`;
    }

    if (numericValue <= 8) {
      return `${numericValue} (추천 의향 보통)`;
    }

    return `${numericValue} (추천 의향 높음)`;
  }

  return normalizedAnswer;
}

function normalizeOptionCapacity(value) {
  if (value === '' || value === null || value === undefined) {
    return null;
  }

  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return null;
  }

  return Math.floor(numericValue);
}

function normalizeSlotText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function normalizeSlotSortOrder(value, fallbackOrder = 1) {
  const numericValue = Number(value);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return fallbackOrder;
  }

  return Math.floor(numericValue);
}

export function buildOptionQuotaKey(questionId, optionValue) {
  return `${questionId}::${optionValue}`;
}

export function normalizeOptionQuotaCounts(optionQuotaCounts = {}) {
  if (!optionQuotaCounts || typeof optionQuotaCounts !== 'object' || Array.isArray(optionQuotaCounts)) {
    return {};
  }

  return Object.entries(optionQuotaCounts).reduce((result, [key, value]) => {
    const normalizedValue = Number(value);

    if (typeof key === 'string' && key.trim() && Number.isFinite(normalizedValue) && normalizedValue >= 0) {
      result[key] = Math.floor(normalizedValue);
    }

    return result;
  }, {});
}

export function getQuestionOptionItems(question = {}, optionQuotaCounts = {}) {
  const normalizedQuestion = normalizeQuestion(question);
  const normalizedCounts = normalizeOptionQuotaCounts(optionQuotaCounts);

  return normalizedQuestion.options.map((optionLabel) => {
    const optionSetting = normalizedQuestion.optionSettings?.[optionLabel] ?? {};
    const capacity = normalizeOptionCapacity(optionSetting.capacity);
    const currentCount = normalizedCounts[buildOptionQuotaKey(normalizedQuestion.id, optionLabel)] ?? 0;
    const remainingCount = capacity ? Math.max(0, capacity - currentCount) : null;
    const isClosed = Boolean(capacity) && currentCount >= capacity;

    return {
      label:
        normalizedQuestion.type === QUESTION_TYPES.APPLICATION_SLOT_CHOICE
          ? optionSetting.title || optionLabel
          : optionLabel,
      value: optionLabel,
      capacity,
      currentCount,
      remainingCount,
      isClosed,
      title: optionSetting.title || optionLabel,
      date: optionSetting.date || '',
      time: optionSetting.time || '',
      place: optionSetting.place || '',
      ageGroup: optionSetting.ageGroup || '',
      sortOrder: normalizeSlotSortOrder(optionSetting.sortOrder, 1),
    };
  }).sort((first, second) => {
    if (normalizedQuestion.type !== QUESTION_TYPES.APPLICATION_SLOT_CHOICE) {
      return 0;
    }

    return first.sortOrder - second.sortOrder;
  });
}

export function isOptionQuotaQuestion(question = {}) {
  const normalizedQuestion = normalizeQuestion(question);

  if (
    normalizedQuestion.type !== QUESTION_TYPES.SINGLE_CHOICE &&
    normalizedQuestion.type !== QUESTION_TYPES.DROPDOWN &&
    normalizedQuestion.type !== QUESTION_TYPES.APPLICATION_SLOT_CHOICE
  ) {
    return false;
  }

  return Object.keys(normalizedQuestion.optionSettings ?? {}).length > 0;
}

function createDefaultSection(index = 0) {
  return {
    id: createSectionId(),
    title: `섹션 ${index + 1}`,
    description: '',
    pageEndAction: 'next',
    pageEndTargetSectionId: '',
    visibilityConditions: [],
    visibilityCombinator: CONDITION_COMBINATORS.AND,
    terminationEnabled: false,
    terminationConditions: [],
    terminationCombinator: CONDITION_COMBINATORS.AND,
    terminationMessage: '',
  };
}

export function normalizeSurveySection(section = {}, index = 0) {
  const fallbackSection = createDefaultSection(index);

  return {
    id:
      typeof section.id === 'string' && section.id.trim()
        ? section.id.trim()
        : fallbackSection.id,
    key: section.key?.trim?.() ?? '',
    pageId: section.pageId?.trim?.() ?? '',
    pageKey: section.pageKey?.trim?.() ?? '',
    title:
      typeof section.title === 'string'
        ? section.title.trim()
        : fallbackSection.title,
    description: section.description?.trim?.() ?? '',
    pageEndAction:
      typeof section.pageEndAction === 'string' && section.pageEndAction.trim()
        ? section.pageEndAction.trim()
        : fallbackSection.pageEndAction,
    pageEndTargetSectionId: section.pageEndTargetSectionId?.trim?.() ?? '',
    visibilityConditions: Array.isArray(section.visibilityConditions)
      ? section.visibilityConditions
          .map((condition) => normalizeBranchCondition(condition))
          .filter((condition) => condition.questionId)
      : [],
    visibilityCombinator: normalizeConditionCombinator(section.visibilityCombinator),
    terminationEnabled: Boolean(section.terminationEnabled),
    terminationConditions: Array.isArray(section.terminationConditions)
      ? section.terminationConditions
          .map((condition) => normalizeBranchCondition(condition))
          .filter((condition) => condition.questionId)
      : [],
    terminationCombinator: normalizeConditionCombinator(section.terminationCombinator),
    terminationMessage: section.terminationMessage?.trim?.() ?? '',
  };
}

export function normalizeSurveySections(sections = [], questions = []) {
  const normalizedSections =
    Array.isArray(sections) && sections.length > 0
      ? sections.map((section, index) => normalizeSurveySection(section, index))
      : [createDefaultSection(0)];

  const normalizedQuestions = normalizeQuestions(questions);

  if (normalizedQuestions.length === 0) {
    return normalizedSections;
  }

  const sectionIds = new Set(normalizedSections.map((section) => section.id));
  const hasAssignedQuestion = normalizedQuestions.some((question) => sectionIds.has(question.sectionId));

  if (!hasAssignedQuestion && normalizedSections.length === 1) {
    return normalizedSections;
  }

  return normalizedSections;
}

export function alignQuestionsToSections(questions = [], sections = []) {
  const normalizedQuestions = normalizeQuestions(questions);
  const normalizedSections = normalizeSurveySections(sections, normalizedQuestions);
  const validSectionIds = new Set(normalizedSections.map((section) => section.id));
  const sectionAliasToId = normalizedSections.reduce((result, section) => {
    [section.id, section.key, section.pageId, section.pageKey].forEach((alias) => {
      if (alias) {
        result.set(alias, section.id);
      }
    });

    return result;
  }, new Map());
  const defaultSectionId = normalizedSections[0]?.id ?? '';

  return normalizedQuestions.map((question) => {
    const resolvedSectionId =
      sectionAliasToId.get(question.sectionId) ??
      sectionAliasToId.get(question.pageId) ??
      sectionAliasToId.get(question.sectionKey) ??
      sectionAliasToId.get(question.pageKey) ??
      '';

    return {
      ...question,
      sectionId: validSectionIds.has(resolvedSectionId) ? resolvedSectionId : defaultSectionId,
    };
  });
}

// ─── 개인정보 탐지 ─────────────────────────────────────────────────────────
// EMAIL/PHONE 타입 또는 제목 키워드로 PII 수집 질문을 탐지합니다.
// DESCRIPTION_BLOCK, SECTION_TITLE은 응답 수집 질문이 아니므로 제외합니다.
const PRIVACY_PII_KEYWORDS = [
  '이름', '성명', '성함',
  '연락처', '전화', '휴대폰', '핸드폰', '전화번호', '휴대전화',
  '이메일', '메일',
  '생년월일', '생일', '출생일', '출생연도',
  '나이', '연령',
  '주소', '거주지',
  '보호자', '부모', '법정대리인', '긴급연락처',
  '주민등록', '계좌', '신분증', '여권',
];

const PRIVACY_CONSENT_KEYWORDS = ['개인정보', '동의', '정보 수집', '정보수집'];

const INHERENTLY_PII_TYPES = new Set([QUESTION_TYPES.EMAIL, QUESTION_TYPES.PHONE]);

const NON_RESPONSE_TYPE_SET = new Set([
  QUESTION_TYPES.DESCRIPTION_BLOCK,
  QUESTION_TYPES.SECTION_TITLE,
]);

/**
 * 질문 목록에서 PII 수집 질문과 개인정보 동의 문항을 탐지합니다.
 * @returns {{ hasPiiQuestions: boolean, piiQuestions: object[], hasConsentQuestion: boolean, consentQuestions: object[] }}
 */
export function detectPrivacyQuestions(questions = []) {
  const questionList = Array.isArray(questions) ? questions : [];

  const piiQuestions = questionList.filter((q) => {
    if (!q) return false;
    const type = normalizeQuestionType(q.type);
    if (NON_RESPONSE_TYPE_SET.has(type)) return false;
    if (INHERENTLY_PII_TYPES.has(type)) return true;
    const title = String(q.title ?? '').toLowerCase();
    return PRIVACY_PII_KEYWORDS.some((kw) => title.includes(kw.toLowerCase()));
  });

  const consentQuestions = questionList.filter((q) => {
    if (!q) return false;
    const type = normalizeQuestionType(q.type);
    if (type === QUESTION_TYPES.CONSENT_CHECKBOX) return true;
    const title = String(q.title ?? '').toLowerCase();
    return PRIVACY_CONSENT_KEYWORDS.some((kw) => title.includes(kw.toLowerCase()));
  });

  return {
    hasPiiQuestions: piiQuestions.length > 0,
    piiQuestions,
    hasConsentQuestion: consentQuestions.length > 0,
    consentQuestions,
  };
}

// answers[] 저장 시점 보호(마스킹+KMS 암호화) 대상 타입. detectPrivacyQuestions()의 판정 대상보다
// 의도적으로 좁다 — 단일/다중선택형 인구통계 문항("연령대", "거주 지역" 등)은 surveyAnalytics.js/
// statisticsExcel.js가 answers[]를 원문 그대로 읽어 분포를 계산하므로, 저장 시점에 마스킹하면
// 통계가 조용히 깨진다. 자유서술형(신원 식별) 문항만 대상으로 좁혀 그 위험을 피한다.
const ANSWER_PII_ELIGIBLE_TYPES = new Set([
  QUESTION_TYPES.SHORT_TEXT,
  QUESTION_TYPES.LONG_TEXT,
  QUESTION_TYPES.EMAIL,
  QUESTION_TYPES.PHONE,
  QUESTION_TYPES.DATE,
]);

/**
 * 자유서술형 신원 식별 문항(이름/연락처/생년월일/이메일/주소 등)의 questionId만 추려낸다.
 * @returns {Set<string>}
 */
export function identifyAnswerPiiQuestionIds(questions = []) {
  const questionList = Array.isArray(questions) ? questions : [];
  return new Set(
    questionList
      .filter((q) => {
        if (!q) return false;
        const type = normalizeQuestionType(q.type);
        if (!ANSWER_PII_ELIGIBLE_TYPES.has(type)) return false;
        if (INHERENTLY_PII_TYPES.has(type)) return true;
        const title = String(q.title ?? '').toLowerCase();
        return PRIVACY_PII_KEYWORDS.some((kw) => title.includes(kw.toLowerCase()));
      })
      .map((q) => q.id),
  );
}

/**
 * identifyAnswerPiiQuestionIds()가 고른 문항 중 실제로 값이 채워진 답변만 골라
 * piiProtection.js의 protectAnswerFields()에 넘길 평문 목록을 만든다.
 * (piiProtection.js는 이 파일을 import하지 않는다 — surveys.js가 이미 piiProtection.js를
 * import하므로, 반대 방향 import를 추가하면 순환 참조가 생긴다. 그래서 문항 스키마 조회는
 * 항상 이 파일 쪽에서 미리 끝내고, 순수 값 목록만 넘긴다.)
 */
function buildAnswerPiiTargets(questions, piiQuestionIds, answers) {
  if (!piiQuestionIds || piiQuestionIds.size === 0) return [];
  const questionMap = new Map((Array.isArray(questions) ? questions : []).map((q) => [q.id, q]));
  const targets = [];

  (Array.isArray(answers) ? answers : []).forEach((answerItem) => {
    if (!answerItem || !piiQuestionIds.has(answerItem.questionId)) return;

    const rawAnswer = answerItem.answer;
    const value = typeof rawAnswer === 'string'
      ? rawAnswer.trim()
      : Array.isArray(rawAnswer)
        ? rawAnswer.join(', ').trim()
        : '';
    if (!value) return;

    const question = questionMap.get(answerItem.questionId);
    targets.push({
      questionId: answerItem.questionId,
      value,
      questionTitle: question?.title ?? answerItem.questionTitle ?? '',
      questionType: question?.type ?? answerItem.questionType ?? '',
    });
  });

  return targets;
}

/**
 * answers[] 중 PII 대상 문항 하나를 저장용으로 변환한다(순수 함수, Firestore 의존 없음).
 *
 * 2026-07-14 수정: KMS 암호문(answerFieldsPii.fields.values[questionId])이 실제로 있을 때만
 * 원문을 마스킹값으로 대체한다. Cloud Functions가 배포되지 않아(Spark 플랜) 암호화가 항상
 * 실패하는 현재 상태에서 무조건 마스킹값으로 대체하면, 원문이 answers[]에도 answersPii
 * 암호문에도 남지 않아 영구히 복구 불가능해진다(2026-07-12 커밋 이후 응답에서 실제 발생한
 * 결함 — docs/admin-original-pii-export-fix.md 참고). 암호화가 안 됐을 때는 원문을 그대로
 * 저장하고, 화면·다운로드 마스킹은 표시/다운로드 시점에 role 기반으로 적용한다.
 * @param {{questionId: string, answer: unknown}} answerItem
 * @param {Set<string>} answerPiiQuestionIds
 * @param {{maskedByQuestionId: Record<string, string>, fields: {values?: Record<string,string>}|null}} answerFieldsPii
 */
export function resolveProtectedAnswerItem(answerItem, answerPiiQuestionIds, answerFieldsPii) {
  if (!answerItem || !answerPiiQuestionIds.has(answerItem.questionId)) return answerItem;
  const hasCiphertext = Boolean(answerFieldsPii.fields?.values?.[answerItem.questionId]);
  if (!hasCiphertext) return { ...answerItem, piiProtected: false };
  const masked = answerFieldsPii.maskedByQuestionId[answerItem.questionId];
  if (masked === undefined) return { ...answerItem, piiProtected: false };
  return { ...answerItem, answer: masked, piiProtected: true };
}

/**
 * respondent 문서에 저장할 PII 관련 필드 묶음을 만든다(순수 함수, Firestore 의존 없음).
 *
 * 2026-07-14 수정: respondentPii.piiProtected(KMS 암호화 성공 여부)가 true일 때만 마스킹
 * 미리보기를 최종 저장값으로 쓴다. false면(Cloud Functions 미배포로 암호화가 항상 실패하는
 * 현재 상태 포함) applicantIdentity의 원문을 그대로 저장한다 — 기존(2026-07-12 이전) 동작과
 * 동일. 화면 마스킹(목록)과 다운로드 마스킹(role 기반)은 이 값을 읽는 쪽에서 별도로 적용한다.
 * @param {{name: string, phone: string, birthDate: string}} applicantIdentity
 * @param {{nameMasked: string, phoneMasked: string, birthDateMasked: string, encrypted: object|null, piiProtected: boolean}} respondentPii
 */
export function buildRespondentPiiFields(applicantIdentity, respondentPii) {
  return {
    applicantNameMasked: respondentPii.nameMasked,
    applicantPhoneMasked: respondentPii.phoneMasked,
    applicantBirthDateMasked: respondentPii.birthDateMasked,
    applicantName: respondentPii.piiProtected ? null : applicantIdentity.name,
    applicantPhone: respondentPii.piiProtected ? null : applicantIdentity.phone,
    applicantBirthDate: respondentPii.piiProtected ? null : applicantIdentity.birthDate,
    applicantPii: respondentPii.encrypted,
    piiProtected: respondentPii.piiProtected,
    respondentName: respondentPii.piiProtected ? respondentPii.nameMasked : applicantIdentity.name,
    respondentPhone: respondentPii.piiProtected ? respondentPii.phoneMasked : applicantIdentity.phone,
  };
}

/**
 * 저장 직전 최종 검증(순수 함수, Firestore 의존 없음).
 *
 * 최상위 원칙: "마스킹값만 저장하고 제출 성공은 절대 허용하지 않는다." 원본 입력(이름/
 * 연락처/생년월일/answers[] PII 문항 — 주소 포함)이 존재했다면, 저장 객체에도 다음 둘 중
 * 하나로 반드시 보존되어야 한다:
 *   (a) 평문 그대로 저장됨(piiProtected가 false인 현재 Hosting 경로의 기본 동작), 또는
 *   (b) KMS 암호문(applicantPii/answers[].piiProtected)으로 복구 가능하게 보존됨
 *       (piiProtected가 true인 향후 Functions 경로)
 * 둘 중 어느 쪽도 아니면(원본은 있었는데 마스킹값 또는 결측만 남았다면) violations에
 * 기록한다 — 호출부는 이 경우 Firestore 쓰기를 아예 진행하지 않아야 한다.
 *
 * @param {{name: string, phone: string, birthDate: string}} applicantIdentity - 저장 전 추출한 원문
 * @param {ReturnType<typeof buildRespondentPiiFields>} respondentPiiFields - 저장하려는 respondent 필드
 * @param {Array<{questionId: string, answer: unknown}>} rawAnswers - 마스킹 적용 전 원문 answers[]
 * @param {Array<{questionId: string, answer: unknown, piiProtected?: boolean}>} protectedAnswers - 저장하려는 answers[]
 * @param {Set<string>} answerPiiQuestionIds
 * @returns {{ ok: boolean, violations: string[] }}
 */
export function verifyOriginalPreservedBeforeSave({
  applicantIdentity,
  respondentPiiFields,
  rawAnswers,
  protectedAnswers,
  answerPiiQuestionIds,
}) {
  const violations = [];
  const isCiphertextBacked = respondentPiiFields.piiProtected === true && Boolean(respondentPiiFields.applicantPii);

  const checkIdentityField = (label, originalValue, savedPlainValue) => {
    const hadOriginal = Boolean(String(originalValue ?? '').trim());
    if (!hadOriginal) return;
    const preservedAsPlain = String(savedPlainValue ?? '') === String(originalValue);
    if (!preservedAsPlain && !isCiphertextBacked) violations.push(label);
  };

  checkIdentityField('applicantName', applicantIdentity?.name, respondentPiiFields.applicantName);
  checkIdentityField('applicantPhone', applicantIdentity?.phone, respondentPiiFields.applicantPhone);
  checkIdentityField('applicantBirthDate', applicantIdentity?.birthDate, respondentPiiFields.applicantBirthDate);

  const savedByQuestionId = new Map(
    (Array.isArray(protectedAnswers) ? protectedAnswers : [])
      .filter((item) => item?.questionId)
      .map((item) => [item.questionId, item]),
  );

  (Array.isArray(rawAnswers) ? rawAnswers : []).forEach((originalItem) => {
    if (!originalItem || !answerPiiQuestionIds?.has(originalItem.questionId)) return;
    const originalAnswer = originalItem.answer;
    const hadOriginal = Array.isArray(originalAnswer)
      ? originalAnswer.length > 0
      : Boolean(String(originalAnswer ?? '').trim());
    if (!hadOriginal) return;

    const savedItem = savedByQuestionId.get(originalItem.questionId);
    const preservedAsPlain =
      Boolean(savedItem) && JSON.stringify(savedItem.answer) === JSON.stringify(originalAnswer);
    const preservedAsCiphertext = Boolean(savedItem?.piiProtected);
    if (!preservedAsPlain && !preservedAsCiphertext) {
      violations.push(`answers.${originalItem.questionId}`);
    }
  });

  return { ok: violations.length === 0, violations };
}

/**
 * 공개 전 개인정보 동의 문항 필수 검증.
 * PII 질문이 있는데 동의 문항이 없으면 invalid를 반환합니다.
 * @returns {{ valid: boolean, hasPii: boolean, hasConsent: boolean, warnings: string[] }}
 */
export function validatePrivacyConsent(questions = []) {
  const { hasPiiQuestions, piiQuestions, hasConsentQuestion } = detectPrivacyQuestions(questions);

  if (!hasPiiQuestions) {
    return { valid: true, hasPii: false, hasConsent: hasConsentQuestion, warnings: [] };
  }

  if (hasConsentQuestion) {
    return { valid: true, hasPii: true, hasConsent: true, warnings: [] };
  }

  const labelList = piiQuestions
    .slice(0, 3)
    .map((q) => `"${String(q.title ?? '').slice(0, 20) || '제목 없음'}"`)
    .join(', ');
  const overflow = piiQuestions.length > 3 ? ` 외 ${piiQuestions.length - 3}개` : '';

  return {
    valid: false,
    hasPii: true,
    hasConsent: false,
    warnings: [
      `개인정보 수집 질문(${labelList}${overflow})이 있지만 개인정보 동의 문항이 없습니다.`,
      '공개 전 질문 목록에 "개인정보 수집·이용 동의" 체크박스(CONSENT_CHECKBOX 타입) 문항을 추가해주세요.',
    ],
  };
}
// ─────────────────────────────────────────────────────────────────────────────

export function sanitizeSurveyQuestions(questions = [], { strict = true } = {}) {
  if (process.env.NODE_ENV !== 'production' && !strict) {
    const selectableWithFewOptions = (Array.isArray(questions) ? questions : []).filter((q) => {
      const type = normalizeQuestionType(q?.type);
      return (
        isSelectableQuestionType(type) &&
        sanitizeQuestionOptions(q?.options).length < 2
      );
    });

    if (selectableWithFewOptions.length > 0) {
      console.groupCollapsed('[Survey Sanitize] 선택형 질문 options 부족 (렌더링 단계 — 저장/공개 시 차단됨)');
      selectableWithFewOptions.forEach((q) => {
        console.warn({
          id: q?.id,
          type: q?.type,
          title: q?.title,
          options: q?.options,
          optionsAfterSanitize: sanitizeQuestionOptions(q?.options),
        });
      });
      console.groupEnd();
    }
  }

  const normalizedQuestions = normalizeQuestions(questions);
  const questionIds = new Set(normalizedQuestions.map((question) => question.id));
  const normalizedQuestionsWithSafeBranches = normalizedQuestions.map((question) => {
    const safeRules = (question.branching?.rules ?? []).map((rule) => {
      if (
        rule.action !== BRANCH_ACTIONS.GO_TO ||
        !rule.targetQuestionId ||
        rule.targetQuestionId === question.id ||
        !questionIds.has(rule.targetQuestionId)
      ) {
        return {
          ...rule,
          action: rule.action === BRANCH_ACTIONS.GO_TO ? BRANCH_ACTIONS.NEXT : rule.action,
          targetQuestionId: '',
          targetType: '',
        };
      }

      return rule;
    });
    const safeFallbackTargetQuestionId =
      question.branching?.fallbackAction === BRANCH_ACTIONS.GO_TO &&
      question.branching?.fallbackTargetQuestionId &&
      question.branching.fallbackTargetQuestionId !== question.id &&
      questionIds.has(question.branching.fallbackTargetQuestionId)
        ? question.branching.fallbackTargetQuestionId
        : '';

    return {
      ...question,
      branching: {
        enabled: Boolean(question.branching?.enabled) && safeRules.some((rule) => rule.action !== BRANCH_ACTIONS.NEXT),
        rules: safeRules,
        fallbackAction: safeFallbackTargetQuestionId
          ? question.branching?.fallbackAction
          : BRANCH_ACTIONS.NEXT,
        fallbackTargetQuestionId: safeFallbackTargetQuestionId,
      },
    };
  });

  return normalizedQuestionsWithSafeBranches.reduce((result, normalizedQuestion, index) => {
    const hasAnyContent =
      normalizedQuestion.title ||
      normalizedQuestion.description ||
      normalizedQuestion.options.length > 0;

    if (!hasAnyContent) {
      return result;
    }

    if (!normalizedQuestion.title && !normalizedQuestion.description) {
      if (strict) throw new Error(`질문 ${index + 1}의 제목 또는 설명을 입력해주세요.`);
      return result;
    }

    if (!isNonResponseQuestionType(normalizedQuestion.type) && !normalizedQuestion.title) {
      if (strict) throw new Error(`질문 ${index + 1}의 제목을 입력해주세요.`);
      return result;
    }

    if (
      isSelectableQuestionType(normalizedQuestion.type) &&
      normalizedQuestion.options.length < 2
    ) {
      if (strict) throw new Error(`질문 ${index + 1}의 선택지는 최소 2개 이상이어야 합니다.`);
      return result;
    }

    if (isScaleQuestionType(normalizedQuestion.type)) {
      const scaleConfig = getScaleQuestionConfig(normalizedQuestion);

      if (!scaleConfig || scaleConfig.max <= scaleConfig.min) {
        if (strict) throw new Error(`질문 ${index + 1}의 척도 범위를 다시 확인해주세요.`);
        return result;
      }
    }

    if (normalizedQuestion.type === QUESTION_TYPES.APPLICATION_SLOT_CHOICE) {
      const hasInvalidSlot = normalizedQuestion.options.some((optionLabel) => {
        const slotSetting = normalizedQuestion.optionSettings?.[optionLabel] ?? {};
        return !slotSetting.title || !slotSetting.date || !slotSetting.time || !slotSetting.capacity;
      });

      if (hasInvalidSlot) {
        if (strict) throw new Error(
          `질문 ${index + 1}의 신청 슬롯은 제목, 날짜, 시간, 정원을 모두 입력해주세요.`,
        );
        return result;
      }
    }

    if (
      normalizedQuestion.type === QUESTION_TYPES.CONSENT_CHECKBOX &&
      !normalizedQuestion.title
    ) {
      if (strict) throw new Error(`질문 ${index + 1}의 동의 문구를 입력해주세요.`);
      return result;
    }

    result.push(normalizedQuestion);
    return result;
  }, []);
}

export function sanitizeSurveySections(sections = [], questions = []) {
  const normalizedQuestions = alignQuestionsToSections(questions, sections);
  const normalizedSections = normalizeSurveySections(sections, normalizedQuestions);

  return normalizedSections;
}

async function waitForSurveyDocument(surveyId, maxAttempts = 6, delayMs = 250) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let snapshot;

    try {
      snapshot = await getDoc(doc(db, 'surveys', surveyId));
    } catch (error) {
      logFirestoreReadDenied(`surveys/${surveyId}`, error);
      throw error;
    }

    if (snapshot.exists()) {
      return mapSurveyDoc(snapshot);
    }

    await new Promise((resolve) => {
      setTimeout(resolve, delayMs);
    });
  }

  return null;
}

export async function waitForSurveyById(surveyId, maxAttempts = 6, delayMs = 250) {
  ensureFirestoreReady();
  const survey = await waitForSurveyDocument(surveyId, maxAttempts, delayMs);
  return hydrateSurveyQuotaData(survey);
}

function mapSurveyDoc(snapshot) {
  const data = snapshot.data();
  const normalizedConfiguration = normalizeSurveyConfiguration(data);
  const normalizedQuestions = alignQuestionsToSections(data.questions, data.sections);
  const normalizedDraftQuestions = alignQuestionsToSections(
    Array.isArray(data.draftQuestions) ? data.draftQuestions : data.questions,
    data.sections,
  );
  const normalizedSections = normalizeSurveySections(data.sections, normalizedQuestions);
  const optionQuotaCounts = normalizeOptionQuotaCounts(data.optionQuotaCounts);
  const ownerUid = data.ownerUid ?? data.createdByUid ?? data.ownerId ?? data.userId ?? data.createdBy?.uid ?? '';
  const createdByUid = data.createdByUid ?? data.createdBy?.uid ?? data.ownerUid ?? data.ownerId ?? data.userId ?? '';
  const ownerEmail = data.ownerEmail ?? data.createdByEmail ?? data.createdBy?.email ?? '';
  const createdByEmail = data.createdByEmail ?? data.createdBy?.email ?? data.ownerEmail ?? '';

  return {
    id: snapshot.id,
    ...data,
    storedStatus: normalizeSurveyStatus(data.status),
    status: getEffectiveSurveyStatus({
      ...data,
      ...normalizedConfiguration,
    }),
    ownerUid,
    createdByUid,
    ownerEmail,
    createdByEmail,
    createdBy: {
      ...(data.createdBy ?? {}),
      uid: data.createdBy?.uid ?? createdByUid,
      email: data.createdBy?.email ?? createdByEmail,
    },
    visibility: normalizeSurveyVisibility(data.visibility),
    questions: normalizedQuestions,
    draftQuestions: normalizedDraftQuestions,
    sections: normalizedSections,
    optionQuotaCounts,
    ...normalizedConfiguration,
  };
}

async function fetchSurveyQuotaData(surveyId) {
  if (!surveyId) {
    return {
      quotaConfig: createDefaultAgeQuotaConfig(),
      quotaCounts: createEmptyAgeQuotaCounts(DEFAULT_AGE_QUOTA_CONFIG),
    };
  }

  const [configSnapshot, countsSnapshot] = await Promise.all([
    getDoc(doc(db, 'surveys', surveyId, 'quotaConfig', 'main')).catch((error) => {
      logFirestoreReadDenied(`surveys/${surveyId}/quotaConfig/main`, error);
      throw error;
    }),
    getDoc(doc(db, 'surveys', surveyId, 'quotaCounts', 'main')).catch((error) => {
      logFirestoreReadDenied(`surveys/${surveyId}/quotaCounts/main`, error);
      throw error;
    }),
  ]);
  const quotaConfig = normalizeAgeQuotaConfig(
    configSnapshot.exists()
      ? configSnapshot.data()
      : createDefaultAgeQuotaConfig(),
  );
  const quotaCounts = normalizeAgeQuotaCounts(
    countsSnapshot.exists() ? countsSnapshot.data() : createEmptyAgeQuotaCounts(quotaConfig),
    quotaConfig,
  );

  return {
    quotaConfig,
    quotaCounts,
  };
}

async function hydrateSurveyQuotaData(survey) {
  if (!survey?.id) {
    return survey;
  }

  const quotaData = await fetchSurveyQuotaData(survey.id);
  return {
    ...survey,
    ...quotaData,
  };
}

export function isDeletedSurvey(survey = {}) {
  return Boolean(survey?.deleted) || normalizeSurveyStatus(survey?.status) === SURVEY_STATUSES.DELETED;
}

export function isPermanentlyDeletedSurvey(survey = {}) {
  return Boolean(survey?.permanentlyDeleted);
}

export function isDeletedSurveyResponse(response = {}, linkedSurvey = null) {
  if (
    response?.deleted ||
    response?.surveyPermanentlyDeleted ||
    response?.surveyDeleted ||
    response?.hiddenFromDefaultList
  ) {
    return true;
  }

  return linkedSurvey ? isDeletedSurvey(linkedSurvey) || isPermanentlyDeletedSurvey(linkedSurvey) : false;
}

export function getDeletedSurveyResponseMeta(response = {}, linkedSurvey = null) {
  const permanentlyDeleted =
    Boolean(response?.surveyPermanentlyDeleted) ||
    (linkedSurvey ? isPermanentlyDeletedSurvey(linkedSurvey) : false);
  const deleted = permanentlyDeleted || isDeletedSurveyResponse(response, linkedSurvey);

  if (response?.deleted) {
    return { deleted, label: '삭제된 응답', className: 'status-chip danger-chip' };
  }

  if (permanentlyDeleted) {
    return { deleted, label: '영구 삭제된 설문', className: 'status-chip danger-chip' };
  }

  if (deleted) {
    return { deleted, label: '삭제된 설문', className: 'status-chip closed-chip' };
  }

  return { deleted: false, label: '정상 설문', className: 'status-chip published-chip' };
}

function filterDeletedResponses(responses = [], includeDeleted = false) {
  const responseList = Array.isArray(responses) ? responses : [];
  return includeDeleted
    ? responseList
    : responseList.filter((response) => !isDeletedSurveyResponse(response));
}

function getSelectedQuotaValues(answer) {
  if (Array.isArray(answer)) {
    return answer.map((item) => String(item ?? '').trim()).filter(Boolean);
  }

  if (answer && typeof answer === 'object') {
    if (Array.isArray(answer.values)) {
      return getSelectedQuotaValues(answer.values);
    }

    if (Array.isArray(answer.selectedValues)) {
      return getSelectedQuotaValues(answer.selectedValues);
    }

    if (typeof answer.value === 'string') {
      return getSelectedQuotaValues(answer.value);
    }
  }

  const normalizedAnswer = String(answer ?? '').trim();
  return normalizedAnswer ? [normalizedAnswer] : [];
}

function sortSurveysByCreatedAtDesc(items = []) {
  return [...items].sort((first, second) => {
    const firstTime = first.createdAt?.toMillis?.() || 0;
    const secondTime = second.createdAt?.toMillis?.() || 0;
    return secondTime - firstTime;
  });
}

function filterDeletedSurveys(items = [], includeDeleted = false) {
  const visibleItems = items.filter((item) => !isPermanentlyDeletedSurvey(item));

  if (includeDeleted) {
    return visibleItems;
  }

  return visibleItems.filter((item) => !isDeletedSurvey(item));
}

function normalizeSurveyTableBlocks(tableBlocks = []) {
  if (!Array.isArray(tableBlocks)) {
    return [];
  }

  return tableBlocks
    .map((block, index) => {
      const columns = Array.isArray(block?.columns)
        ? block.columns.map((column) => String(column ?? '').trim()).filter(Boolean)
        : [];
      const rows = Array.isArray(block?.rows)
        ? block.rows
            .filter((row) => Array.isArray(row))
            .map((row) => columns.map((_, columnIndex) => String(row[columnIndex] ?? '').trim()))
        : [];

      return {
        id:
          typeof block?.id === 'string' && block.id.trim()
            ? block.id.trim()
            : `table-block-${index + 1}`,
        title: typeof block?.title === 'string' ? block.title.trim() : '',
        columns,
        rows,
      };
    })
    .filter((block) => block.columns.length > 0 && block.rows.length > 0);
}

export function getSurveyStatusMeta(status) {
  switch (normalizeSurveyStatus(status)) {
    case SURVEY_STATUSES.DELETED:
      return { label: '삭제됨', className: 'status-chip closed-chip' };
    case SURVEY_STATUSES.DRAFT:
      return { label: '임시저장', className: 'status-chip draft-chip' };
    case SURVEY_STATUSES.CLOSED:
      return { label: '마감', className: 'status-chip closed-chip' };
    case SURVEY_STATUSES.PUBLISHED:
    default:
      return { label: '게시중', className: 'status-chip published-chip' };
  }
}

export async function fetchAdminSurveys(options = {}) {
  ensureFirestoreReady();
  const snapshot = await getDocs(surveysCollection);
  return filterDeletedSurveys(
    sortSurveysByCreatedAtDesc(snapshot.docs.map(mapSurveyDoc)),
    options.includeDeleted,
  );
}

function isSurveyOwnedByUser(survey = {}, userAccess = {}) {
  const uid = String(userAccess.uid ?? '').trim();
  const email = String(userAccess.email ?? '').trim().toLowerCase();

  const ownerUid = String(survey.ownerUid ?? '').trim();
  if (ownerUid) {
    return Boolean(uid && ownerUid === uid);
  }

  return Boolean(
    uid &&
      (survey.createdByUid === uid ||
        survey.ownerId === uid ||
        survey.userId === uid ||
        survey.createdBy?.uid === uid),
  ) || Boolean(
    email &&
      (String(survey.ownerEmail ?? '').trim().toLowerCase() === email ||
        String(survey.createdByEmail ?? '').trim().toLowerCase() === email ||
        String(survey.createdBy?.email ?? '').trim().toLowerCase() === email),
  );
}

function mergeUniqueSurveys(...surveyLists) {
  const surveyById = new Map();

  surveyLists.flat().filter(Boolean).forEach((survey) => {
    if (!surveyById.has(survey.id)) {
      surveyById.set(survey.id, survey);
    }
  });

  return [...surveyById.values()];
}

async function fetchSurveysByConstraint(pathLabel, ...constraints) {
  try {
    const snapshot = await getDocs(query(surveysCollection, ...constraints));
    return snapshot.docs.map(mapSurveyDoc);
  } catch (error) {
    logFirestoreReadDenied(pathLabel, error);
    throw error;
  }
}

export async function fetchManagedSurveys(userAccess = {}, options = {}) {
  ensureFirestoreReady();

  if (canManageAllSurveys(userAccess.role)) {
    return fetchAdminSurveys(options);
  }

  const normalizedEmail = String(userAccess.email ?? '').trim().toLowerCase();

  if ([USER_ROLES.CREATOR, USER_ROLES.VIEWER].includes(userAccess.role) && (userAccess.uid || normalizedEmail)) {
    const queryTasks = [
      fetchSurveysByConstraint('surveys?visibility==organization', where('visibility', '==', SURVEY_VISIBILITIES.ORGANIZATION)),
    ];

    if (userAccess.uid) {
      queryTasks.push(
        fetchSurveysByConstraint('surveys?ownerUid==currentUser', where('ownerUid', '==', userAccess.uid)),
        fetchSurveysByConstraint('surveys?createdByUid==currentUser', where('createdByUid', '==', userAccess.uid)),
        // ownerId/userId: DB에 해당 필드를 가진 문서가 없으므로 쿼리 제거 (불필요한 Firestore read 방지)
        fetchSurveysByConstraint('surveys?createdBy.uid==currentUser', where('createdBy.uid', '==', userAccess.uid)),
      );
    }

    if (normalizedEmail) {
      queryTasks.push(
        fetchSurveysByConstraint('surveys?ownerEmail==currentUser', where('ownerEmail', '==', normalizedEmail)),
        fetchSurveysByConstraint('surveys?createdByEmail==currentUser', where('createdByEmail', '==', normalizedEmail)),
        fetchSurveysByConstraint('surveys?createdBy.email==currentUser', where('createdBy.email', '==', normalizedEmail)),
      );
    }

    const settledResults = await Promise.allSettled(queryTasks);
    const rejectedResults = settledResults.filter((result) => result.status === 'rejected');
    const results = settledResults
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);

    if (results.length === 0 && rejectedResults.length > 0) {
      throw rejectedResults[0].reason;
    }

    // queryTasks[0]은 org 공개 쿼리, queryTasks[1..]이 ownership 쿼리.
    // org 쿼리만 성공하고 ownership 쿼리 전부 거부된 경우 = role/permission 불일치 가능성.
    const ownershipSettled = settledResults.slice(1);
    if (ownershipSettled.length > 0 && ownershipSettled.every((r) => r.status === 'rejected')) {
      logger.warn('[fetchManagedSurveys] 소유 설문 쿼리 전부 거부 — role/permission 불일치 의심', {
        uid: userAccess.uid,
        email: userAccess.email,
        rejectedCount: ownershipSettled.length,
        firstErrorCode: ownershipSettled[0]?.reason?.code,
      });
      options.onPartialResults?.('권한 설정 문제로 일부 설문만 표시될 수 있습니다. 관리자에게 문의하세요.');
    }

    const visibleSurveys = mergeUniqueSurveys(...results).filter(
      (survey) =>
        isSurveyOwnedByUser(survey, userAccess) ||
        normalizeSurveyVisibility(survey.visibility) === SURVEY_VISIBILITIES.ORGANIZATION,
    );

    return filterDeletedSurveys(
      sortSurveysByCreatedAtDesc(visibleSurveys),
      options.includeDeleted,
    );
  }

  if (userAccess.role) {
    try {
      const snapshot = await getDocs(
        query(surveysCollection, where('visibility', '==', SURVEY_VISIBILITIES.ORGANIZATION)),
      );

      return filterDeletedSurveys(
        sortSurveysByCreatedAtDesc(snapshot.docs.map(mapSurveyDoc)),
        options.includeDeleted,
      );
    } catch (error) {
      logFirestoreReadDenied('surveys?visibility==organization', error);
      throw error;
    }
  }

  return [];
}

export async function fetchPublishedSurveys(options = {}) {
  ensureFirestoreReady();
  const snapshot = await getDocs(
    query(surveysCollection, where('status', 'in', [
      SURVEY_STATUSES.PUBLISHED,
      SURVEY_STATUSES.CLOSED,
      ...LEGACY_PUBLISHED_STATUSES,
    ])),
  );

  return filterDeletedSurveys(
    sortSurveysByCreatedAtDesc(snapshot.docs.map(mapSurveyDoc)),
    options.includeDeleted,
  );
}

export async function fetchSurveyById(surveyId, options = {}) {
  ensureFirestoreReady();
  let snapshot;

  try {
    snapshot = await getDoc(doc(db, 'surveys', surveyId));
  } catch (error) {
    logFirestoreReadDenied(`surveys/${surveyId}`, error);
    throw error;
  }

  if (!snapshot.exists()) {
    return null;
  }

  const survey = mapSurveyDoc(snapshot);
  return options.includeQuotaData === false ? survey : hydrateSurveyQuotaData(survey);
}

export async function fetchSharedViewerSurveys(uid) {
  ensureFirestoreReady();
  const surveyIds = await fetchOwnViewerGrantSurveyIds(uid);
  const results = await Promise.allSettled(
    surveyIds.map((surveyId) => fetchSurveyById(surveyId, { includeQuotaData: false })),
  );
  return results
    .filter((result) => result.status === 'fulfilled' && result.value)
    .map((result) => result.value);
}

// P1 permission-denied 재현은 DEV에서만 operation 이름과 Firestore code만 수집한다.
// 주민/직원 식별정보, 응답 원문, 오류 message는 결과에 포함하지 않는다.
export async function diagnoseViewerResultReads({ surveyId, uid }) {
  if (!import.meta.env.DEV) {
    throw new Error('Viewer read diagnostics are available only in development.');
  }

  ensureFirestoreReady();
  const normalizedSurveyId = String(surveyId ?? '').trim();
  const normalizedUid = String(uid ?? '').trim();
  const results = [];
  const exportSurvey = { id: normalizedSurveyId, title: '' };
  const attempt = async (operation, read) => {
    try {
      await read();
      results.push({ operation, status: 'ok' });
    } catch (error) {
      results.push({ operation, status: 'error', code: String(error?.code ?? 'unknown') });
    }
  };

  await attempt('survey', async () => {
    const snapshot = await getDoc(doc(db, 'surveys', normalizedSurveyId));
    // title is used only to reproduce the legacy export fallback query; it is
    // never returned or logged by this diagnostic.
    exportSurvey.title = String(snapshot.data()?.title ?? '');
  });
  await attempt('quotaConfig', () => getDoc(doc(db, 'surveys', normalizedSurveyId, 'quotaConfig', 'main')));
  await attempt('quotaCounts', () => getDoc(doc(db, 'surveys', normalizedSurveyId, 'quotaCounts', 'main')));
  await attempt('viewerGrant', () => getDoc(doc(db, 'surveys', normalizedSurveyId, 'viewerGrants', normalizedUid)));
  await attempt('responsesPage', () => fetchResponsesBySurveyId(normalizedSurveyId, { paginated: true, pageSize: 20 }));
  await attempt('responsesExport', () => fetchAllResponsesForSurveyExport(exportSurvey));
  await attempt('existingReport', () => fetchSurveyReport(normalizedSurveyId));
  return results;
}

export async function getPublicSurvey(surveyId) {
  const survey = await fetchSurveyById(surveyId);

  if (!survey) {
    return null;
  }

  const publicState = getPublicSurveyState(survey);

  if (
    publicState.key !== 'open' &&
    publicState.key !== 'closed' &&
    publicState.key !== 'scheduled'
  ) {
    const error = new Error(getDraftSurveyMessage(survey.formType));
    error.code = 'permission-denied';
    throw error;
  }

  return survey;
}

export function subscribePublicSurvey(surveyId, onNext, onError) {
  ensureFirestoreReady();

  if (!surveyId) {
    onNext?.(null);
    return () => {};
  }

  let sequence = 0;

  return onSnapshot(
    doc(db, 'surveys', surveyId),
    async (snapshot) => {
      const currentSequence = sequence + 1;
      sequence = currentSequence;

      try {
        if (!snapshot.exists()) {
          onNext?.(null);
          return;
        }

        const survey = await hydrateSurveyQuotaData(mapSurveyDoc(snapshot));

        if (currentSequence !== sequence) {
          return;
        }

        const publicState = getPublicSurveyState(survey);

        if (
          publicState.key !== 'open' &&
          publicState.key !== 'closed' &&
          publicState.key !== 'scheduled'
        ) {
          const error = new Error(getDraftSurveyMessage(survey.formType));
          error.code = 'permission-denied';
          onError?.(error);
          return;
        }

        onNext?.(survey);
      } catch (error) {
        onError?.(error);
      }
    },
    (error) => {
      logFirestoreReadDenied(`surveys/${surveyId}`, error);
      onError?.(error);
    },
  );
}

export async function getManageSurvey(surveyId, userAccess = {}) {
  const survey = await fetchSurveyById(surveyId);

  if (!survey) {
    return null;
  }

  const canManageAll = canManageAllSurveys(userAccess.role);
  const isOwner = isSurveyOwnedByUser(survey, userAccess);

  if (!canManageAll && !isOwner) {
    const error = new Error('이 설문을 미리보기할 권한이 없습니다.');
    error.code = 'permission-denied';
    throw error;
  }

  return survey;
}

export async function createSurvey({
  title,
  description,
  descriptionFormat = 'markdown',
  tableBlocks = [],
  questions,
  sections,
  status = SURVEY_STATUSES.DRAFT,
  createdBy,
  formType,
  branchingEnabled,
  quotaEnabled,
  maxResponses,
  duplicateCheckEnabled,
  slotDuplicateCheckEnabled,
  oneSlotPerPersonEnabled,
  applicantListView,
  processingStatusEnabled,
  opensAt,
  closesAt,
  applicationGuide,
  scheduleSummary,
  cautionText,
  allowResponseEdit,
  completionMessage,
  adminNotificationEnabled,
  quotaConfig,
  visibility = SURVEY_VISIBILITIES.PRIVATE,
  templateMetadata,
}) {
  ensureFirestoreReady();
  const normalizedQuestions = alignQuestionsToSections(
    sanitizeSurveyQuestions(questions),
    sections,
  );
  const normalizedSections = sanitizeSurveySections(sections, normalizedQuestions);
  const normalizedConfiguration = normalizeSurveyConfiguration({
    formType,
    branchingEnabled,
    quotaEnabled,
    maxResponses,
    duplicateCheckEnabled,
    slotDuplicateCheckEnabled,
    oneSlotPerPersonEnabled,
    applicantListView,
    processingStatusEnabled,
    opensAt,
    closesAt,
    applicationGuide,
    scheduleSummary,
    cautionText,
    allowResponseEdit,
    completionMessage,
    adminNotificationEnabled,
  });
  const { responseCount, ...persistedConfiguration } = normalizedConfiguration;
  const persistedTemplateMetadata = getPersistableTemplateMetadata(templateMetadata);
  const payload = {
    title,
    description,
    descriptionFormat,
    tableBlocks: normalizeSurveyTableBlocks(tableBlocks),
    questions: normalizedQuestions,
    draftQuestions: normalizedQuestions,
    sections: normalizedSections,
    optionQuotaCounts: {},
    status,
    createdByUid: createdBy?.uid ?? '',
    createdByEmail: createdBy?.email ?? '',
    createdByRole: createdBy?.role ?? '',
    ownerUid: createdBy?.uid ?? '',
    ownerEmail: createdBy?.email ?? '',
    visibility: normalizeSurveyVisibility(visibility),
    createdBy,
    updatedBy: createdBy,
    ...persistedConfiguration,
    responseCount: 0,
    opensAt: normalizedConfiguration.opensAt,
    closesAt: normalizedConfiguration.closesAt,
    applicationGuide: normalizedConfiguration.applicationGuide,
    scheduleSummary: normalizedConfiguration.scheduleSummary,
    cautionText: normalizedConfiguration.cautionText,
    allowResponseEdit: normalizedConfiguration.allowResponseEdit,
    completionMessage: normalizedConfiguration.completionMessage,
    adminNotificationEnabled: normalizedConfiguration.adminNotificationEnabled,
    ...persistedTemplateMetadata,
    deleted: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  const normalizedQuotaConfig = normalizeAgeQuotaConfig(
    quotaConfig ?? createDefaultAgeQuotaConfig(),
  );
  const created = await addDoc(surveysCollection, payload);
  await setDoc(doc(db, 'surveys', created.id, 'quotaConfig', 'main'), {
    ...normalizedQuotaConfig,
    updatedAt: serverTimestamp(),
  });
  await setDoc(doc(db, 'surveys', created.id, 'quotaCounts', 'main'), {
    ...createEmptyAgeQuotaCounts(normalizedQuotaConfig),
    updatedAt: serverTimestamp(),
  });
  return created.id;
}

export async function updateSurvey(
  surveyId,
  {
    title,
    description,
    descriptionFormat,
    tableBlocks,
    questions,
    sections,
    status,
    formType,
    branchingEnabled,
    quotaEnabled,
    maxResponses,
    duplicateCheckEnabled,
    slotDuplicateCheckEnabled,
    oneSlotPerPersonEnabled,
    applicantListView,
    processingStatusEnabled,
    opensAt,
    closesAt,
    applicationGuide,
    scheduleSummary,
    cautionText,
    allowResponseEdit,
    completionMessage,
    adminNotificationEnabled,
    quotaConfig,
    visibility,
    templateMetadata,
    updatedBy,
    publishDraft = false,
  },
) {
  ensureFirestoreReady();
  const normalizedQuestions = alignQuestionsToSections(
    sanitizeSurveyQuestions(questions),
    sections,
  );
  const normalizedSections = sanitizeSurveySections(sections, normalizedQuestions);
  const normalizedConfiguration = normalizeSurveyConfiguration({
    formType,
    branchingEnabled,
    quotaEnabled,
    maxResponses,
    duplicateCheckEnabled,
    slotDuplicateCheckEnabled,
    oneSlotPerPersonEnabled,
    applicantListView,
    processingStatusEnabled,
    opensAt,
    closesAt,
    applicationGuide,
    scheduleSummary,
    cautionText,
    allowResponseEdit,
    completionMessage,
    adminNotificationEnabled,
  });
  const { responseCount, ...persistedConfiguration } = normalizedConfiguration;
  const currentSnapshot = await getDoc(doc(db, 'surveys', surveyId));
  const currentData = currentSnapshot.exists() ? currentSnapshot.data() : {};
  const nextDescriptionFormat = descriptionFormat || currentData.descriptionFormat || 'markdown';
  const nextTableBlocks =
    tableBlocks === undefined ? currentData.tableBlocks ?? [] : tableBlocks;
  const persistedTemplateMetadata = getPersistableTemplateMetadata(
    templateMetadata ?? {
      templateId: currentData.templateId,
      templateVersion: currentData.templateVersion,
      templateCategory: currentData.templateCategory,
      templateType: currentData.templateType,
      organization: currentData.organization,
      programType: currentData.programType,
      supportsYearCompare: currentData.supportsYearCompare,
      supportsFollowUp: currentData.supportsFollowUp,
      supportsAssetMapping: currentData.supportsAssetMapping,
      defaultFormType: currentData.defaultFormType,
    },
  );

  const questionPayload = resolveQuestionPayload({
    currentData,
    normalizedQuestions,
    normalizedSections,
    publishDraft,
  });

  await updateDoc(doc(db, 'surveys', surveyId), {
    title,
    description,
    descriptionFormat: nextDescriptionFormat,
    tableBlocks: normalizeSurveyTableBlocks(nextTableBlocks),
    ...questionPayload,
    status,
    visibility: normalizeSurveyVisibility(visibility ?? currentData.visibility),
    deleted: currentData.deleted === true,
    ...persistedConfiguration,
    ...persistedTemplateMetadata,
    ...(updatedBy && typeof updatedBy === 'object'
      ? {
          updatedBy: {
            uid: updatedBy.uid ?? '',
            email: updatedBy.email ?? '',
            name: updatedBy.name ?? '',
          },
        }
      : {}),
    updatedAt: serverTimestamp(),
  });

  if (quotaConfig) {
    const normalizedQuotaConfig = normalizeAgeQuotaConfig(quotaConfig);
    const countsRef = doc(db, 'surveys', surveyId, 'quotaCounts', 'main');
    const countsSnapshot = await getDoc(countsRef);

    await setDoc(doc(db, 'surveys', surveyId, 'quotaConfig', 'main'), {
      ...normalizedQuotaConfig,
      updatedAt: serverTimestamp(),
    });

    if (!countsSnapshot.exists()) {
      await setDoc(countsRef, {
        ...createEmptyAgeQuotaCounts(normalizedQuotaConfig),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(countsRef, {
        ...normalizeAgeQuotaCounts(countsSnapshot.data(), normalizedQuotaConfig),
        updatedAt: serverTimestamp(),
      }, { merge: true });
    }
  }
}

export async function duplicateSurvey(surveyId, createdBy) {
  ensureFirestoreReady();
  const survey = await fetchSurveyById(surveyId);

  if (!survey) {
    throw new Error('복제할 설문을 찾을 수 없습니다.');
  }

  const duplicatedId = await createSurvey({
    title: `(복사본) ${survey.title}`,
    description: survey.description ?? '',
    descriptionFormat: survey.descriptionFormat ?? 'markdown',
    tableBlocks: survey.tableBlocks ?? [],
    questions: survey.questions ?? [],
    sections: survey.sections ?? [],
    status: SURVEY_STATUSES.DRAFT,
    createdBy,
    formType: survey.formType,
    branchingEnabled: survey.branchingEnabled,
    quotaEnabled: survey.quotaEnabled,
    maxResponses: survey.maxResponses,
    duplicateCheckEnabled: survey.duplicateCheckEnabled,
    slotDuplicateCheckEnabled: survey.slotDuplicateCheckEnabled,
    oneSlotPerPersonEnabled: survey.oneSlotPerPersonEnabled,
    applicantListView: survey.applicantListView,
    processingStatusEnabled: survey.processingStatusEnabled,
    opensAt: survey.opensAt,
    closesAt: survey.closesAt,
    applicationGuide: survey.applicationGuide,
    scheduleSummary: survey.scheduleSummary,
    cautionText: survey.cautionText,
    allowResponseEdit: survey.allowResponseEdit,
    completionMessage: survey.completionMessage,
    adminNotificationEnabled: survey.adminNotificationEnabled,
    visibility: survey.visibility,
    quotaConfig: {
      ...createDefaultAgeQuotaConfig(survey.quotaConfig),
      enabled: Boolean(survey.quotaConfig?.enabled),
    },
    templateMetadata: {
      templateId: survey.templateId,
      templateVersion: survey.templateVersion,
      templateCategory: survey.templateCategory,
      templateType: survey.templateType,
      organization: survey.organization,
      programType: survey.programType,
      supportsYearCompare: survey.supportsYearCompare,
      supportsFollowUp: survey.supportsFollowUp,
      supportsAssetMapping: survey.supportsAssetMapping,
      defaultFormType: survey.defaultFormType,
    },
  });

  const createdSurvey = await waitForSurveyDocument(duplicatedId);

  if (!createdSurvey) {
    throw new Error('복제된 설문 저장 확인에 실패했습니다. 잠시 후 다시 시도해주세요.');
  }

  return duplicatedId;
}

export async function changeSurveyStatus(surveyId, status) {
  ensureFirestoreReady();
  const normalizedStatus = normalizeSurveyStatus(status);

  await updateDoc(doc(db, 'surveys', surveyId), {
    status: normalizedStatus,
    updatedAt: serverTimestamp(),
  });
}

export async function fetchResponseCountBySurveyId(surveyId) {
  ensureFirestoreReady();

  try {
    const snapshot = await getDocs(query(responsesCollection, where('surveyId', '==', surveyId)));
    return snapshot.size;
  } catch (error) {
    logFirestoreReadDenied(`responses?surveyId==${surveyId}`, error);

    if (isPermissionDeniedError(error)) {
      return null;
    }

    throw error;
  }
}

export async function deleteSurvey(surveyId, deletedBy = null) {
  ensureFirestoreReady();
  const surveyRef = doc(db, 'surveys', surveyId);
  const snapshot = await getDoc(surveyRef);
  const currentStatus = snapshot.exists() ? normalizeSurveyStatus(snapshot.data().status) : SURVEY_STATUSES.DRAFT;

  await updateDoc(surveyRef, {
    deleted: true,
    deletedAt: serverTimestamp(),
    deletedPreviousStatus:
      currentStatus !== SURVEY_STATUSES.DELETED ? currentStatus : SURVEY_STATUSES.DRAFT,
    deletedBy:
      deletedBy && typeof deletedBy === 'object'
        ? {
            uid: deletedBy.uid ?? '',
            email: deletedBy.email ?? '',
            name: deletedBy.name ?? '',
          }
        : null,
    status: SURVEY_STATUSES.DELETED,
    updatedAt: serverTimestamp(),
  });

  await markSurveyResponsesDeletedState(surveyId, {
    surveyDeleted: true,
    surveyPermanentlyDeleted: false,
    hiddenFromDefaultList: true,
  });
}

export async function restoreSurvey(surveyId) {
  ensureFirestoreReady();
  const surveyRef = doc(db, 'surveys', surveyId);
  const snapshot = await getDoc(surveyRef);
  const currentData = snapshot.exists() ? snapshot.data() : {};
  const restoredStatus = normalizeSurveyStatus(currentData.deletedPreviousStatus || SURVEY_STATUSES.DRAFT);

  await updateDoc(surveyRef, {
    deleted: false,
    deletedAt: null,
    deletedBy: null,
    deletedPreviousStatus: null,
    status: restoredStatus === SURVEY_STATUSES.DELETED ? SURVEY_STATUSES.DRAFT : restoredStatus,
    updatedAt: serverTimestamp(),
  });

  await markSurveyResponsesDeletedState(surveyId, {
    surveyDeleted: false,
    surveyPermanentlyDeleted: false,
    hiddenFromDefaultList: false,
  });
}

export async function permanentlyDeleteSurvey(surveyId, deletedBy = null) {
  ensureFirestoreReady();
  const surveyRef = doc(db, 'surveys', surveyId);

  await updateDoc(surveyRef, {
    permanentlyDeleted: true,
    permanentlyDeletedAt: serverTimestamp(),
    permanentlyDeletedBy:
      deletedBy && typeof deletedBy === 'object'
        ? {
            uid: deletedBy.uid ?? '',
            email: deletedBy.email ?? '',
            name: deletedBy.name ?? '',
          }
        : null,
    updatedAt: serverTimestamp(),
  });

  await markSurveyResponsesDeletedState(surveyId, {
    surveyDeleted: true,
    surveyPermanentlyDeleted: true,
    hiddenFromDefaultList: true,
  });
}

async function markSurveyResponsesDeletedState(surveyId, state) {
  const snapshot = await getDocs(query(responsesCollection, where('surveyId', '==', surveyId)));
  let batch = writeBatch(db);
  let operationCount = 0;

  for (const responseDoc of snapshot.docs) {
    batch.update(responseDoc.ref, {
      ...state,
      updatedAt: serverTimestamp(),
    });
    operationCount += 1;

    if (operationCount === 450) {
      await batch.commit();
      batch = writeBatch(db);
      operationCount = 0;
    }
  }

  if (operationCount > 0) {
    await batch.commit();
  }
}

// Structure A(서버 콜러블) 전환 feature flag. true면 submitSurveyResponse()가 응답 생성 전체를
// submitProtectedSurveyResponse 콜러블(서버 트랜잭션)에 위임하고, 이 파일의 클라이언트
// runTransaction 경로(submitSurveyResponseLegacyClient)는 호출되지 않는다.
// 기본값 false(레거시 유지) — 운영 호환성 우선. 프로덕션 전환 목표값은 true이며, 전환 순서는
// docs/pii-encryption-architecture.md §12(배포 순서)를 따른다: 서버 함수 배포·smoke test가 끝난
// 뒤에만 이 플래그를 켜고, 그 다음에야 firestore.rules의 클라이언트 직접 create 차단을 배포한다
// (순서를 바꾸면 레거시 경로를 쓰는 사용자의 제출이 막힌다).
const USE_SERVER_RESPONSE_SUBMISSION =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_USE_SERVER_RESPONSE_SUBMISSION === 'true';

/**
 * 익명 설문 응답 제출의 공개 진입점. USE_SERVER_RESPONSE_SUBMISSION 값에 따라 서버 콜러블
 * (Structure A, submitProtectedSurveyResponse) 또는 기존 클라이언트 트랜잭션(Structure B,
 * submitSurveyResponseLegacyClient)으로 위임한다 — 호출부(SurveyResponsePage.jsx)는 이 분기를
 * 알 필요가 없다(반환 타입: responseId 문자열, 동일).
 */
export async function submitSurveyResponse(payload) {
  if (USE_SERVER_RESPONSE_SUBMISSION) {
    return submitSurveyResponseViaServer(payload);
  }

  return submitSurveyResponseLegacyClient(payload);
}

async function submitSurveyResponseLegacyClient({
  surveyId,
  surveyTitle,
  answers = [],
  respondent,
  responseMode,
  visibleQuestionIds,
  visibleSectionIds,
  skippedQuestionIds,
  clientSubmitId,
  quotaInput,
  currentUserAccess = {},
}) {
  ensureFirestoreReady();
  const surveyRef = doc(db, 'surveys', surveyId);
  const normalizedClientSubmitId =
    typeof clientSubmitId === 'string' && clientSubmitId.trim()
      ? clientSubmitId.trim()
      : createLocalId('client-submit');
  const responseRef = doc(responsesCollection, buildClientSubmitResponseDocumentId(surveyId, normalizedClientSubmitId));
  const clientSubmitLockRef = doc(
    db,
    'surveys',
    surveyId,
    'clientSubmitLocks',
    buildClientSubmitLockDocumentId(normalizedClientSubmitId),
  );
  const surveySnapshot = await getDoc(surveyRef);

  if (!surveySnapshot.exists()) {
    const error = new Error('설문 정보를 찾을 수 없습니다.');
    error.code = 'not-found';
    throw error;
  }

  const survey = mapSurveyDoc(surveySnapshot);
  const applicantIdentity = extractApplicantIdentity(survey.questions, answers);
  // 트랜잭션 밖에서 1회만 호출한다 — KMS 네트워크 호출을 트랜잭션 재시도 루프에 넣지 않기 위함.
  // applicantIdentity.key(중복 확인용 해시)는 이 값과 무관하게 answers에서 그대로 재계산되므로
  // 정원·중복신청 로직에는 영향이 없다.
  const respondentPii = await protectRespondentPii(applicantIdentity);
  const respondentPiiFields = buildRespondentPiiFields(applicantIdentity, respondentPii);
  // answers[] 저장 시점 보호(Phase 2, 2026-07). 대상은 자유서술형 신원 식별 문항만(위 상수 참조) —
  // 단일/다중선택형 인구통계 문항은 대상에서 제외해 surveyAnalytics.js/statisticsExcel.js의 분포
  // 집계를 깨지 않는다. 이 값도 트랜잭션 밖에서 1회만 계산·암호화한다(위와 동일한 이유).
  const answerPiiQuestionIds = identifyAnswerPiiQuestionIds(survey.questions);
  const answerPiiTargets = buildAnswerPiiTargets(survey.questions, answerPiiQuestionIds, answers);
  const answerFieldsPii = await protectAnswerFields(answerPiiTargets);
  // 저장용 answers 사본만 마스킹한다 — 위에서 이미 끝난 applicantIdentity/slotSelections/quota 계산은
  // 원본 answers(원문)를 그대로 썼으므로 이 치환과 무관하다(분기·정원·중복신청 로직 불변).
  // 문항별 판단은 resolveProtectedAnswerItem()(순수 함수, 위쪽 정의) 참고.
  const protectedAnswers = answers.map((answerItem) =>
    resolveProtectedAnswerItem(answerItem, answerPiiQuestionIds, answerFieldsPii),
  );

  // 최상위 원칙 5(제출 전 최종 검증): 원본이 있었는데 저장 객체에는 마스킹값/결측만 남았다면
  // Firestore 쓰기를 아예 진행하지 않는다 — 여기서 중단하면 이 시점까지 어떤 트랜잭션도
  // 시작되지 않았으므로(runTransaction은 아래에서 처음 호출됨) 부분 저장이 발생할 수 없다.
  const preservationCheck = verifyOriginalPreservedBeforeSave({
    applicantIdentity,
    respondentPiiFields,
    rawAnswers: answers,
    protectedAnswers,
    answerPiiQuestionIds,
  });
  if (!preservationCheck.ok) {
    logger.error('[submitSurveyResponseLegacyClient] PII preservation check failed', {
      violationCount: preservationCheck.violations.length,
    });
    const error = new Error(
      '일시적인 오류가 발생했습니다. 입력 내용은 유지되어 있습니다. 잠시 후 다시 제출해 주세요.',
    );
    error.code = 'pii-preservation-check-failed';
    throw error;
  }

  const slotSelections = extractSlotSelections(
    survey.questions,
    answers,
    survey.optionQuotaCounts,
  );

  if (
    survey.duplicateCheckEnabled ||
    survey.slotDuplicateCheckEnabled ||
    survey.oneSlotPerPersonEnabled
  ) {
    if (!applicantIdentity.key) {
      const error = new Error(
        '중복 신청 방지를 사용 중인 폼입니다. 연락처 또는 이름+생년월일 정보를 입력한 뒤 다시 신청해주세요.',
      );
      error.code = 'failed-precondition';
      throw error;
    }
  }

  return runTransaction(db, async (transaction) => {
    const clientSubmitLockSnapshot = await transaction.get(clientSubmitLockRef);

    if (clientSubmitLockSnapshot.exists()) {
      return responseRef.id;
    }

    const surveySnapshotInTransaction = await transaction.get(surveyRef);

    if (!surveySnapshotInTransaction.exists()) {
      const error = new Error('설문 정보를 찾을 수 없습니다.');
      error.code = 'not-found';
      throw error;
    }

    const survey = mapSurveyDoc(surveySnapshotInTransaction);
    const quotaConfigRef = doc(db, 'surveys', surveyId, 'quotaConfig', 'main');
    const quotaCountsRef = doc(db, 'surveys', surveyId, 'quotaCounts', 'main');
    const [quotaConfigSnapshot, quotaCountsSnapshot] = await Promise.all([
      transaction.get(quotaConfigRef),
      transaction.get(quotaCountsRef),
    ]);
    const quotaConfig = normalizeAgeQuotaConfig(
      quotaConfigSnapshot.exists()
        ? quotaConfigSnapshot.data()
        : createDefaultAgeQuotaConfig(),
    );
    const quotaCounts = normalizeAgeQuotaCounts(
      quotaCountsSnapshot.exists() ? quotaCountsSnapshot.data() : createEmptyAgeQuotaCounts(quotaConfig),
      quotaConfig,
    );

    if (getPublicSurveyState(survey).key !== 'open') {
      const error = new Error('현재 응답을 받을 수 없는 설문입니다.');
      error.code = 'failed-precondition';
      throw error;
    }

    const quotaSummary = getQuotaSummary(survey);

    if (quotaSummary.quotaEnabled && quotaSummary.maxResponses && quotaSummary.isFull) {
      const error = new Error('정원이 마감되어 더 이상 응답을 받을 수 없습니다.');
      error.code = 'resource-exhausted';
      throw error;
    }

    const nextOptionQuotaCounts = {
      ...normalizeOptionQuotaCounts(survey.optionQuotaCounts),
    };
    const applicantLockWrites = [];
    const slotLockWrites = [];

    if (
      applicantIdentity.key &&
      (survey.duplicateCheckEnabled || survey.oneSlotPerPersonEnabled)
    ) {
      const applicantLockRef = doc(
        db,
        'surveys',
        surveyId,
        'applicationApplicantLocks',
        buildApplicantLockDocumentId(applicantIdentity.key),
      );
      const applicantLockSnapshot = await transaction.get(applicantLockRef);

      if (applicantLockSnapshot.exists()) {
        const error = new Error(
          survey.duplicateCheckEnabled
            ? `이미 신청된 정보가 있습니다. ${applicantIdentity.keyLabel} 중복 신청은 허용되지 않습니다.`
            : '이 폼은 1인 1슬롯만 신청할 수 있습니다. 이미 신청된 정보가 있습니다.',
        );
        error.code = 'already-exists';
        throw error;
      }

      applicantLockWrites.push({
        ref: applicantLockRef,
        data: {
          surveyId,
          applicantHash: hashString(applicantIdentity.key),
          applicantKeyLabel: applicantIdentity.keyLabel,
          lockType: survey.duplicateCheckEnabled ? 'form_duplicate' : 'one_slot_per_person',
          responseId: responseRef.id,
          createdAt: serverTimestamp(),
        },
      });
    }

    if (survey.slotDuplicateCheckEnabled && applicantIdentity.key && slotSelections.length > 0) {
      for (const slotSelection of slotSelections) {
        const slotLockRef = doc(
          db,
          'surveys',
          surveyId,
          'applicationSlotLocks',
          buildApplicationSlotLockDocumentId(
            slotSelection.questionId,
            slotSelection.slotValue,
            applicantIdentity.key,
          ),
        );
        const slotLockSnapshot = await transaction.get(slotLockRef);

        if (slotLockSnapshot.exists()) {
          const error = new Error(
            `"${slotSelection.slotLabel ?? '선택한 슬롯'}"은 이미 같은 신청 정보로 접수되어 다시 신청할 수 없습니다.`,
          );
          error.code = 'already-exists';
          throw error;
        }

        slotLockWrites.push({
          ref: slotLockRef,
          data: {
            surveyId,
            questionId: slotSelection.questionId,
            slotValue: slotSelection.slotValue,
            slotLabel: slotSelection.slotLabel,
            applicantHash: hashString(applicantIdentity.key),
            responseId: responseRef.id,
            createdAt: serverTimestamp(),
          },
        });
      }
    }

    answers.forEach((answerItem) => {
      const matchedQuestion = (survey.questions ?? []).find(
        (question) => question.id === answerItem.questionId,
      );

      if (!matchedQuestion || !isOptionQuotaQuestion(matchedQuestion)) {
        return;
      }

      if (
        matchedQuestion.type !== QUESTION_TYPES.SINGLE_CHOICE &&
        matchedQuestion.type !== QUESTION_TYPES.DROPDOWN &&
        matchedQuestion.type !== QUESTION_TYPES.APPLICATION_SLOT_CHOICE
      ) {
        return;
      }

      const selectedOption = typeof answerItem.answer === 'string' ? answerItem.answer.trim() : '';

      if (!selectedOption || !matchedQuestion.options.includes(selectedOption)) {
        return;
      }

      const optionItems = getQuestionOptionItems(matchedQuestion, nextOptionQuotaCounts);
      const matchedOption = optionItems.find((option) => option.value === selectedOption);

      if (!matchedOption?.capacity) {
        return;
      }

      if (matchedOption.isClosed) {
        const error = new Error(`선택한 항목 "${matchedOption.label}"은 이미 마감되었습니다.`);
        error.code = 'resource-exhausted';
        throw error;
      }

        nextOptionQuotaCounts[buildOptionQuotaKey(matchedQuestion.id, selectedOption)] =
        matchedOption.currentCount + 1;
    });

    let responseQuota = null;
    let nextQuotaCounts = quotaCounts;

    if (quotaConfig.enabled) {
      const resolvedQuota = resolveAgeQuota(quotaInput, quotaConfig);

      if (!resolvedQuota.valid) {
        const error = new Error('출생년도를 확인해주세요.');
        error.code = 'failed-precondition';
        throw error;
      }

      const target = normalizeQuotaNumber(quotaConfig.targets?.[resolvedQuota.ageGroup.id], 0);
      const currentCount = normalizeQuotaNumber(quotaCounts.cells?.[resolvedQuota.ageGroup.id], 0);
      const isClosedCell = target > 0 && currentCount >= target;
      const canAdminOverride = canManageAllSurveys(currentUserAccess.role);

      if (
        isClosedCell &&
        (quotaConfig.closeMode === QUOTA_CLOSE_MODES.BLOCK ||
          (quotaConfig.closeMode === QUOTA_CLOSE_MODES.ADMIN_ONLY && !canAdminOverride))
      ) {
        const error = new Error('선택하신 연령대의 목표 응답이 마감되었습니다. 참여해 주셔서 감사합니다.');
        error.code = 'resource-exhausted';
        throw error;
      }

      responseQuota = {
        birthYear: resolvedQuota.birthYear,
        age: resolvedQuota.age,
        ageGroupId: resolvedQuota.ageGroup.id,
        ageGroupLabel: resolvedQuota.ageGroup.label,
        isOverQuota: isClosedCell,
      };
      nextQuotaCounts = {
        ...quotaCounts,
        total: normalizeQuotaNumber(quotaCounts.total, 0) + 1,
        cells: {
          ...quotaCounts.cells,
          [resolvedQuota.ageGroup.id]: currentCount + 1,
        },
      };
    }

    const nextResponseCount = quotaSummary.responseCount + 1;
    const shouldCloseAfterSubmit =
      quotaSummary.quotaEnabled &&
      quotaSummary.maxResponses &&
      nextResponseCount >= quotaSummary.maxResponses;

    transaction.set(responseRef, {
      surveyId,
      surveyTitle,
      clientSubmitId: normalizedClientSubmitId,
      surveyType: survey.formType ?? '',
      surveyOwnerEmail: survey.ownerEmail ?? survey.createdBy?.email ?? '',
      surveyOwnerUid: survey.ownerUid ?? survey.createdBy?.uid ?? '',
      surveyCreatedByEmail: survey.createdByEmail ?? survey.createdBy?.email ?? '',
      surveyCreatedByUid: survey.createdByUid ?? survey.createdBy?.uid ?? '',
      surveyDeleted: false,
      surveyPermanentlyDeleted: false,
      hiddenFromDefaultList: false,
      // 2026-07 PII 보호 하드닝 Phase 2: 자유서술형 신원 식별 문항(이름/연락처/생년월일/이메일 등)의
      // 답변은 마스킹 미리보기로 대체하고, 원문 암호문은 respondent.answersPii에만 둔다.
      // 단일/다중선택형 문항(연령대·거주 지역 등)은 대상에서 제외되어 원문 그대로 저장된다 — 통계
      // 집계(surveyAnalytics.js/statisticsExcel.js)가 이 값을 그대로 읽는다.
      answers: protectedAnswers,
      status: RESPONSE_STATUSES.SUBMITTED,
      responseMode: responseMode === 'paged' ? 'paged' : 'single',
      visibleQuestionIds: Array.isArray(visibleQuestionIds) ? visibleQuestionIds : [],
      visibleSectionIds: Array.isArray(visibleSectionIds) ? visibleSectionIds : [],
      skippedQuestionIds: Array.isArray(skippedQuestionIds) ? skippedQuestionIds : [],
      quota: responseQuota,
      // 2026-07 PII 보호 하드닝(46번 문서 P0-1) + 2026-07-14 수정(원본 유실 결함 대응,
      // docs/admin-original-pii-export-fix.md 참고): PII 관련 필드는 buildRespondentPiiFields()
      // (순수 함수, 위쪽 정의)가 결정한다 — piiProtected(KMS 암호화 성공 여부)가 true일 때만
      // 마스킹 미리보기를 최종 저장값으로 쓰고, false면(Cloud Functions 미배포 포함) 원문을
      // applicantName/applicantPhone/applicantBirthDate·respondentName/respondentPhone에 그대로
      // 저장한다(기존 2026-07-12 이전 동작과 동일). applicantKey/applicantKeyLabel은 answers에서
      // 매번 재계산되는 해시라 이 변경과 무관하게 그대로 유지한다(중복신청 판정 로직 불변).
      respondent: {
        ...(respondent ?? {}),
        clientSubmitId: normalizedClientSubmitId,
        applicantNameMasked: respondentPiiFields.applicantNameMasked,
        applicantPhoneMasked: respondentPiiFields.applicantPhoneMasked,
        applicantBirthDateMasked: respondentPiiFields.applicantBirthDateMasked,
        applicantName: respondentPiiFields.applicantName,
        applicantPhone: respondentPiiFields.applicantPhone,
        applicantBirthDate: respondentPiiFields.applicantBirthDate,
        applicantPii: respondentPiiFields.applicantPii,
        piiProtected: respondentPiiFields.piiProtected,
        // answers[] 내 자유서술형 PII 문항 암호문(questionId별). 없으면 null.
        answersPii: answerFieldsPii.fields,
        applicantKey: applicantIdentity.key,
        applicantKeyLabel: applicantIdentity.keyLabel,
        slotSelections,
      },
      respondentName: respondentPiiFields.respondentName,
      respondentPhone: respondentPiiFields.respondentPhone,
      selectedSlotLabel: slotSelections[0]?.slotLabel ?? '',
      adminNote: '',
      submittedAt: serverTimestamp(),
      updatedAt: getIsoTimestamp(),
    });

    transaction.set(clientSubmitLockRef, {
      surveyId,
      clientSubmitIdHash: hashString(normalizedClientSubmitId),
      createdAt: serverTimestamp(),
    });

    transaction.update(surveyRef, {
      optionQuotaCounts: nextOptionQuotaCounts,
      responseCount: nextResponseCount,
      status: shouldCloseAfterSubmit ? SURVEY_STATUSES.CLOSED : normalizeSurveyStatus(survey.storedStatus),
      updatedAt: serverTimestamp(),
    });

    if (quotaConfig.enabled) {
      transaction.set(quotaCountsRef, {
        ...nextQuotaCounts,
        updatedAt: serverTimestamp(),
      });
    }

    applicantLockWrites.forEach((lock) => {
      transaction.set(lock.ref, lock.data);
    });
    slotLockWrites.forEach((lock) => {
      transaction.set(lock.ref, lock.data);
    });

    return responseRef.id;
  });
}

export async function fetchRecentResponses(limitCount = 20, options = {}) {
  ensureFirestoreReady();
  const pathLabel = `responses?orderBy=submittedAt.desc&limit=${limitCount}`;
  let snapshot;

  try {
    snapshot = await getDocs(
      query(responsesCollection, orderBy('submittedAt', 'desc'), limit(limitCount)),
    );
  } catch (error) {
    logFirestoreReadDenied(pathLabel, error);
    throw error;
  }

  return filterDeletedResponses(snapshot.docs.map(mapResponseDoc), options.includeDeleted);
}

export async function createAuditLog({
  action,
  surveyId,
  surveyTitle = '',
  responseId = null,
  actor = {},
  metadata = {},
}) {
  try {
    ensureFirestoreReady();
    const normalizedAction = String(action ?? '');
    const normalizedSurveyId = String(surveyId ?? '').trim();
    const normalizedSurveyTitle = String(surveyTitle ?? '');
    const normalizedMetadata =
      typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
        ? Object.fromEntries(
            Object.entries(metadata)
              .filter(([, value]) => value !== undefined)
              .map(([key, value]) => [
                key,
                Array.isArray(value)
                  ? value.map((item) => String(item ?? ''))
                  : value === null || ['string', 'number', 'boolean'].includes(typeof value)
                    ? value
                    : String(value ?? ''),
              ]),
          )
        : {};

    if (normalizedSurveyTitle && !normalizedMetadata.surveyTitle) {
      normalizedMetadata.surveyTitle = normalizedSurveyTitle;
    }

    if (!normalizedSurveyId) {
      logger.debug('[AuditLog] surveyId 없는 감사로그 생략', {
        action: normalizedAction,
      });
      return;
    }

    await addDoc(auditLogsCollection, {
      action: normalizedAction,
      surveyId: normalizedSurveyId,
      responseId: responseId ? String(responseId) : null,
      actor: {
        uid: String(actor?.uid ?? ''),
        email: String(actor?.email ?? ''),
        displayName: String(actor?.displayName ?? actor?.name ?? ''),
      },
      metadata: normalizedMetadata,
      createdAt: serverTimestamp(),
    });
  } catch (auditError) {
    const warningKey = `${String(action ?? '')}:${auditError?.code ?? auditError?.message ?? 'unknown'}`;
    if (!warnedAuditLogFailures.has(warningKey)) {
      warnedAuditLogFailures.add(warningKey);
      logger.warn('[AuditLog] 감사로그 저장 실패', {
        path: 'audit_logs',
        code: auditError?.code ?? '',
        message: auditError?.message ?? String(auditError ?? ''),
      });
    }
  }
}

export async function fetchAuditLogs({
  limitCount = 30,
  lastDoc = null,
  action = '',
  surveyId = '',
} = {}) {
  ensureFirestoreReady();
  const normalizedLimit = Number.isFinite(limitCount) && limitCount > 0 ? limitCount : 30;
  const normalizedAction = String(action ?? '').trim();
  const normalizedSurveyId = String(surveyId ?? '').trim();
  const queryConstraints = [];

  if (normalizedAction) {
    queryConstraints.push(where('action', '==', normalizedAction));
  }

  if (normalizedSurveyId) {
    queryConstraints.push(where('surveyId', '==', normalizedSurveyId));
  }

  queryConstraints.push(orderBy('createdAt', 'desc'));

  if (lastDoc) {
    queryConstraints.push(startAfter(lastDoc));
  }

  queryConstraints.push(limit(normalizedLimit));

  let snapshot;

  try {
    snapshot = await getDocs(query(auditLogsCollection, ...queryConstraints));
  } catch (error) {
    logFirestoreReadDenied('audit_logs', error);
    throw error;
  }

  return {
    logs: snapshot.docs.map((item) => ({
      id: item.id,
      ...item.data(),
    })),
    lastDoc: snapshot.docs[snapshot.docs.length - 1] ?? null,
    hasMore: snapshot.docs.length === normalizedLimit,
  };
}

function sanitizeReportSections(sections = {}) {
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)) {
    return {};
  }

  return {
    overviewText: String(sections.overviewText ?? ''),
    respondentProfileText: String(sections.respondentProfileText ?? ''),
    satisfactionAnalysisText: String(sections.satisfactionAnalysisText ?? ''),
    openEndedSummaryText: String(sections.openEndedSummaryText ?? ''),
    improvementPlanText: String(sections.improvementPlanText ?? ''),
    finalSummaryText: String(sections.finalSummaryText ?? ''),
  };
}

export async function fetchSurveyReport(surveyId, reportId = '') {
  ensureFirestoreReady();
  const normalizedSurveyId = String(surveyId ?? '').trim();
  const normalizedReportId = String(reportId ?? '').trim() || normalizedSurveyId;

  if (!normalizedSurveyId || !normalizedReportId) {
    return null;
  }

  let snapshot;

  try {
    snapshot = await getDoc(doc(surveyReportsCollection, normalizedReportId));
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }

  if (!snapshot.exists()) {
    return null;
  }

  const data = snapshot.data();
  if (String(data.surveyId ?? '') !== normalizedSurveyId || data.deleted === true) {
    return null;
  }

  return {
    id: snapshot.id,
    ...data,
  };
}

export async function saveSurveyReport(surveyId, report, actor = {}, reportId = '') {
  ensureFirestoreReady();
  const normalizedSurveyId = String(surveyId ?? '').trim();
  const normalizedReportId = String(reportId ?? '').trim() || normalizedSurveyId;

  if (!normalizedSurveyId || !normalizedReportId) {
    throw new Error('저장할 보고서의 설문 ID가 없습니다.');
  }

  const reportRef = doc(surveyReportsCollection, normalizedReportId);
  let currentSnapshot;

  try {
    currentSnapshot = await getDoc(reportRef);
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }
  const actorMeta = {
    uid: String(actor?.uid ?? ''),
    email: String(actor?.email ?? ''),
    displayName: String(actor?.displayName ?? actor?.name ?? ''),
  };
  const payload = {
    surveyId: normalizedSurveyId,
    title: String(report?.title ?? ''),
    periodStart: String(report?.periodStart ?? ''),
    periodEnd: String(report?.periodEnd ?? ''),
    period: String(report?.period ?? ''),
    target: String(report?.target ?? ''),
    department: String(report?.department ?? ''),
    author: String(report?.author ?? ''),
    reportDate: String(report?.reportDate ?? ''),
    sections: sanitizeReportSections(report?.sections),
    status: report?.status === 'final' ? 'final' : 'draft',
    deleted: false,
    updatedBy: actorMeta,
    updatedAt: serverTimestamp(),
  };

  if (!currentSnapshot.exists()) {
    payload.createdBy = actorMeta;
    payload.createdAt = serverTimestamp();
  }

  try {
    await setDoc(reportRef, payload, { merge: true });
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }

  return {
    id: normalizedReportId,
    ...payload,
  };
}

function normalizeSurveyReportDoc(snapshot, survey = null) {
  const data = snapshot.data();
  return {
    id: snapshot.id,
    ...data,
    surveyTitle: String(data.surveyTitle ?? survey?.title ?? ''),
    responseCount: Number.isFinite(data.responseCount)
      ? data.responseCount
      : Number(survey?.responseCount ?? 0),
    status: data.status === 'final' ? 'final' : 'draft',
    deleted: data.deleted === true,
  };
}

function getReportTimestampMillis(value) {
  if (typeof value?.toDate === 'function') {
    return value.toDate().getTime();
  }
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.getTime() : 0;
}

export async function fetchManagedSurveyReports(userAccess = {}) {
  ensureFirestoreReady();
  const surveys = await fetchManagedSurveys(userAccess);
  const readableSurveys = canManageAllSurveys(userAccess.role)
    ? surveys
    : [USER_ROLES.CREATOR, USER_ROLES.VIEWER].includes(userAccess.role)
      ? surveys.filter((survey) => isSurveyOwnedByUser(survey, userAccess))
      : surveys.filter(
          (survey) => normalizeSurveyVisibility(survey.visibility) === SURVEY_VISIBILITIES.ORGANIZATION,
        );
  const surveyMap = new Map(readableSurveys.map((survey) => [survey.id, survey]));
  let reportDocs = [];

  if (canManageAllSurveys(userAccess.role)) {
    const snapshot = await getDocs(surveyReportsCollection).catch((error) => {
      logFirestoreReadDenied('survey_reports', error);
      throw error;
    });
    reportDocs = snapshot.docs;
  } else if (readableSurveys.length > 0) {
    const reportQueries = readableSurveys.map((survey) => ({
      path: `survey_reports?surveyId==${survey.id}`,
      read: () => getDocs(query(surveyReportsCollection, where('surveyId', '==', survey.id))),
    }));
    const settledResults = await Promise.allSettled(
      reportQueries.map((item) =>
        item.read().catch((error) => {
          logFirestoreReadDenied(item.path, error);
          throw error;
        }),
      ),
    );
    const snapshots = settledResults
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    const rejectedResults = settledResults.filter((result) => result.status === 'rejected');

    if (snapshots.length === 0 && rejectedResults.length > 0) {
      throw rejectedResults[0].reason;
    }

    if (rejectedResults.length > 0) {
      logger.warn('[fetchManagedSurveyReports] 일부 설문 보고서 쿼리 거부', {
        role: userAccess.role,
        rejectedCount: rejectedResults.length,
        firstErrorCode: rejectedResults[0]?.reason?.code,
        firstPath: rejectedResults[0]?.reason?.firestorePath ?? '',
      });
    }
    reportDocs = snapshots.flatMap((snapshot) => snapshot.docs);
  }

  return reportDocs
    .map((snapshot) =>
      normalizeSurveyReportDoc(snapshot, surveyMap.get(snapshot.data().surveyId)),
    )
    .filter((report) => !report.deleted && surveyMap.has(report.surveyId))
    .sort((first, second) => {
      const firstTime = getReportTimestampMillis(first.updatedAt);
      const secondTime = getReportTimestampMillis(second.updatedAt);
      return secondTime - firstTime;
    });
}

export async function copySurveyReport(reportId, actor = {}) {
  ensureFirestoreReady();
  const normalizedReportId = String(reportId ?? '').trim();
  if (!normalizedReportId) {
    throw new Error('복제할 보고서 ID가 없습니다.');
  }

  let sourceSnapshot;

  try {
    sourceSnapshot = await getDoc(doc(surveyReportsCollection, normalizedReportId));
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }
  if (!sourceSnapshot.exists() || sourceSnapshot.data().deleted === true) {
    throw new Error('복제할 보고서를 찾을 수 없습니다.');
  }

  const source = sourceSnapshot.data();
  const actorMeta = {
    uid: String(actor?.uid ?? ''),
    email: String(actor?.email ?? ''),
    displayName: String(actor?.displayName ?? actor?.name ?? ''),
  };
  const payload = {
    surveyId: String(source.surveyId ?? ''),
    title: `(복사본) ${String(source.title ?? '결과보고서')}`,
    periodStart: String(source.periodStart ?? ''),
    periodEnd: String(source.periodEnd ?? ''),
    period: String(source.period ?? ''),
    target: String(source.target ?? ''),
    department: String(source.department ?? ''),
    author: String(source.author ?? ''),
    reportDate: String(source.reportDate ?? ''),
    sections: sanitizeReportSections(source.sections),
    status: 'draft',
    copiedFromReportId: normalizedReportId,
    deleted: false,
    createdBy: actorMeta,
    updatedBy: actorMeta,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  let copiedRef;

  try {
    copiedRef = await addDoc(surveyReportsCollection, payload);
  } catch (error) {
    logFirestoreReadDenied('survey_reports', error);
    throw error;
  }
  return { id: copiedRef.id, ...payload };
}

export async function softDeleteSurveyReport(reportId, actor = {}) {
  ensureFirestoreReady();
  const normalizedReportId = String(reportId ?? '').trim();
  if (!normalizedReportId) {
    throw new Error('삭제할 보고서 ID가 없습니다.');
  }

  const actorMeta = {
    uid: String(actor?.uid ?? ''),
    email: String(actor?.email ?? ''),
    displayName: String(actor?.displayName ?? actor?.name ?? ''),
  };
  const reportRef = doc(surveyReportsCollection, normalizedReportId);
  let snapshot;

  try {
    snapshot = await getDoc(reportRef);
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }
  if (!snapshot.exists()) {
    throw new Error('삭제할 보고서를 찾을 수 없습니다.');
  }
  try {
    await updateDoc(reportRef, {
      status: snapshot.data().status === 'final' ? 'final' : 'draft',
      deleted: true,
      deletedAt: serverTimestamp(),
      deletedBy: actorMeta,
      updatedAt: serverTimestamp(),
      updatedBy: actorMeta,
    });
  } catch (error) {
    logFirestoreReadDenied(`survey_reports/${normalizedReportId}`, error);
    throw error;
  }
}

export async function fetchManagedRecentResponses(userAccess = {}, limitCount = 20, options = {}) {
  ensureFirestoreReady();

  if (canManageAllSurveys(userAccess.role)) {
    return fetchRecentResponses(limitCount, options);
  }

  if (!userAccess.role) {
    return [];
  }

  const managedSurveys = await fetchManagedSurveys(userAccess, { includeDeleted: options.includeDeleted });
  const readableSurveys = [USER_ROLES.CREATOR, USER_ROLES.VIEWER].includes(userAccess.role)
    ? managedSurveys.filter((survey) => isSurveyOwnedByUser(survey, userAccess))
    : managedSurveys.filter(
        (survey) => normalizeSurveyVisibility(survey.visibility) === SURVEY_VISIBILITIES.ORGANIZATION,
      );
  const uniqueSurveyIds = [...new Set(readableSurveys.map((survey) => survey.id).filter(Boolean))];

  if (uniqueSurveyIds.length === 0) {
    return [];
  }

  const responseQueries = uniqueSurveyIds.map((surveyId) => {
    const pathLabel = `responses?surveyId==${surveyId}&orderBy=submittedAt.desc&limit=${limitCount}`;

    return getDocs(
      query(
        responsesCollection,
        where('surveyId', '==', surveyId),
        orderBy('submittedAt', 'desc'),
        limit(limitCount),
      ),
    ).catch((error) => {
      logFirestoreReadDenied(pathLabel, error);
      throw error;
    });
  });

  const settledResults = await Promise.allSettled(responseQueries);
  const snapshots = settledResults
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);
  const rejectedResults = settledResults.filter((result) => result.status === 'rejected');

  if (snapshots.length === 0 && rejectedResults.length > 0) {
    throw rejectedResults[0].reason;
  }

  if (rejectedResults.length > 0) {
    logger.warn('[fetchManagedRecentResponses] 일부 설문 응답 쿼리 거부', {
      role: userAccess.role,
      rejectedCount: rejectedResults.length,
      firstErrorCode: rejectedResults[0]?.reason?.code,
      firstPath: rejectedResults[0]?.reason?.firestorePath ?? '',
    });
  }

  const mergedDocs = snapshots.flatMap((snapshot) => snapshot.docs).reduce((result, item) => {
    result.set(item.id, item);
    return result;
  }, new Map());

  return filterDeletedResponses([...mergedDocs.values()].map(mapResponseDoc), options.includeDeleted)
    .sort((first, second) => {
      const firstTime =
        first.submittedAt instanceof Timestamp ? first.submittedAt.toMillis() : 0;
      const secondTime =
        second.submittedAt instanceof Timestamp ? second.submittedAt.toMillis() : 0;

      return secondTime - firstTime;
    })
    .slice(0, limitCount);
}

function buildResponsePage(snapshot, pageSize) {
  return {
    responses: filterDeletedResponses(snapshot.docs.map(mapResponseDoc)),
    lastDoc: snapshot.docs[snapshot.docs.length - 1] ?? null,
    hasMore: Number.isFinite(pageSize) && pageSize > 0
      ? snapshot.docs.length === pageSize
      : false,
  };
}

export async function fetchResponsesBySurveyId(surveyId, options = {}) {
  ensureFirestoreReady();
  const { pageSize, lastDoc, paginated = false } = options;
  const queryConstraints = [
    where('surveyId', '==', surveyId),
    orderBy('submittedAt', 'desc'),
  ];

  if (lastDoc) {
    queryConstraints.push(startAfter(lastDoc));
  }

  if (Number.isFinite(pageSize) && pageSize > 0) {
    queryConstraints.push(limit(pageSize));
  }

  let snapshot;

  try {
    snapshot = await getDocs(query(responsesCollection, ...queryConstraints));
  } catch (error) {
    logFirestoreReadDenied(`responses?surveyId==${surveyId}`, error);
    throw error;
  }

  if (paginated) {
    return {
      ...buildResponsePage(snapshot, pageSize),
      source: 'surveyId',
    };
  }

  return filterDeletedResponses(snapshot.docs.map(mapResponseDoc));
}

export async function fetchResponsesBySurveyTitle(surveyTitle, options = {}) {
  ensureFirestoreReady();

  if (!surveyTitle?.trim()) {
    return options.paginated
      ? { responses: [], lastDoc: null, hasMore: false, source: 'surveyTitle' }
      : [];
  }

  const { pageSize, lastDoc, paginated = false } = options;
  const queryConstraints = [
    where('surveyTitle', '==', surveyTitle),
    orderBy('submittedAt', 'desc'),
  ];

  if (lastDoc) {
    queryConstraints.push(startAfter(lastDoc));
  }

  if (Number.isFinite(pageSize) && pageSize > 0) {
    queryConstraints.push(limit(pageSize));
  }

  let snapshot;

  try {
    snapshot = await getDocs(query(responsesCollection, ...queryConstraints));
  } catch (error) {
    logFirestoreReadDenied(`responses?surveyTitle==${surveyTitle}`, error);
    throw error;
  }

  if (paginated) {
    return {
      ...buildResponsePage(snapshot, pageSize),
      source: 'surveyTitle',
    };
  }

  return filterDeletedResponses(snapshot.docs.map(mapResponseDoc));
}

export async function fetchResponsesForSurvey(survey, userAccess = {}, options = {}) {
  ensureFirestoreReady();

  if (!survey?.id) {
    return options.paginated
      ? { responses: [], lastDoc: null, hasMore: false, source: 'surveyId' }
      : [];
  }

  if (options.paginated) {
    const source = options.source ?? 'surveyId';

    if (source === 'surveyTitle') {
      const page = await fetchResponsesBySurveyTitle(survey.title ?? '', options);
      return { ...page, responses: resolveLegacyResponseCandidates(survey.id, page.responses) };
    }

    const directPage = await fetchResponsesBySurveyId(survey.id, options);

    if (directPage.responses.length > 0 || options.lastDoc) {
      return directPage;
    }

    if (survey.id && !isDeletedSurvey(survey)) {
      return directPage;
    }

    const page = await fetchResponsesBySurveyTitle(survey.title ?? '', {
      ...options,
      lastDoc: null,
      source: 'surveyTitle',
    });
    return { ...page, responses: resolveLegacyResponseCandidates(survey.id, page.responses) };
  }

  if ([USER_ROLES.CREATOR, USER_ROLES.VIEWER].includes(userAccess.role)) {
    const normalizedEmail = String(userAccess.email ?? '').trim().toLowerCase();
    const responseQueries = [];

    if (userAccess.uid) {
      responseQueries.push(
        getDocs(query(responsesCollection, where('surveyOwnerUid', '==', userAccess.uid))),
      );
    }

    if (normalizedEmail) {
      responseQueries.push(
        getDocs(query(responsesCollection, where('surveyOwnerEmail', '==', normalizedEmail))),
      );
    }

    const snapshots = (await Promise.allSettled(responseQueries))
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    const mergedDocs = snapshots.flatMap((snapshot) => snapshot.docs).reduce((result, item) => {
      result.set(item.id, item);
      return result;
    }, new Map());

    return filterDeletedResponses([...mergedDocs.values()].map(mapResponseDoc))
      .filter((response) => response.surveyId === survey.id)
      .sort((first, second) => {
        const firstTime =
          first.submittedAt instanceof Timestamp ? first.submittedAt.toMillis() : 0;
        const secondTime =
          second.submittedAt instanceof Timestamp ? second.submittedAt.toMillis() : 0;

        return secondTime - firstTime;
      });
  }

  const directResponses = await fetchResponsesBySurveyId(survey.id);

  if (directResponses.length > 0 || !isDeletedSurvey(survey)) {
    return directResponses;
  }

  return resolveLegacyResponseCandidates(survey.id, await fetchResponsesBySurveyTitle(survey.title ?? ''));
}

export async function fetchResponseCountForSurvey(survey) {
  return Math.max(0, Number(survey?.responseCount) || 0);
}

export async function fetchAllResponsesForSurveyExport(survey) {
  ensureFirestoreReady();

  if (!survey?.id) {
    return [];
  }

  // orderBy는 submittedAt이 없는 과거 문서를 제외하므로 전체 조회는 ID만으로 읽는다.
  const directSnapshot = await getDocs(query(responsesCollection, where('surveyId', '==', survey.id)));
  const direct = filterDeletedResponses(directSnapshot.docs.map(mapResponseDoc)).sort((a, b) => {
    const first = a.submittedAt instanceof Timestamp ? a.submittedAt.toMillis() : 0;
    const second = b.submittedAt instanceof Timestamp ? b.submittedAt.toMillis() : 0;
    return second - first;
  });

  // 활성 설문의 목록 조회와 동일하게 설문 ID에 연결된 응답을 정본으로 사용한다.
  // ID 없는 과거 자료는 제목만으로 소속을 증명할 수 없어 합치지 않는다.
  if (direct.length > 0 || !isDeletedSurvey(survey)) {
    return direct;
  }

  let candidates;
  try {
    const title = String(survey.title ?? '').trim();
    const snapshot = title ? await getDocs(query(responsesCollection, where('surveyTitle', '==', title))) : null;
    candidates = snapshot ? filterDeletedResponses(snapshot.docs.map(mapResponseDoc)) : [];
  } catch (error) {
    if (!isPermissionDeniedError(error)) throw error;
    const legacyError = new Error('설문 ID로 조회된 응답은 없지만 과거 응답의 소속을 확인할 권한이 없습니다. 관리자에게 확인해주세요.');
    legacyError.code = 'legacy-responses-unverifiable';
    throw legacyError;
  }
  return resolveLegacyResponseCandidates(survey.id, candidates);
}

// 제목만으로는 동일 이름의 설문이나 복제본을 식별할 수 없다.
export function resolveLegacyResponseCandidates(surveyId, candidates = []) {
  if (candidates.some((response) => !String(response?.surveyId ?? '').trim())) {
    const error = new Error('설문 ID가 없는 과거 응답의 소속을 확인할 수 없습니다. 관리자에게 확인해주세요.');
    error.code = 'ambiguous-legacy-responses';
    throw error;
  }
  return candidates.filter((response) => response.surveyId === surveyId);
}

export async function hydrateSurveyResponseCounts(surveys = []) {
  const normalizedSurveys = Array.isArray(surveys) ? surveys : [];
  return normalizedSurveys.map((survey) => ({
    ...survey,
    responseCount: Math.max(0, Number(survey?.responseCount) || 0),
  }));
}

export async function updateResponseProcessing(responseId, { adminNote }) {
  ensureFirestoreReady();

  await updateDoc(doc(db, 'responses', responseId), {
    adminNote: typeof adminNote === 'string' ? adminNote.trim() : '',
    updatedAt: getIsoTimestamp(),
  });
}

// 신청 취소는 단순 상태 변경이 아니다. 현재 정원, 선택지/연령 quota, 중복 신청 lock을
// 같은 transaction에서 함께 반환해야 하므로 updateResponseStatus()와 분리한다.
// 설문 status는 의도적으로 변경하지 않는다. closed 설문을 자동 재공개하면 수동 마감
// 설문까지 다시 열릴 수 있기 때문이다.
export async function cancelApplicationResponse(responseId, cancelledBy = {}) {
  ensureFirestoreReady();

  const responseRef = doc(db, 'responses', responseId);
  const auditLogRef = doc(auditLogsCollection);
  const actor = {
    uid: String(cancelledBy?.uid ?? ''),
    email: String(cancelledBy?.email ?? ''),
    displayName: String(cancelledBy?.displayName ?? cancelledBy?.name ?? ''),
  };

  return runTransaction(db, async (transaction) => {
    const responseSnapshot = await transaction.get(responseRef);

    if (!responseSnapshot.exists()) {
      const error = new Error('취소할 응답을 찾을 수 없습니다.');
      error.code = 'not-found';
      throw error;
    }

    const response = mapResponseDoc(responseSnapshot);

    // 이미 취소된 과거/신규 응답은 기존 counter와 quota를 추측해 보정하지 않는다.
    // 두 번의 취소 요청이 겹쳐도 첫 transaction만 반영되도록 하는 no-op 계약이다.
    if (response.status === RESPONSE_STATUSES.CANCELLED) {
      return { responseId: String(responseId), surveyId: String(response.surveyId ?? ''), cancelled: false };
    }

    if (response.deleted) {
      const error = new Error('삭제된 응답은 취소할 수 없습니다.');
      error.code = 'failed-precondition';
      throw error;
    }

    const surveyId = String(response.surveyId ?? '').trim();

    if (!surveyId) {
      const error = new Error('응답에 연결된 설문 정보를 찾을 수 없습니다.');
      error.code = 'failed-precondition';
      throw error;
    }

    const surveyRef = doc(db, 'surveys', surveyId);
    const quotaConfigRef = doc(db, 'surveys', surveyId, 'quotaConfig', 'main');
    const quotaCountsRef = doc(db, 'surveys', surveyId, 'quotaCounts', 'main');
    const [surveySnapshot, quotaConfigSnapshot, quotaCountsSnapshot] = await Promise.all([
      transaction.get(surveyRef),
      transaction.get(quotaConfigRef),
      transaction.get(quotaCountsRef),
    ]);

    if (!surveySnapshot.exists()) {
      const error = new Error('연결된 설문 정보를 찾을 수 없습니다.');
      error.code = 'not-found';
      throw error;
    }

    const survey = mapSurveyDoc(surveySnapshot);
    const nextOptionQuotaCounts = { ...normalizeOptionQuotaCounts(survey.optionQuotaCounts) };

    (response.answers ?? []).forEach((answerItem) => {
      const matchedQuestion = (survey.questions ?? []).find(
        (question) => question.id === answerItem.questionId,
      );

      if (!matchedQuestion || !isOptionQuotaQuestion(matchedQuestion)) {
        return;
      }

      const selectedValues = getSelectedQuotaValues(answerItem.answer)
        .filter((selectedValue) => matchedQuestion.options.includes(selectedValue));

      selectedValues.forEach((selectedValue) => {
        const quotaKey = buildOptionQuotaKey(matchedQuestion.id, selectedValue);
        nextOptionQuotaCounts[quotaKey] = decrementCancellationCounter(
          nextOptionQuotaCounts[quotaKey],
          `선택지 정원(${matchedQuestion.title || matchedQuestion.id} / ${selectedValue})`,
        );
      });
    });

    const applicantKey = String(response.respondent?.applicantKey ?? '');
    const canResolveLocks = applicantKey && applicantKey !== ANONYMIZED_PII_MARKER;
    let applicantLockRefToDelete = null;
    const slotLockRefsToDelete = [];

    if (canResolveLocks) {
      const applicantLockRef = doc(
        db,
        'surveys',
        surveyId,
        'applicationApplicantLocks',
        buildApplicantLockDocumentId(applicantKey),
      );
      const applicantLockSnapshot = await transaction.get(applicantLockRef);

      if (shouldReleaseLock(applicantLockSnapshot.data(), responseId)) {
        applicantLockRefToDelete = applicantLockRef;
      }

      const slotSelections = Array.isArray(response.respondent?.slotSelections)
        ? response.respondent.slotSelections
        : [];

      for (const slotSelection of slotSelections) {
        if (!slotSelection?.questionId || !slotSelection?.slotValue) {
          continue;
        }

        const slotLockRef = doc(
          db,
          'surveys',
          surveyId,
          'applicationSlotLocks',
          buildApplicationSlotLockDocumentId(slotSelection.questionId, slotSelection.slotValue, applicantKey),
        );
        const slotLockSnapshot = await transaction.get(slotLockRef);

        if (shouldReleaseLock(slotLockSnapshot.data(), responseId)) {
          slotLockRefsToDelete.push(slotLockRef);
        }
      }
    }

    let nextQuotaCounts = null;

    if (response.quota?.ageGroupId && !quotaCountsSnapshot.exists()) {
      const error = new Error('연령 정원 집계 문서가 없어 신청 취소를 중단했습니다.');
      error.code = 'failed-precondition';
      throw error;
    }

    if (quotaCountsSnapshot.exists() && response.quota?.ageGroupId) {
      const quotaConfig = normalizeAgeQuotaConfig(
        quotaConfigSnapshot.exists() ? quotaConfigSnapshot.data() : createDefaultAgeQuotaConfig(),
      );
      const quotaCounts = normalizeAgeQuotaCounts(quotaCountsSnapshot.data(), quotaConfig);
      const ageGroupId = String(response.quota.ageGroupId);

      nextQuotaCounts = {
        ...quotaCounts,
        total: decrementCancellationCounter(quotaCounts.total, '연령 정원 전체 집계'),
        cells: {
          ...quotaCounts.cells,
          [ageGroupId]: decrementCancellationCounter(
            quotaCounts.cells?.[ageGroupId],
            `연령 정원(${ageGroupId})`,
          ),
        },
      };
    }

    const nextResponseCount = decrementCancellationCounter(survey.responseCount, '현재 신청 수');

    transaction.update(responseRef, {
      status: RESPONSE_STATUSES.CANCELLED,
      statusUpdatedAt: getIsoTimestamp(),
      statusUpdatedBy: actor.email || actor.uid,
      updatedAt: getIsoTimestamp(),
    });
    transaction.update(surveyRef, {
      responseCount: nextResponseCount,
      optionQuotaCounts: nextOptionQuotaCounts,
      updatedAt: serverTimestamp(),
    });

    if (nextQuotaCounts) {
      transaction.set(quotaCountsRef, {
        ...nextQuotaCounts,
        updatedAt: serverTimestamp(),
      });
    }

    if (applicantLockRefToDelete) {
      transaction.delete(applicantLockRefToDelete);
    }
    slotLockRefsToDelete.forEach((lockRef) => transaction.delete(lockRef));

    transaction.set(auditLogRef, {
      action: 'response_cancelled',
      surveyId,
      responseId: String(responseId),
      actor,
      metadata: {},
      createdAt: serverTimestamp(),
    });

    return {
      responseId: String(responseId),
      surveyId,
      cancelled: true,
      responseCount: nextResponseCount,
    };
  });
}

export async function updateResponseStatus(responseId, status, updatedBy = {}) {
  ensureFirestoreReady();
  const now = getIsoTimestamp();
  const updater =
    typeof updatedBy?.email === 'string' && updatedBy.email.trim()
      ? updatedBy.email.trim()
      : typeof updatedBy?.uid === 'string' && updatedBy.uid.trim()
        ? updatedBy.uid.trim()
        : '';

  const updates = {
    status: normalizeResponseStatus(status),
    statusUpdatedAt: now,
    updatedAt: now,
  };

  if (updater) {
    updates.statusUpdatedBy = updater;
  }

  await updateDoc(doc(db, 'responses', responseId), updates);
}

const ANONYMIZED_PII_MARKER = '[익명처리됨]';

/**
 * lock 문서가 지금 삭제하려는 그 응답이 만든 것인지 확인한다.
 * 32비트 해시(hashString) 충돌로 다른 응답의 lock을 잘못 계산해 지우는 것을 막는 안전장치.
 */
export function shouldReleaseLock(lockData, responseId) {
  return Boolean(lockData) && String(lockData.responseId ?? '') === String(responseId ?? '');
}

export async function deleteSurveyResponse(responseId, deletedBy = {}) {
  ensureFirestoreReady();
  const responseRef = doc(db, 'responses', responseId);
  const auditLogRef = doc(auditLogsCollection);
  const deletedByMeta = {
    uid: String(deletedBy?.uid ?? ''),
    email: String(deletedBy?.email ?? ''),
    displayName: String(deletedBy?.displayName ?? deletedBy?.name ?? ''),
  };

  return runTransaction(db, async (transaction) => {
    const responseSnapshot = await transaction.get(responseRef);

    if (!responseSnapshot.exists()) {
      const error = new Error('삭제할 응답을 찾을 수 없습니다.');
      error.code = 'not-found';
      throw error;
    }

    const response = mapResponseDoc(responseSnapshot);

    const deletionOutcome = getResponseDeletionOutcome(response);

    if (!deletionOutcome.deleted) {
      return deletionOutcome;
    }

    const surveyId = String(response.surveyId ?? '').trim();
    const surveyRef = surveyId ? doc(db, 'surveys', surveyId) : null;
    const quotaCountsRef = surveyId ? doc(db, 'surveys', surveyId, 'quotaCounts', 'main') : null;
    const quotaConfigRef = surveyId ? doc(db, 'surveys', surveyId, 'quotaConfig', 'main') : null;
    let surveySnapshot = null;
    let quotaConfigSnapshot = null;
    let quotaCountsSnapshot = null;
    let nextOptionQuotaCounts = null;
    let nextResponseCount = null;
    let nextQuotaCounts = null;

    if (deletionOutcome.capacityReleased) {
      if (!surveyRef) {
        const error = new Error('응답에 연결된 설문 정보가 없어 응답 삭제를 중단했습니다.');
        error.code = 'failed-precondition';
        throw error;
      }

      [surveySnapshot, quotaConfigSnapshot, quotaCountsSnapshot] = await Promise.all([
        transaction.get(surveyRef),
        transaction.get(quotaConfigRef),
        transaction.get(quotaCountsRef),
      ]);

      if (!surveySnapshot.exists()) {
        const error = new Error('연결된 설문 정보를 찾을 수 없어 응답 삭제를 중단했습니다.');
        error.code = 'not-found';
        throw error;
      }

      const survey = mapSurveyDoc(surveySnapshot);
      nextOptionQuotaCounts = { ...normalizeOptionQuotaCounts(survey.optionQuotaCounts) };

      (response.answers ?? []).forEach((answerItem) => {
        const matchedQuestion = (survey.questions ?? []).find(
          (question) => question.id === answerItem.questionId,
        );

        if (!matchedQuestion || !isOptionQuotaQuestion(matchedQuestion)) {
          return;
        }

        const selectedValues = getSelectedQuotaValues(answerItem.answer)
          .filter((selectedValue) => matchedQuestion.options.includes(selectedValue));

        if (selectedValues.length === 0) {
          return;
        }

        selectedValues.forEach((selectedValue) => {
          const quotaKey = buildOptionQuotaKey(matchedQuestion.id, selectedValue);
          nextOptionQuotaCounts[quotaKey] = decrementCancellationCounter(
            nextOptionQuotaCounts[quotaKey],
            `선택지 정원(${matchedQuestion.title || matchedQuestion.id} / ${selectedValue})`,
            '응답 삭제',
          );
        });
      });

      nextResponseCount = decrementCancellationCounter(survey.responseCount, '현재 신청 수', '응답 삭제');
    }

    // 중복신청/1인1슬롯 lock 정리: 응답이 삭제되어도 lock이 남으면 해당 신청자는
    // 영구히 재신청할 수 없다(KI-012). applicantKey가 익명처리된 경우는 안전하게
    // 재계산할 수 없어 건드리지 않는다(여러 익명 응답이 같은 마스킹 문자열을 공유).
    const applicantKey = String(response.respondent?.applicantKey ?? '');
    const canResolveLocks = surveyId && applicantKey && applicantKey !== ANONYMIZED_PII_MARKER;
    let applicantLockRefToDelete = null;
    const slotLockRefsToDelete = [];

    if (deletionOutcome.capacityReleased && canResolveLocks) {
      const applicantLockRef = doc(
        db,
        'surveys',
        surveyId,
        'applicationApplicantLocks',
        buildApplicantLockDocumentId(applicantKey),
      );
      const applicantLockSnapshot = await transaction.get(applicantLockRef);

      if (shouldReleaseLock(applicantLockSnapshot.data(), responseId)) {
        applicantLockRefToDelete = applicantLockRef;
      }

      const slotSelections = Array.isArray(response.respondent?.slotSelections)
        ? response.respondent.slotSelections
        : [];

      for (const slotSelection of slotSelections) {
        if (!slotSelection?.questionId || !slotSelection?.slotValue) {
          continue;
        }

        const slotLockRef = doc(
          db,
          'surveys',
          surveyId,
          'applicationSlotLocks',
          buildApplicationSlotLockDocumentId(slotSelection.questionId, slotSelection.slotValue, applicantKey),
        );
        const slotLockSnapshot = await transaction.get(slotLockRef);

        if (shouldReleaseLock(slotLockSnapshot.data(), responseId)) {
          slotLockRefsToDelete.push(slotLockRef);
        }
      }
    }

    if (deletionOutcome.capacityReleased && response.quota?.ageGroupId && !quotaCountsSnapshot.exists()) {
      const error = new Error('연령 정원 집계 문서가 없어 응답 삭제를 중단했습니다.');
      error.code = 'failed-precondition';
      throw error;
    }

    if (deletionOutcome.capacityReleased && quotaCountsSnapshot?.exists() && response.quota?.ageGroupId) {
      const quotaConfig = normalizeAgeQuotaConfig(
        quotaConfigSnapshot?.exists()
          ? quotaConfigSnapshot.data()
          : createDefaultAgeQuotaConfig(),
      );
      const quotaCounts = normalizeAgeQuotaCounts(quotaCountsSnapshot.data(), quotaConfig);
      const ageGroupId = String(response.quota.ageGroupId);
      const currentCellCount = normalizeQuotaNumber(quotaCounts.cells?.[ageGroupId], 0);

      nextQuotaCounts = {
        ...quotaCounts,
        total: decrementCancellationCounter(quotaCounts.total, '연령 정원 전체 집계', '응답 삭제'),
        cells: {
          ...quotaCounts.cells,
          [ageGroupId]: decrementCancellationCounter(
            currentCellCount,
            `연령 정원(${ageGroupId})`,
            '응답 삭제',
          ),
        },
      };
    }

    transaction.update(responseRef, {
      deleted: true,
      hiddenFromDefaultList: true,
      deletedAt: serverTimestamp(),
      deletedBy: deletedByMeta,
      updatedAt: getIsoTimestamp(),
    });

    if (deletionOutcome.capacityReleased && surveyRef && surveySnapshot?.exists()) {
      transaction.update(surveyRef, {
        responseCount: nextResponseCount,
        optionQuotaCounts: nextOptionQuotaCounts,
        updatedAt: serverTimestamp(),
      });
    }

    if (quotaCountsRef && nextQuotaCounts) {
      transaction.set(quotaCountsRef, {
        ...nextQuotaCounts,
        updatedAt: serverTimestamp(),
      });
    }

    if (applicantLockRefToDelete) {
      transaction.delete(applicantLockRefToDelete);
    }

    slotLockRefsToDelete.forEach((slotLockRef) => {
      transaction.delete(slotLockRef);
    });

    transaction.set(auditLogRef, {
      action: 'response_delete',
      surveyId,
      responseId: String(responseId),
      actor: deletedByMeta,
      deletedBy: deletedByMeta,
      deletedAt: serverTimestamp(),
      metadata: {},
      createdAt: serverTimestamp(),
    });

    return deletionOutcome;
  });
}

/**
 * 응답의 개인정보 질문 답변을 "[익명처리됨]"으로 덮어씁니다.
 * status, submittedAt, slot 집계 등 통계 관련 필드는 건드리지 않습니다.
 * Firestore rule: allow update if isAtLeastAdmin() — 관리자 전용.
 *
 * @param {string} responseId - 대상 응답 문서 ID
 * @param {string[]} targetQuestionIds - 익명 처리할 질문 ID 목록
 * @param {{ uid?: string, email?: string }} currentUser - 실행한 관리자 정보
 */
/**
 * 응답 문서의 개인정보를 "[익명처리됨]"으로 덮어씁니다.
 *
 * 처리 대상:
 *   - answers[].answer (targetQuestionIds에 해당하는 항목)
 *   - respondentName, respondentPhone (top-level 단축 필드)
 *   - respondent.applicantName, .applicantPhone, .applicantBirthDate
 *   - respondent.applicantKey (phone:xxx 또는 name-birth:xxx 형식의 식별키)
 *
 * 유지 대상 (통계/운영):
 *   - status, submittedAt, surveyId, adminNote
 *   - respondent.slotSelections, .clientSubmitId, .submittedFrom, .applicantKeyLabel
 *   - selectedSlotLabel
 */
export async function anonymizeResponsePii(responseId, targetQuestionIds = [], currentUser = {}) {
  ensureFirestoreReady();

  if (!responseId) {
    throw new Error('응답 ID가 없습니다.');
  }

  if (!Array.isArray(targetQuestionIds) || targetQuestionIds.length === 0) {
    throw new Error('익명 처리할 질문이 없습니다.');
  }

  const responseRef = doc(db, 'responses', responseId);
  const snapshot = await getDoc(responseRef);

  if (!snapshot.exists()) {
    throw new Error('응답을 찾을 수 없습니다.');
  }

  const data = snapshot.data();

  // 1. answers 배열: 대상 질문 답변만 교체
  const answers = Array.isArray(data.answers) ? data.answers : [];
  const targetIdSet = new Set(targetQuestionIds);
  const updatedAnswers = answers.map((answerItem) => {
    if (!targetIdSet.has(answerItem?.questionId)) {
      return answerItem;
    }
    return { ...answerItem, answer: '[익명처리됨]' };
  });

  // 2. respondent 객체: PII 필드만 교체, 슬롯·UUID 등 유지
  const existingRespondent = (typeof data.respondent === 'object' && data.respondent !== null)
    ? data.respondent
    : {};
  const updatedRespondent = {
    ...existingRespondent,
    applicantName: existingRespondent.applicantName ? '[익명처리됨]' : existingRespondent.applicantName,
    applicantPhone: existingRespondent.applicantPhone ? '[익명처리됨]' : existingRespondent.applicantPhone,
    applicantBirthDate: existingRespondent.applicantBirthDate ? '[익명처리됨]' : existingRespondent.applicantBirthDate,
    // applicantKey는 "phone:010-..." 또는 "name-birth:홍길동::..." 형식으로 원본 PII 포함
    applicantKey: existingRespondent.applicantKey ? '[익명처리됨]' : existingRespondent.applicantKey,
    // applicantKeyLabel("연락처 기준" 등), slotSelections, clientSubmitId, submittedFrom 유지
    // 2026-07 PII 보호 하드닝: 마스킹 미리보기와 KMS 암호문도 함께 지워야 한다 — 지우지 않으면
    // "익명화 완료"로 표시된 응답을 revealResponsePii로 여전히 복호화할 수 있게 되어 익명화 자체가
    // 무의미해진다.
    applicantNameMasked: existingRespondent.applicantNameMasked ? '[익명처리됨]' : existingRespondent.applicantNameMasked,
    applicantPhoneMasked: existingRespondent.applicantPhoneMasked ? '[익명처리됨]' : existingRespondent.applicantPhoneMasked,
    applicantBirthDateMasked: existingRespondent.applicantBirthDateMasked
      ? '[익명처리됨]'
      : existingRespondent.applicantBirthDateMasked,
    applicantPii: existingRespondent.applicantPii ? null : existingRespondent.applicantPii,
    piiProtected: existingRespondent.applicantPii ? false : existingRespondent.piiProtected,
    // answers[] PII 암호문도 대상 questionId만큼 함께 지운다 — 지우지 않으면 위에서 이미
    // '[익명처리됨]'으로 바꾼 answers[].answer와 달리 respondent.answersPii.values에는
    // 원문 암호문이 그대로 남아 revealResponsePii로 복호화할 수 있게 된다.
    answersPii: existingRespondent.answersPii?.values
      ? (() => {
          const remaining = Object.fromEntries(
            Object.entries(existingRespondent.answersPii.values).filter(
              ([questionId]) => !targetIdSet.has(questionId),
            ),
          );
          return Object.keys(remaining).length > 0
            ? { ...existingRespondent.answersPii, values: remaining }
            : null;
        })()
      : existingRespondent.answersPii,
  };

  await updateDoc(responseRef, {
    answers: updatedAnswers,
    // top-level 단축 필드 (RecentResponsesPage 등에서 직접 읽음)
    respondentName: data.respondentName ? '[익명처리됨]' : (data.respondentName ?? ''),
    respondentPhone: data.respondentPhone ? '[익명처리됨]' : (data.respondentPhone ?? ''),
    respondent: updatedRespondent,
    anonymizedAt: serverTimestamp(),
    anonymizedBy: {
      uid: String(currentUser?.uid ?? ''),
      email: String(currentUser?.email ?? ''),
    },
  });
}

export async function fetchDraftResponse({ userId, surveyId }) {
  ensureFirestoreReady();

  if (!userId || !surveyId) {
    return null;
  }

  const snapshot = await getDoc(doc(db, 'draftResponses', buildDraftResponseId(userId, surveyId)));

  return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

export async function saveDraftResponse({
  userId,
  surveyId,
  answers = {},
  lastQuestionId = '',
  responseMode = 'single',
  visibleQuestionIds = [],
  visibleSectionIds = [],
}) {
  ensureFirestoreReady();

  if (!userId || !surveyId) {
    return;
  }

  const draftRef = doc(draftResponsesCollection, buildDraftResponseId(userId, surveyId));
  const existingSnapshot = await getDoc(draftRef);

  await setDoc(
    draftRef,
    {
      userId,
      surveyId,
      answers,
      lastQuestionId,
      responseMode: responseMode === 'paged' ? 'paged' : 'single',
      visibleQuestionIds: Array.isArray(visibleQuestionIds) ? visibleQuestionIds : [],
      visibleSectionIds: Array.isArray(visibleSectionIds) ? visibleSectionIds : [],
      createdAt: existingSnapshot.exists() ? existingSnapshot.data().createdAt : getIsoTimestamp(),
      updatedAt: getIsoTimestamp(),
    },
    { merge: true },
  );
}

export async function deleteDraftResponse({ userId, surveyId }) {
  ensureFirestoreReady();

  if (!userId || !surveyId) {
    return;
  }

  await deleteDoc(doc(db, 'draftResponses', buildDraftResponseId(userId, surveyId)));
}

export function formatFirestoreDate(value) {
  if (value instanceof Timestamp) {
    return value.toDate().toLocaleString('ko-KR');
  }

  return '시간 정보 없음';
}

export function formatSurveyAnswer(answer, question = null) {
  if (question && isScaleQuestionType(question.questionType ?? question.type)) {
    const formattedScaleAnswer = formatScaleAnswer(answer, question);

    if (formattedScaleAnswer) {
      return formattedScaleAnswer;
    }
  }

  if (Array.isArray(answer)) {
    return answer.length > 0 ? answer.join(', ') : '응답 없음';
  }

  if (typeof answer === 'boolean') {
    return answer ? '동의함' : '미동의';
  }

  return answer || '응답 없음';
}

function normalizePhoneNumber(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits : '';
}

function normalizeApplicantName(value) {
  return String(value ?? '').trim().toLowerCase();
}

function normalizeApplicantBirthDate(value) {
  return String(value ?? '').trim();
}

// 32비트 다항 해시 (출력 공간 ~4.3B). lock document ID 생성 전용 — 암호학적 안전성 불필요.
// 충돌 시 정상 신청자를 중복으로 오탐할 수 있음. 신청자 수 증가(수만 명) 시 SHA-256 마이그레이션 검토.
// 주의: 알고리즘 변경 시 기존 lock 문서 ID가 달라져 진행 중인 폼 잠금이 무효화됨 — 폼 종료 후 마이그레이션 필요.
function hashString(value) {
  return String(value ?? '').split('').reduce((hash, character) => {
    const nextHash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    return nextHash;
  }, 7).toString(36);
}

function buildApplicantLockDocumentId(applicantKey) {
  return hashString(applicantKey);
}

function buildApplicationSlotLockDocumentId(questionId, slotValue, applicantKey) {
  return `${questionId}__${hashString(`${slotValue}::${applicantKey}`)}`;
}

function buildClientSubmitLockDocumentId(clientSubmitId) {
  return sanitizeDocumentId(clientSubmitId);
}

function buildClientSubmitResponseDocumentId(surveyId, clientSubmitId) {
  return `${sanitizeDocumentId(surveyId)}__${sanitizeDocumentId(clientSubmitId)}`;
}

function sanitizeDocumentId(value) {
  const sanitizedValue = String(value ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return sanitizedValue || createLocalId('doc');
}

export function extractApplicantIdentity(questions = [], answers = []) {
  const answerItems = getOrderedResponseAnswerItems(questions, answers);

  const findByType = (type) =>
    answerItems.find((item) => normalizeQuestionType(item.questionType) === type);
  const findByTitle = (patterns) =>
    answerItems.find((item) =>
      patterns.some((pattern) =>
        String(item.questionTitle ?? '').toLowerCase().includes(pattern),
      ),
    );

  const nameAnswer =
    findByTitle(['이름', '성명', 'name']) ??
    answerItems.find(
      (item) => normalizeQuestionType(item.questionType) === QUESTION_TYPES.SHORT_TEXT,
    );
  const phoneAnswer =
    findByType(QUESTION_TYPES.PHONE) ??
    findByTitle(['연락처', '전화', '휴대폰', 'phone']);
  const birthAnswer =
    findByTitle(['생년월일', 'birth', '생일']) ??
    answerItems.find(
      (item) =>
        normalizeQuestionType(item.questionType) === QUESTION_TYPES.DATE &&
        String(item.questionTitle ?? '').includes('생'),
    );

  const name = String(nameAnswer?.answer ?? '').trim();
  const phone = normalizePhoneNumber(phoneAnswer?.answer);
  const birthDate = normalizeApplicantBirthDate(birthAnswer?.answer);

  let applicantKey = '';
  let applicantKeyLabel = '';

  if (phone) {
    applicantKey = `phone:${phone}`;
    applicantKeyLabel = '연락처 기준';
  } else if (name && birthDate) {
    applicantKey = `name-birth:${normalizeApplicantName(name)}::${birthDate}`;
    applicantKeyLabel = '이름+생년월일 기준';
  }

  return {
    key: applicantKey,
    keyLabel: applicantKeyLabel,
    name,
    phone,
    birthDate,
  };
}

export function extractSlotSelections(questions = [], answers = [], optionQuotaCounts = {}) {
  const normalizedQuestions = normalizeQuestions(questions);
  const answerItems = getOrderedResponseAnswerItems(normalizedQuestions, answers);

  return answerItems.reduce((result, answerItem) => {
    const matchedQuestion = normalizedQuestions.find((question) => question.id === answerItem.questionId);

    if (!matchedQuestion || matchedQuestion.type !== QUESTION_TYPES.APPLICATION_SLOT_CHOICE) {
      return result;
    }

    const selectedValue = typeof answerItem.answer === 'string' ? answerItem.answer.trim() : '';

    if (!selectedValue) {
      return result;
    }

    const optionItem = getQuestionOptionItems(matchedQuestion, optionQuotaCounts).find(
      (option) => option.value === selectedValue,
    );

    result.push({
      questionId: matchedQuestion.id,
      questionTitle: matchedQuestion.title,
      slotValue: selectedValue,
      slotLabel: optionItem?.title || optionItem?.label || selectedValue,
    });

    return result;
  }, []);
}

export function getOrderedResponseAnswerItems(questions = [], answers = []) {
  const normalizedQuestionItems = normalizeQuestions(questions);

  const questionMap = new Map(
    normalizedQuestionItems.map((question, index) => [
      question.id,
      {
        ...question,
        index,
      },
    ]),
  );

  const normalizedAnswers = Array.isArray(answers) ? answers : [];
  const consumedIds = new Set();
  const items = [];

  normalizedQuestionItems.forEach((question, index) => {
    if (isNonResponseQuestionType(question.type)) {
      return;
    }

    const matchedAnswer = normalizedAnswers.find((answer) => answer?.questionId === question.id);

    if (matchedAnswer) {
      consumedIds.add(matchedAnswer.questionId);
      items.push({
        questionId: question.id,
        questionType: question.type,
        questionTitle: question.title,
        questionDescription: question.description,
        questionSettings: question.settings ?? {},
        questionMeta: question.meta ?? {},
        answer: matchedAnswer.answer,
        order: index,
      });
      return;
    }

    items.push({
      questionId: question.id,
      questionType: question.type,
      questionTitle: question.title,
      questionDescription: question.description,
      questionSettings: question.settings ?? {},
      questionMeta: question.meta ?? {},
      answer: '',
      order: index,
    });
  });

  normalizedAnswers.forEach((answer, index) => {
    if (answer?.questionId && consumedIds.has(answer.questionId)) {
      return;
    }

    const matchedQuestion = answer?.questionId ? questionMap.get(answer.questionId) : null;

    if (matchedQuestion && isNonResponseQuestionType(matchedQuestion.type)) {
      return;
    }

    items.push({
      questionId: answer?.questionId ?? `legacy-answer-${index + 1}`,
      questionType: matchedQuestion?.type ?? answer?.questionType ?? QUESTION_TYPES.SHORT_TEXT,
      questionTitle: matchedQuestion?.title ?? answer?.questionTitle ?? `질문 ${index + 1}`,
      questionDescription:
        matchedQuestion?.description ?? answer?.questionDescription ?? '',
      questionSettings: matchedQuestion?.settings ?? answer?.questionSettings ?? {},
      questionMeta: matchedQuestion?.meta ?? answer?.questionMeta ?? {},
      answer: answer?.answer,
      order: matchedQuestion?.index ?? questions.length + index,
    });
  });

  return items.sort((first, second) => first.order - second.order);
}

/**
 * 2026-07-14 원본 유실 판정(docs/admin-original-pii-export-fix.md 참고): piiProtected가
 * false인데 applicantPii(KMS 암호문)도 없고 applicantName(원문 저장 필드) 자체가 아예 없는
 * 경우 — 2026-07-12 커밋 배포 이후 이 수정이 배포되기 전까지 저장된 응답이다. answers[]의
 * 이름/연락처 문항도 저장 시점에 이미 마스킹값으로 영구 대체되어 있어 어떤 코드로도 원본을
 * 복구할 수 없다. applicantNameMasked가 존재해야만(2026-07-12 이후 코드가 실행됐다는 뜻)
 * 판정 대상이다 — 그 이전(진짜 레거시) 응답은 애초에 이 필드가 없으므로 해당하지 않는다.
 * @param {object} [respondent]
 */
export function isOriginalPiiLost(respondent) {
  if (!respondent) return false;
  return (
    respondent.piiProtected === false &&
    !respondent.applicantPii &&
    respondent.applicantNameMasked !== undefined &&
    respondent.applicantName === undefined
  );
}

// 2026-07 PII 보호 하드닝: response.respondent.piiProtected가 true인 응답(신규 제출분)은
// answers에서 이름/연락처를 다시 뽑아내지 않고 마스킹된 미리보기 필드를 기본값으로 쓴다.
// revealedPii가 주어지면(관리자가 명시적으로 원문보기를 실행한 경우) 그 값을 최우선 사용한다.
// 기존(비보호) 응답은 종전과 동일하게 answers에서 직접 추출한다 — 동작 변경 없음.
// 2026-07-14 수정: isOriginalPiiLost()가 true인 응답은 마스킹값을 원문인 것처럼 조용히 보여주지
// 않고 "[원본 확인 불가]"를 반환한다 — 원본 유실과 정상 마스킹 표시를 화면에서 구분하기 위함.
export function extractApplicationResponseSummary(questions = [], response = {}, { revealedPii } = {}) {
  const answerItems = getOrderedResponseAnswerItems(questions, response.answers);

  const findByType = (type) =>
    answerItems.find((item) => normalizeQuestionType(item.questionType) === type);
  const findByTitle = (patterns) =>
    answerItems.find((item) =>
      patterns.some((pattern) => String(item.questionTitle ?? '').toLowerCase().includes(pattern)),
    );

  const primaryAnswer =
    answerItems.find((item) =>
      [
        QUESTION_TYPES.SINGLE_CHOICE,
        QUESTION_TYPES.DROPDOWN,
        QUESTION_TYPES.MULTIPLE_CHOICE,
        QUESTION_TYPES.APPLICATION_SLOT_CHOICE,
      ].includes(normalizeQuestionType(item.questionType)),
    ) ?? answerItems[0];

  const isPiiProtected = response?.respondent?.piiProtected === true;
  const isOriginalLost = isOriginalPiiLost(response?.respondent);
  let name;
  let phone;

  if (revealedPii) {
    name = revealedPii.name ?? '';
    phone = revealedPii.phone ?? '';
  } else if (isOriginalLost) {
    name = '[원본 확인 불가]';
    phone = '[원본 확인 불가]';
  } else if (isPiiProtected) {
    name = response.respondent?.applicantNameMasked ?? '';
    phone = response.respondent?.applicantPhoneMasked ?? '';
  } else {
    const nameAnswer =
      findByTitle(['이름', '성명', 'name']) ??
      answerItems.find((item) => normalizeQuestionType(item.questionType) === QUESTION_TYPES.SHORT_TEXT);
    const phoneAnswer =
      findByType(QUESTION_TYPES.PHONE) ?? findByTitle(['연락처', '전화', '휴대폰', 'phone']);
    name = formatSurveyAnswer(nameAnswer?.answer);
    phone = formatSurveyAnswer(phoneAnswer?.answer);
  }

  return {
    answerItems,
    name,
    phone,
    isPiiProtected,
    isOriginalLost,
    primaryValue: formatSurveyAnswer(primaryAnswer?.answer),
  };
}

function normalizeComparableValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim());
  }

  if (typeof value === 'boolean') {
    return value;
  }

  return String(value ?? '').trim();
}

export function evaluateBranchCondition(condition, answersByQuestionId = {}) {
  const answer = answersByQuestionId[condition.questionId];
  const normalizedAnswer = normalizeComparableValue(answer);
  const normalizedValue = normalizeComparableValue(condition.value);

  switch (normalizeConditionOperator(condition.operator)) {
    case CONDITION_OPERATORS.NOT_EQUALS:
      return Array.isArray(normalizedAnswer)
        ? !normalizedAnswer.includes(String(normalizedValue))
        : normalizedAnswer !== normalizedValue;
    case CONDITION_OPERATORS.INCLUDES:
      return Array.isArray(normalizedAnswer)
        ? normalizedAnswer.includes(String(normalizedValue))
        : String(normalizedAnswer).includes(String(normalizedValue));
    case CONDITION_OPERATORS.NOT_INCLUDES:
      return Array.isArray(normalizedAnswer)
        ? !normalizedAnswer.includes(String(normalizedValue))
        : !String(normalizedAnswer).includes(String(normalizedValue));
    case CONDITION_OPERATORS.IS_EMPTY:
      return Array.isArray(normalizedAnswer)
        ? normalizedAnswer.length === 0
        : !String(normalizedAnswer ?? '').trim();
    case CONDITION_OPERATORS.IS_NOT_EMPTY:
      return Array.isArray(normalizedAnswer)
        ? normalizedAnswer.length > 0
        : Boolean(String(normalizedAnswer ?? '').trim());
    case CONDITION_OPERATORS.EQUALS:
    default:
      return Array.isArray(normalizedAnswer)
        ? normalizedAnswer.includes(String(normalizedValue))
        : normalizedAnswer === normalizedValue;
  }
}

export function evaluateConditionGroup(
  conditions = [],
  combinator = CONDITION_COMBINATORS.AND,
  answersByQuestionId = {},
) {
  if (!Array.isArray(conditions) || conditions.length === 0) {
    return true;
  }

  const results = conditions.map((condition) =>
    evaluateBranchCondition(condition, answersByQuestionId),
  );

  return normalizeConditionCombinator(combinator) === CONDITION_COMBINATORS.OR
    ? results.some(Boolean)
    : results.every(Boolean);
}

function getAnswerForBranching(question, rawAnswer) {
  if (question.type === QUESTION_TYPES.MULTIPLE_CHOICE) {
    return Array.isArray(rawAnswer) ? rawAnswer : [];
  }

  return rawAnswer ?? '';
}

function normalizeRuntimeBranchAction(action) {
  if (action === 'goToQuestion' || action === 'go_to_question' || action === 'goTo') {
    return BRANCH_ACTIONS.GO_TO;
  }

  return normalizeBranchAction(action);
}

function getCompatibleOptionBranch(question = {}, answer) {
  const branchSources = [
    question.optionBranches,
    question.optionBranching,
    question.branches,
  ].filter(Boolean);
  const answerValues = Array.isArray(answer) ? answer : [answer];

  for (const source of branchSources) {
    if (Array.isArray(source)) {
      const matchedBranch = source.find((branch) => {
        const branchOption =
          branch?.whenOption ?? branch?.option ?? branch?.value ?? branch?.optionValue ?? '';
        return answerValues.includes(branchOption);
      });

      if (matchedBranch) {
        return matchedBranch;
      }
    } else if (source && typeof source === 'object') {
      const matchedKey = answerValues.find((value) => source[value]);

      if (matchedKey) {
        return source[matchedKey];
      }
    }
  }

  const optionItems = Array.isArray(question.options) ? question.options : [];

  if (optionItems.some((option) => option && typeof option === 'object')) {
    return optionItems.find((option) => {
      const optionValue = option?.value ?? option?.label ?? option?.title ?? '';
      return answerValues.includes(optionValue);
    });
  }

  return null;
}

function getBranchTargetQuestionId(branch = {}) {
  return (
    branch.targetQuestionId ??
    branch.nextQuestionId ??
    branch.targetId ??
    branch.questionId ??
    ''
  );
}

function getQuestionBranchOutcome(question, answer) {
  const compatibleBranch = getCompatibleOptionBranch(question, answer);

  if (compatibleBranch) {
    const action = normalizeRuntimeBranchAction(
      compatibleBranch.branchAction ?? compatibleBranch.action,
    );
    const targetQuestionId = getBranchTargetQuestionId(compatibleBranch);

    if (action === BRANCH_ACTIONS.END || targetQuestionId) {
      return {
        action: action === BRANCH_ACTIONS.END ? BRANCH_ACTIONS.END : BRANCH_ACTIONS.GO_TO,
        targetQuestionId,
      };
    }
  }

  if (!question?.branching?.enabled) {
    return {
      action: BRANCH_ACTIONS.NEXT,
      targetQuestionId: '',
    };
  }

  const branchRules = Array.isArray(question.branching.rules) ? question.branching.rules : [];
  const matchedRule = branchRules.find((rule) => {
    if (Array.isArray(answer)) {
      return answer.includes(rule.whenOption);
    }

    return answer === rule.whenOption;
  });

  if (matchedRule) {
    return {
      action: normalizeRuntimeBranchAction(matchedRule.action),
      targetQuestionId: matchedRule.targetQuestionId ?? '',
    };
  }

  return {
    action: normalizeRuntimeBranchAction(question.branching.fallbackAction),
    targetQuestionId: question.branching.fallbackTargetQuestionId ?? '',
  };
}

function buildBranchTargetGroups(questions = []) {
  return questions.reduce((result, question) => {
    const targetIds = new Set();

    (question.branching?.rules ?? []).forEach((rule) => {
      if (normalizeRuntimeBranchAction(rule.action) === BRANCH_ACTIONS.GO_TO && rule.targetQuestionId) {
        targetIds.add(rule.targetQuestionId);
      }
    });

    if (question.branching?.fallbackTargetQuestionId) {
      targetIds.add(question.branching.fallbackTargetQuestionId);
    }

    [question.optionBranches, question.optionBranching, question.branches].forEach((source) => {
      if (Array.isArray(source)) {
        source.forEach((branch) => {
          const targetQuestionId = getBranchTargetQuestionId(branch);
          if (targetQuestionId) {
            targetIds.add(targetQuestionId);
          }
        });
      } else if (source && typeof source === 'object') {
        Object.values(source).forEach((branch) => {
          const targetQuestionId = getBranchTargetQuestionId(branch);
          if (targetQuestionId) {
            targetIds.add(targetQuestionId);
          }
        });
      }
    });

    (question.options ?? []).forEach((option) => {
      if (option && typeof option === 'object') {
        const targetQuestionId = getBranchTargetQuestionId(option);
        if (targetQuestionId) {
          targetIds.add(targetQuestionId);
        }
      }
    });

    if (targetIds.size > 0) {
      result.set(question.id, targetIds);
    }

    return result;
  }, new Map());
}

export function computeBranchingProgress({
  survey,
  answersByQuestionId = {},
}) {
  const normalizedQuestions = alignQuestionsToSections(survey?.questions ?? [], survey?.sections ?? []);
  const normalizedSections = normalizeSurveySections(survey?.sections ?? [], normalizedQuestions);
  const visibleSections = normalizedSections.filter((section) =>
    evaluateConditionGroup(
      section.visibilityConditions,
      section.visibilityCombinator,
      answersByQuestionId,
    ),
  );

  const questionsBySectionId = new Map(
    visibleSections.map((section) => [
      section.id,
      normalizedQuestions.filter((question) => question.sectionId === section.id),
    ]),
  );

  const flattenedQuestions = visibleSections.flatMap((section) =>
    questionsBySectionId.get(section.id) ?? [],
  );
  const questionMap = new Map(flattenedQuestions.map((question) => [question.id, question]));
  const branchTargetGroups = buildBranchTargetGroups(flattenedQuestions);
  const branchSourceByTargetId = new Map();

  branchTargetGroups.forEach((targetIds, sourceQuestionId) => {
    targetIds.forEach((targetQuestionId) => {
      if (!branchSourceByTargetId.has(targetQuestionId)) {
        branchSourceByTargetId.set(targetQuestionId, sourceQuestionId);
      }
    });
  });

  const orderedVisibleQuestions = [];
  const groupedSections = [];
  const visitedQuestionIds = new Set();
  let termination = null;
  let activeBranchSourceId = '';

  if (flattenedQuestions.length === 0) {
    return {
      visibleSections,
      groupedSections: [],
      visibleQuestions: [],
      termination: null,
    };
  }

  let currentQuestion = flattenedQuestions[0];

  while (currentQuestion && !visitedQuestionIds.has(currentQuestion.id)) {
    const currentQuestionIndex = flattenedQuestions.findIndex(
      (item) => item.id === currentQuestion.id,
    );
    const currentSection = visibleSections.find((section) => section.id === currentQuestion.sectionId);
    const currentSectionQuestions = questionsBySectionId.get(currentQuestion.sectionId) ?? [];
    const currentSectionQuestionIndex = currentSectionQuestions.findIndex(
      (item) => item.id === currentQuestion.id,
    );
    const isLastQuestionInSection =
      currentSectionQuestionIndex >= 0 &&
      currentSectionQuestionIndex === currentSectionQuestions.length - 1;
    let fallbackNextQuestion = flattenedQuestions[currentQuestionIndex + 1];
    const currentBranchSourceId = branchSourceByTargetId.get(currentQuestion.id);

    if (activeBranchSourceId && currentBranchSourceId === activeBranchSourceId) {
      const activeTargetIds = branchTargetGroups.get(activeBranchSourceId) ?? new Set();
      let nextIndex = currentQuestionIndex + 1;

      while (
        nextIndex < flattenedQuestions.length &&
        activeTargetIds.has(flattenedQuestions[nextIndex]?.id)
      ) {
        nextIndex += 1;
      }

      fallbackNextQuestion = flattenedQuestions[nextIndex];
    }

    if (
      currentSection?.terminationEnabled &&
      evaluateConditionGroup(
        currentSection.terminationConditions,
        currentSection.terminationCombinator,
        answersByQuestionId,
      )
    ) {
      termination = {
        sectionId: currentSection.id,
        message: currentSection.terminationMessage || '조건에 따라 응답이 종료되었습니다.',
      };
      break;
    }

    visitedQuestionIds.add(currentQuestion.id);
    orderedVisibleQuestions.push(currentQuestion);

    const currentAnswer = getAnswerForBranching(
      currentQuestion,
      answersByQuestionId[currentQuestion.id],
    );

    if (isNonResponseQuestionType(currentQuestion.type)) {
      currentQuestion = fallbackNextQuestion;
      continue;
    }

    if (isAnswerEmpty({ ...currentQuestion, required: true }, currentAnswer)) {
      if (
        currentQuestion.branching?.enabled ||
        branchTargetGroups.has(currentQuestion.id) ||
        (activeBranchSourceId && currentBranchSourceId === activeBranchSourceId)
      ) {
        currentQuestion = null;
        continue;
      }

      currentQuestion = fallbackNextQuestion;
      continue;
    }

    const branchOutcome = getQuestionBranchOutcome(currentQuestion, currentAnswer);

    if (branchOutcome.action === BRANCH_ACTIONS.END) {
      termination = {
        sectionId: currentQuestion.sectionId,
        message: currentQuestion.description || '조건에 따라 응답이 종료되었습니다.',
      };
      break;
    }

    if (
      branchOutcome.action === BRANCH_ACTIONS.GO_TO &&
      branchOutcome.targetQuestionId &&
      questionMap.has(branchOutcome.targetQuestionId)
    ) {
      activeBranchSourceId = currentQuestion.id;
      currentQuestion = questionMap.get(branchOutcome.targetQuestionId);
      continue;
    }

    if (!currentBranchSourceId || currentBranchSourceId !== activeBranchSourceId) {
      activeBranchSourceId = '';
    }

    if (isLastQuestionInSection && currentSection) {
      const pageEndAction = currentSection.pageEndAction ?? 'next';

      if (pageEndAction === 'submit' && !fallbackNextQuestion) {
        currentQuestion = null;
        continue;
      }

      if (pageEndAction === 'end') {
        termination = {
          sectionId: currentSection.id,
          message: currentSection.terminationMessage || '여기서 응답이 종료되었습니다.',
        };
        break;
      }

      if (
        pageEndAction === 'go_to_section' &&
        currentSection.pageEndTargetSectionId &&
        currentSection.pageEndTargetSectionId !== currentSection.id
      ) {
        const targetSectionQuestions =
          questionsBySectionId.get(currentSection.pageEndTargetSectionId) ?? [];

        if (targetSectionQuestions[0]) {
          currentQuestion = targetSectionQuestions[0];
          continue;
        }
      }
    }

    currentQuestion = fallbackNextQuestion;
  }

  visibleSections.forEach((section) => {
    const sectionQuestions = orderedVisibleQuestions.filter(
      (question) => question.sectionId === section.id,
    );

    if (sectionQuestions.length > 0) {
      groupedSections.push({
        ...section,
        questions: sectionQuestions,
      });
    }
  });

  return {
    visibleSections,
    groupedSections,
    visibleQuestions: orderedVisibleQuestions,
    termination,
  };
}

export function getFirestoreErrorMessage(error, fallbackMessage) {
  const errorCode = error?.code ?? '';
  const rawMessage = error?.message ?? '';

  if (errorCode === 'permission-denied' || rawMessage.includes('Missing or insufficient permissions')) {
    return '이 작업을 할 권한이 없습니다. 계정 권한과 Firestore 규칙을 확인해주세요.';
  }

  if (errorCode === 'failed-precondition') {
    return 'Firestore 인덱스가 필요합니다. firestore.indexes.json 배포 상태를 확인해주세요.';
  }

  return fallbackMessage;
}
