import { describe, expect, it } from 'vitest';
import { buildViewerSurveyLists } from '../src/utils/sharedSurveyList.js';

describe('shared survey list', () => {
  const owner = (survey) => survey.ownerUid === 'me' || (!survey.ownerUid && survey.ownerEmail === 'me@example.com');

  it('deduplicates all surveys by survey id and keeps a shared survey as a viewer card', () => {
    const lists = buildViewerSurveyLists({
      managedSurveys: [{ id: 'org' }, { id: 'owned', ownerUid: 'me' }],
      sharedSurveys: [{ id: 'shared' }, { id: 'org' }],
      isOwner: owner,
    });
    expect(lists.all.map((survey) => survey.id)).toEqual(['org', 'owned', 'shared']);
    expect(lists.managed.map((survey) => survey.id)).toEqual(['owned']);
    expect(lists.shared.map((survey) => survey.id)).toEqual(['shared', 'org']);
  });

  it('moves viewer to managed after owner transfer and removes a fully revoked owner', () => {
    const afterViewerToOwner = buildViewerSurveyLists({
      managedSurveys: [{ id: 'transfer', ownerUid: 'me' }],
      sharedSurveys: [],
      isOwner: owner,
    });
    expect(afterViewerToOwner.managed.map((survey) => survey.id)).toEqual(['transfer']);
    expect(afterViewerToOwner.shared).toEqual([]);

    const afterFullRevocation = buildViewerSurveyLists({
      managedSurveys: [],
      sharedSurveys: [],
      isOwner: owner,
    });
    expect(afterFullRevocation.all).toEqual([]);
  });

  it('keeps a former owner in shared only when a replacement viewer grant exists', () => {
    const lists = buildViewerSurveyLists({
      managedSurveys: [],
      sharedSurveys: [{ id: 'transfer', ownerUid: 'new-owner' }],
      isOwner: owner,
    });
    expect(lists.managed).toEqual([]);
    expect(lists.shared.map((survey) => survey.id)).toEqual(['transfer']);
  });
});
