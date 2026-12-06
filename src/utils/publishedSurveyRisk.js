// 제목·설명 편집은 제외하고 응답 흐름/해석에 영향을 주는 구조만 비교한다.
export function publishedSurveyRiskSnapshot({ questions, sections, quotaEnabled, maxResponses, quotaConfig }) {
  return JSON.stringify({
    questions: questions.map(({ id, type, options, required, sectionId, branching, visibilityConditions, settings, meta }) => ({ id, type, options, required, sectionId, branching, visibilityConditions, settings, meta })),
    sections: sections.map(({ id, visibilityConditions, terminationEnabled, terminationConditions, questionIds }) => ({ id, visibilityConditions, terminationEnabled, terminationConditions, questionIds })),
    quotaEnabled, maxResponses, quotaConfig,
  });
}

export function shouldConfirmPublishedEdit({ isEditMode, publishedAtLoad, responseCount, previous, current }) {
  return Boolean(isEditMode && publishedAtLoad && (responseCount === null || responseCount > 0) && previous !== current);
}
