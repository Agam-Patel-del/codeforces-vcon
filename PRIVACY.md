# Privacy Policy — Codeforces Vcon

_Last updated: 2026-12-13_

Codeforces Vcon ("the extension") shows your Codeforces virtual and unrated contest history with simulated ranks and rating estimates. This policy explains what data the extension handles.

## Summary
- **No accounts, no analytics, no tracking, no ads.**
- **All data stays on your device**, in the browser's extension storage.
- The extension **only talks to `codeforces.com`**. It sends nothing to the developer or to any third party.

## What data is used

| Data | Where it comes from | Why | Where it is kept |
|---|---|---|---|
| Codeforces handle you enter (and up to 25 recently viewed handles) | You | To load that handle's contest history | Local extension storage |
| Handle of the user logged in to Codeforces | Read from the Codeforces page header in your browser | To pre-fill your handle and show who is logged in | Local extension storage |
| Public contest data: submissions, rating history, contest lists, standings, rating changes | Public Codeforces API (`codeforces.com/api`) | To calculate ranks, performance and rating estimates | Local extension storage (cache) |

The extension does **not** read or store passwords, cookies, private messages, or any data from sites other than Codeforces.

## Network requests
- Requests go to the public Codeforces API (`https://codeforces.com/api/...`), limited to about one request every two seconds, as Codeforces requires.
- To show which user is logged in, the extension page occasionally loads the Codeforces home page (`https://codeforces.com/`) with your existing Codeforces session, at most once every few minutes. Only the logged-in handle is extracted. Nothing else from that page is stored.

## Permissions
- **`storage` / `unlimitedStorage`**: cache contest data locally so it doesn't have to be downloaded again (Codeforces limits how fast data can be requested).
- **Host access to `codeforces.com` and its subdomains**: add the "Virtuals" menu item on Codeforces pages, detect the logged-in handle, and call the Codeforces API. Subdomains cover the official mirrors (e.g. `m1.codeforces.com`).

## Deleting your data
Use **Clear Data** at the bottom of the extension page, or remove the extension. Both delete everything the extension stored.

## Changes
Changes to this policy are published in this file in the project's repository.

## Contact
Open an issue on the project's GitHub repository.

_Codeforces Vcon is an independent project and is not affiliated with or endorsed by Codeforces._
