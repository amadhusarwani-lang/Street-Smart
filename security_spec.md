# Security Specification — LuminaRoute Public Reports (Firestore)

## Phase 0: Data Invariants

1. **Identity Integrity**: A `PublicReport` can only be created by an authenticated, email-verified user (`request.auth.token.email_verified == true`), and `authorUid` must strictly equal `request.auth.uid`.
2. **Privacy Isolation (Zero PII)**: No personal contact fields (`email`, `phone`, `contact`, `address`) are permitted in `PublicReport` or `ReportConfirmation` documents; `keys().hasOnly(...)` rejects shadow PII fields.
3. **One Confirmation Per User**: A user can create at most one `confirmations/{userId}` document (`userId == request.auth.uid`) per report, and confirming a `PublicReport` must increment `confirmations` by exactly `+1` atomically with `existsAfter(...)` on the user's confirmation document.
4. **Temporal & Lifecycle Integrity**: `createdAt` and `updatedAt` must equal `request.time`. Reports start with `confirmations == 1`, `verificationStatus == 'unverified'`, and `resolved == false`.
5. **Terminal State Locking**: Once `resolved == true`, unprivileged contributors cannot confirm or modify the report; only the report author or a verified admin may reopen or delete it. Expired reports (`expiresAt <= request.time`) cannot receive new confirmations.
6. **Valid Geographic & Category Bounds**: Coordinates must satisfy `-90 <= lat <= 90` and `-180 <= lng <= 180`; category must be one of the 7 allowed hazard categories.

## Phase 0: The "Dirty Dozen" Adversarial Payloads

1. **Unauthenticated Create**: Anonymous `create` on `/publicReports/rep-1` → `PERMISSION_DENIED`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` creating `/publicReports/rep-2` → `PERMISSION_DENIED`.
3. **Identity Spoofing**: User `uid-A` creating `/publicReports/rep-3` with `authorUid: "uid-B"` → `PERMISSION_DENIED`.
4. **Shadow PII Field Injection**: Creating `/publicReports/rep-4` with extra field `email: "victim@example.com"` or `phone: "555-1234"` → `PERMISSION_DENIED`.
5. **Pre-Verified Status Shortcutting**: Creating `/publicReports/rep-5` with `confirmations: 50` and `verificationStatus: "verified"` → `PERMISSION_DENIED`.
6. **Client-Forged Timestamp**: Creating `/publicReports/rep-6` with `createdAt` backdated instead of `request.time` → `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating `/publicReports/` with 1.5KB invalid ID characters (`rep$bad...`) → `PERMISSION_DENIED`.
8. **Double-Confirmation / Vote Inflation**: User `uid-A` updating `confirmations` from `1` to `10` without creating `/confirmations/uid-A` atomically → `PERMISSION_DENIED`.
9. **Confirming Already-Resolved Report**: User attempting to increment `confirmations` on a report where `existing().resolved == true` → `PERMISSION_DENIED`.
10. **Unauthorized Reopen**: Non-author, non-admin user trying to set `resolved: false` on a resolved report → `PERMISSION_DENIED`.
11. **Value Poisoning on Update**: Updating `confirmations` with a string `"99"` or modifying immutable `authorUid` → `PERMISSION_DENIED`.
12. **Blanket Unscoped List Scraping / Cross-User Confirmation Spoof**: User `uid-A` attempting to create `/publicReports/rep-1/confirmations/uid-B` → `PERMISSION_DENIED`.
