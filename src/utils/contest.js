function isCombinedDiv1Div2Contest(contestName) {
  if (!contestName) return false;
  const name = contestName.toLowerCase();
  const hasDiv1 = name.includes('div. 1') || name.includes('div 1');
  const hasDiv2 = name.includes('div. 2') || name.includes('div 2');
  return hasDiv1 && hasDiv2;
}

function getContestType(contestName, contestId) {
  if (contestId && contestId >= 100000) return 'gym';
  if (!contestName) return 'other';
  const name = contestName.toLowerCase();
  if (name.includes('gym')) return 'gym';
  if (name.includes('educational')) return 'educational';
  if (name.includes('global')) return 'global';
  if (isCombinedDiv1Div2Contest(contestName)) return 'combined';
  if (name.includes('div. 4') || name.includes('div 4')) return 'div4';
  if (name.includes('div. 3') || name.includes('div 3')) return 'div3';
  if (name.includes('div. 1') || name.includes('div 1')) return 'div1';
  if (name.includes('div. 2') || name.includes('div 2')) return 'div2';
  return 'other';
}

function getContestTypeLabel(type) {
  const labels = {
    div1: 'Div. 1',
    div2: 'Div. 2',
    div3: 'Div. 3',
    div4: 'Div. 4',
    combined: 'Div. 1 + Div. 2',
    educational: 'Educational',
    global: 'Global',
    gym: 'Gym',
    other: 'Other'
  };
  return labels[type] || 'Other';
}

function getContestUrl(contestId) {
  if (contestId >= 100000) {
    return `https://codeforces.com/gym/${contestId}`;
  }
  return `https://codeforces.com/contest/${contestId}`;
}

/** A page of a contest or gym, e.g. getContestPageUrl(1, 'my'). */
function getContestPageUrl(contestId, path = '') {
  const section = contestId >= 100000 ? 'gym' : 'contest';
  return `https://codeforces.com/${section}/${contestId}${path ? `/${path}` : ''}`;
}

function getProblemUrl(contestId, problemIndex) {
  if (contestId >= 100000) {
    return `https://codeforces.com/gym/${contestId}/problem/${problemIndex}`;
  }
  return `https://codeforces.com/contest/${contestId}/problem/${problemIndex}`;
}

function getVirtualContestKey(contestId, startTimeSeconds) {
  return `${contestId}_${startTimeSeconds}`;
}

/** True for placeholder names produced before contest metadata was known. */
function isPlaceholderContestName(name) {
  return !name || /^(Gym )?Contest \d+$/.test(name);
}

function getVirtualStandingsUrl(contestId) {
  if (contestId >= 100000) {
    return `https://codeforces.com/gym/${contestId}/standings`;
  }
  return `https://codeforces.com/contest/${contestId}/standings`;
}

export {
  isCombinedDiv1Div2Contest,
  getContestType,
  getContestTypeLabel,
  getContestUrl,
  getContestPageUrl,
  getProblemUrl,
  getVirtualContestKey,
  getVirtualStandingsUrl,
  isPlaceholderContestName
};
