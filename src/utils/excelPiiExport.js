const NAME_KEYWORDS = ['이름', '성명', '성함', 'name'];
const PHONE_KEYWORDS = ['연락처', '전화', '휴대폰', '핸드폰', '전화번호', '휴대전화', 'phone', 'tel'];

function questionTitle(question = {}) {
  return String(question.title ?? question.questionTitle ?? '').toLowerCase();
}

export function isPhoneExportColumn(question = {}) {
  const type = String(question.type ?? question.questionType ?? '').toLowerCase();
  return type === 'phone' || type === 'tel' || PHONE_KEYWORDS.some((keyword) => questionTitle(question).includes(keyword));
}

export function isNameExportColumn(question = {}) {
  return NAME_KEYWORDS.some((keyword) => questionTitle(question).includes(keyword));
}

/**
 * Returns a server-revealed original answer only for identity fields that the
 * business Excel exports are allowed to contain. Other PII, such as addresses,
 * deliberately remains on its ordinary export path.
 */
export function getRevealedIdentityAnswer(answerItem = {}, revealedPii) {
  const answers = revealedPii?.piiProtected === true ? revealedPii.answers : null;
  const questionId = answerItem.questionId;
  if (
    !answers ||
    !questionId ||
    (!isNameExportColumn(answerItem) && !isPhoneExportColumn(answerItem)) ||
    !Object.prototype.hasOwnProperty.call(answers, questionId)
  ) {
    return { found: false, value: undefined };
  }

  return { found: true, value: answers[questionId] };
}
