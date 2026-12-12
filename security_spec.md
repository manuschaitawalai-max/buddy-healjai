# Security Specification — Buddy Heal Jai Firestore Rules

## 1. Data Invariants
1. Every document in `/users/{userId}` and its subcollections (`moods`, `challengeDays`, `journals`, `affirmations`, `referrals`, `assessments`, `stressLogs`, `testFeedbacks`) belongs strictly to the authenticated user (`request.auth.uid == userId && (request.auth.token.email_verified == true || request.auth.token.firebase.sign_in_provider == 'password')`), blocking anonymous or unauthenticated access. Read-only cross-user aggregation is permitted exclusively to the verified project admin (`request.auth.token.email_verified == true && request.auth.token.email == 'manuschaitawalai@gmail.com'`) for Google Sheets research export; writes remain strictly owner-only.
2. Every subcollection write requires the parent `/users/{userId}` document to exist (Master Gate).
3. All `ownerId` fields are immutable on update and must equal `request.auth.uid`.
4. All `createdAt` / `updatedAt` timestamps must match `request.time`.
5. All string lengths, array sizes, and numeric ranges are bounded to prevent resource exhaustion and schema poisoning, aligning with PDPA data minimization and user deletion rights.
6. `/adminSettings/{userId}` is accessible strictly to the verified project admin (`isAdmin() && isOwner(userId)`) to persist their linked Google Sheets URL and optional real-time Apps Script configuration.

## 2. Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read or write on `/users/{uid}` or `/adminSettings/{uid}`.
2. Cross-user read on `/users/{otherUid}/journals/{jid}` or `/users/{otherUid}/stressLogs/{lid}` by any non-admin user.
3. Anonymous auth or unverified non-password provider write (`email_verified: false` and `sign_in_provider != 'password'`).
4. Shadow field injection (`isAdmin: true`) on `/users/{uid}` create/update.
5. Identity spoofing (`ownerId: "victim_uid"`) inside `/users/{attackerUid}/moods/{mid}`.
6. Oversized document ID (`1500` chars) on `/users/{uid}/moods/{longId}`.
7. Oversized journal `text` (> 3000 chars), mood `note` (> 1000 chars), or feedback `comment` (> 1500 chars).
8. Unbounded array (`tags` with 50 items or `userNeeds` with 20 items) on `MoodEntry` / `UserProfile`.
9. Client-forged `createdAt` timestamp not equal to `request.time`.
10. Immutable `createdAt` or `ownerId` modification on `/users/{uid}` update.
11. Negative or absurd `points` (`-50` or `99999999`) or `usabilityScore` (`10`) on `UserProfile` / `TestFeedbackEntry`.
12. Querying `/users/{otherUid}/stressLogs` or `/adminSettings/{uid}` without verified admin or owner credentials.

