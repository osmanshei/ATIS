# ATIS offline rollout

## Stage 1: PWA and local-storage foundation

This stage makes ATIS installable, provides an online/offline indicator, prepares encrypted browser-local storage, and adds a safe offline fallback page.

It does not yet enable attendance, feeding, or CA entry while disconnected. Those workflows will be enabled separately after their server-side validation and synchronisation paths are ready.

## Cache and data-safety rules

- The service worker caches only the offline fallback page, the web manifest, public school branding, and immutable Next.js build assets.
- It never caches protected HTML pages, Supabase API responses, student records, payment data, or uploaded files.
- Offline records and cached register data must be stored in IndexedDB, scoped to both school and user, and encrypted with a non-extractable AES-GCM key.
- Queue entries must receive a stable operation UUID before they are stored. The server-side sync handlers will use that UUID for idempotency.
- Unsynchronised entries must never be silently discarded. They remain visible until the server confirms a successful sync or an authorised user resolves a conflict.
- Browser storage persistence is requested where supported, but it is not guaranteed by every browser.

The browser-local encryption protects stored records against casual inspection of the IndexedDB contents. It is not a substitute for device security against malware, a local administrator, or same-origin script compromise.

## Shared school computers

- Create a separate Chrome profile for each teacher and a separate profile for the feeding clerk.
- Each person must sign in to ATIS and preload their assigned data while online before using an offline register.
- Do not use one shared Chrome profile for multiple staff members. Local unsynchronised data belongs to the browser profile and the signed-in ATIS user.
- Sign out when finished and lock the computer when unattended. Separate operating-system accounts provide stronger isolation than Chrome profiles alone.
- Do not clear browser data or uninstall the profile while unsynchronised entries exist.

## Next stages

1. Student attendance: preload the assigned class roster and current register; save attendance locally; synchronise with the existing save_daily_attendance validation and duplicate protection.
2. Feeding: apply daily charges to students marked present, record payments, calculate arrears, and allocate payments to the oldest outstanding daily charges first.
3. CA entry: cache assigned assessment and roster data; save marks locally; validate teacher scope, assessment status, score limits, and record versions during synchronisation.
