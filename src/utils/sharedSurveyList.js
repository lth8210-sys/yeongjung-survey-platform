function uniqueById(surveys = []) {
  const byId = new Map();
  surveys.filter(Boolean).forEach((survey) => {
    if (survey?.id && !byId.has(survey.id)) byId.set(survey.id, survey);
  });
  return [...byId.values()];
}

// Ownership is passed in from the canonical AuthContext predicate so legacy
// owner fallback remains identical to the rest of the application.
export function buildViewerSurveyLists({ managedSurveys = [], sharedSurveys = [], isOwner }) {
  const ownsSurvey = typeof isOwner === 'function' ? isOwner : () => false;
  const managed = uniqueById(managedSurveys).filter(ownsSurvey);
  const shared = uniqueById(sharedSurveys).filter((survey) => !ownsSurvey(survey));
  const all = uniqueById([...managedSurveys, ...shared]);

  return { all, managed, shared };
}
