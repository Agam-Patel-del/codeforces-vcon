import { detectAuthFromDocument } from '../utils/authDetect.js';

(function () {
  'use strict';

  const VIRTUAL_CONTESTS_ID = 'cf-virtual-contests-nav';
  const OBSERVER_DEBOUNCE_MS = 250;

  function getExtensionPageUrl() {
    return chrome.runtime.getURL('virtual-contests.html');
  }

  function detectHandle() {
    try {
      return detectAuthFromDocument(document);
    } catch (e) {
      console.error('Error detecting Codeforces handle:', e);
      return null;
    }
  }

  function insertNavItem() {
    try {
      if (document.getElementById(VIRTUAL_CONTESTS_ID)) return true;

      const contestsLink = document.querySelector('#header a[href="/contests"], .menu-list-container a[href="/contests"], .main-menu-list a[href="/contests"]');
      if (!contestsLink) return false;

      const parentLi = contestsLink.closest('li');
      if (!parentLi) return false;

      const newLi = document.createElement('li');
      newLi.id = VIRTUAL_CONTESTS_ID;

      const newA = document.createElement('a');
      newA.href = getExtensionPageUrl();
      newA.textContent = 'Virtuals';
      newA.target = '_blank';
      newA.rel = 'noopener';

      // Copy base classes while ensuring active states (like 'current') are not inherited
      newA.className = contestsLink.className ? contestsLink.className.replace(/\bcurrent\b/g, '').trim() : '';
      newLi.className = parentLi.className ? parentLi.className.replace(/\bcurrent\b/g, '').trim() : '';

      newLi.appendChild(newA);
      parentLi.parentNode.insertBefore(newLi, parentLi.nextSibling);
      return true;
    } catch (e) {
      console.error('Error inserting Virtual Contests nav item:', e);
      return false;
    }
  }

  function sendAuthToBackground(handle, userClass) {
    try {
      if (chrome && chrome.runtime && chrome.runtime.sendMessage) {
        const result = chrome.runtime.sendMessage({
          type: 'HANDLE_DETECTED',
          handle: handle,
          userClass: userClass
        });
        if (result && typeof result.catch === 'function') {
          result.catch(() => {
            // Ignore connection errors if background is not listening
          });
        }
      }
    } catch (e) {
      // Extension context invalidated (e.g. extension reloaded); ignore.
    }
  }

  let lastSyncedHandle = undefined;
  function syncAuth() {
    const auth = detectHandle();
    if (auth !== null && auth.handle !== lastSyncedHandle) {
      lastSyncedHandle = auth.handle;
      sendAuthToBackground(auth.handle, auth.userClass);
    }
  }

  function init() {
    insertNavItem();
    syncAuth();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.addEventListener('pageshow', syncAuth);

  // Codeforces pages update the DOM constantly (timers, live standings,
  // comments). Coalesce mutations so we do a couple of cheap checks at most
  // a few times per second instead of on every single change.
  let scheduled = null;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      if (!document.getElementById(VIRTUAL_CONTESTS_ID)) {
        insertNavItem();
      }
      syncAuth();
    }, OBSERVER_DEBOUNCE_MS);
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
})();
