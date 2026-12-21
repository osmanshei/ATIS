# ATIS offline rollout

## Stage 1: PWA and local-storage foundation

ATIS is installable as a Progressive Web App, displays connection status, provides an offline fallback page, and prepares encrypted browser-local storage.

The service worker caches only public shell assets and immutable Next.js build assets. It never caches protected HTML pages, Supabase API responses, student records, payment data, or uploaded files. The dedicated offline attendance page is a data-free app shell; its student register is loaded from encrypted IndexedDB after the page opens.

## Stage 2: Student attendance

- A teacher must sign in while online and open the normal class register to download the authorised roster and last saved register.
- The register is cached in IndexedDB under a school-and-user scope and encrypted with a non-extractable AES-GCM key.
- The teacher should open the Offline attendance workspace once while online. This caches its page and application files for later offline use.
- The offline access lease lasts eight hours from the last authenticated ATIS workspace load. No password or Supabase access token is stored for offline sign-in.
- Signing out clears the active offline access lease but does not delete unsynchronised queue entries. Those entries remain encrypted and can be synchronised after the same user signs in again.
- Offline attendance is queued with a stable operation UUID. When the connection returns, ATIS synchronises automatically and also provides a manual Sync now action.
- Synchronisation uses the existing save_daily_attendance database function. Its class assignment, active roster, complete-register, date, and lock checks remain authoritative. Attendance records are upserted against the existing class/date session, so a retry does not create duplicate student rows.
- If the roster, teacher assignment, date, or register lock has changed while the device was offline, the server rejects the stale register and the queue marks it for review. It is not silently discarded.

## Cache and data-safety rules

- Offline records and cached register data must be stored in IndexedDB, scoped to both school and user, and encrypted with a non-extractable AES-GCM key.
- Unsynchronised entries must never be silently discarded. They remain visible until the server confirms a successful sync or an authorised user resolves a conflict.
- Browser storage persistence is requested where supported, but it is not guaranteed by every browser.
- Browser-local encryption protects stored records against casual inspection of IndexedDB. It is not a substitute for device security against malware, a local administrator, or same-origin script compromise.

## Shared school computers

- Create a separate Chrome profile for each teacher and a separate profile for the feeding clerk.
- Each person must sign in to ATIS and preload their assigned data while online before using an offline register.
- Do not use one shared Chrome profile for multiple staff members. Local unsynchronised data belongs to the browser profile and the signed-in ATIS user.
- Sign out when finished and lock the computer when unattended. Separate operating-system accounts provide stronger isolation than Chrome profiles alone.
- Do not clear browser data or uninstall the profile while unsynchronised entries exist.

## Next stages

1. Feeding: apply daily charges to students marked present, record payments, calculate arrears, and allocate payments to the oldest outstanding daily charges first.
2. CA entry: cache assigned assessment and roster data; save marks locally; validate teacher scope, assessment status, score limits, and record versions during synchronisation.
