// 전체 조회 성공과 페이지 목록은 빈 배열일 때도 서로 대체하지 않는다.
export function getRawExportScope(status, allResponses, loadedResponses) {
  const complete = status === 'ready';
  const responses = complete ? allResponses : loadedResponses;
  return { complete, responses: Array.isArray(responses) ? responses : [] };
}

export function rawExportFilename(title, scope, extension) {
  const range = scope.complete ? '' : `조회분-${scope.responses.length}건-`;
  return `${title}-${range}응답원본.${extension}`;
}
