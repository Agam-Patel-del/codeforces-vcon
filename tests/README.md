# Tests

This folder contains automated tests for the extension's core logic.

## Layout

- `tests/unit/` — fast deterministic tests (no network). These cover:
  - rating math (`src/utils/ratingCalculator.js`)
  - contest/date/rating helpers (`src/utils/contest.js`, `src/utils/dates.js`, `src/utils/rating.js`)
  - Codeforces API client behavior (`src/api/codeforcesApi.js`) with mocked `fetch`
  - storage/LRU/auth/cache behavior (`src/services/storageService.js`) with mocked `localStorage`/`chrome.storage`
  - rating service behavior and display/internal conversion (`src/services/ratingService.js`)
  - virtual contest discovery/enrichment and calculation logic (`src/services/virtualContestService.js`) with mocked API/storage
- `tests/integration/` — optional live Codeforces API tests (network). These are skipped by default.
- `tests/helpers/env.js` — small test helpers (mock storage, mock fetch routes, fresh module imports).

## Commands

```bash
npm test            # unit tests only (fast, no network)
npm run test:live   # live Codeforces integration tests
npm run test:all    # all tests (includes live tests only if VCON_LIVE_TESTS=1 is set)
```

To run live tests manually:

```bash
VCON_LIVE_TESTS=1 node --test tests/integration/codeforcesLive.test.js
```

Optional env vars for live tests:

- `VCON_LIVE_TESTS=1` — enable live network tests
- `VCON_TEST_HANDLE=ap2822334` — handle to use (default: `ap2822334`)

## Notes

- The live test uses real Codeforces API data for `ap2822334` and checks that discovery/enrichment produces a complete contest row and that rating predictions are in the expected ballpark.
- The rating engine is a local approximation of Codeforces' rating system; live assertions use tolerances rather than exact equality.
- The repo's `node_modules` in this workspace is a Windows-installed copy; `vite`/`esbuild` commands may fail on Linux unless dependencies are reinstalled for this platform. `node --test` works.
