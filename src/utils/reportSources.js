// 보고서 권한 검사는 기존 fetchReport에 맡기고 응답 조회 실패만 분리한다.
export async function loadReportSources(fetchResponses, fetchReport) {
  const [result, report] = await Promise.all([
    fetchResponses().then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
    fetchReport(),
  ]);
  if (result.error && !report) throw result.error;
  return { responses: result.data, report, responseError: result.error };
}
