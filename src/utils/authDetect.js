const NON_HANDLE_WORDS = new Set(['register', 'enter', 'login']);

/**
 * Detects the logged-in Codeforces user from a Codeforces page document.
 *
 * @param {Document} doc
 * @returns {{handle: string|null, userClass: string|null} | null}
 *   { handle } when logged in, { handle: null } when clearly logged out,
 *   null when the page doesn't contain a recognizable header.
 */
function detectAuthFromDocument(doc) {
  if (!doc) return null;
  const header = doc.querySelector('.lang-chooser') || doc.querySelector('#header');
  if (!header) return null;

  const logoutLink = doc.querySelector('.lang-chooser a[href*="logout"], #header a[href*="logout"], a[href*="logout"]');
  if (logoutLink) {
    const profileLink = doc.querySelector('.lang-chooser a[href*="/profile/"], #header a[href*="/profile/"]');
    if (!profileLink) return null;
    const href = profileLink.getAttribute('href') || '';
    const match = href.match(/\/profile\/([^/?#]+)/);
    const handle = (match ? decodeURIComponent(match[1]) : profileLink.textContent || '').trim();
    if (handle && !NON_HANDLE_WORDS.has(handle.toLowerCase())) {
      return { handle, userClass: profileLink.className || '' };
    }
    return null;
  }

  const enterLink = doc.querySelector('.lang-chooser a[href*="enter"], #header a[href*="enter"], .lang-chooser a[href*="register"]');
  if (enterLink) return { handle: null, userClass: null };
  return null;
}

export { detectAuthFromDocument };
