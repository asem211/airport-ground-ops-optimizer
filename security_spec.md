# Security Specification — AeroTurn Ground Ops Optimizer

## 1. Data Invariants
1. **Default-Deny Catch-All**: Every path not explicitly matched is denied (`allow read, write: if false`).
2. **Email Verification**: Every authenticated write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation**: User profile documents containing email addresses live strictly under `/users/{userId}/private/profile`, readable and writable only by `request.auth.uid == userId` (or verified admin).
4. **No Self-Escalated Roles**: `UserProfile.role` is strictly constrained to `'operator'` on client writes; admin privilege is checked solely via `request.auth.token.email == 'Asem11082006@gmail.com' && request.auth.token.email_verified == true` or `/admins/{uid}` existence.
5. **Owner Binding & Immutability**: Every document in `/scenarios`, `/simulationRuns`, and `/benchmarkSuites` must match `ownerId == request.auth.uid` on create, forbid `ownerId` and `createdAt` mutation on update, and enforce `resource.data.ownerId == request.auth.uid` on `get`, `list`, `update`, and `delete`.
6. **Terminal State Locking**: `/simulationRuns` and `/benchmarkSuites` represent completed run records (`status == 'completed'`) and cannot be mutated once created (only read or deleted by owner/admin).
7. **Temporal Integrity**: `createdAt` on create must equal `request.time`; `updatedAt` on update must equal `request.time`.
8. **Size & Regex Hardening**: All IDs match `^[a-zA-Z0-9_\-]+$` with length `<= 128`, and all strings/numbers have strict upper and lower bounds matching `firebase-blueprint.json`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Create**: Create `/scenarios/scn_1` without `request.auth`. -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Create `/scenarios/scn_1` with `email_verified: false`. -> `PERMISSION_DENIED`.
3. **Identity Spoofing (`ownerId` mismatch)**: User A creates `/scenarios/scn_1` with `ownerId: "user_B"`. -> `PERMISSION_DENIED`.
4. **Shadow Field Injection**: Create `/scenarios/scn_1` with extra field `isApproved: true`. -> `PERMISSION_DENIED`.
5. **Role Self-Escalation**: Create `/users/userA/private/profile` with `role: "admin"`. -> `PERMISSION_DENIED`.
6. **ID Poisoning**: Create `/scenarios/bad$id..with..chars` or 1.5KB ID. -> `PERMISSION_DENIED`.
7. **Client Timestamp Forgery**: Create `/scenarios/scn_1` with backdated `createdAt`. -> `PERMISSION_DENIED`.
8. **Cross-Tenant Read (`get`)**: User B reads `/users/userA/private/profile` or `/scenarios/userA_scn`. -> `PERMISSION_DENIED`.
9. **Blanket List Query**: User B executes `list` on `/scenarios` without filtering `ownerId == userB`. -> `PERMISSION_DENIED`.
10. **Owner Reassignment Update**: User A updates `/scenarios/scn_1` trying to change `ownerId` or `createdAt`. -> `PERMISSION_DENIED`.
11. **Terminal Run Tampering**: User A tries to update `/simulationRuns/run_1` after `status == 'completed'`. -> `PERMISSION_DENIED`.
12. **Resource Exhaustion / Type Poisoning**: User A writes `name` with 500 characters or `seed: "not-an-int"`. -> `PERMISSION_DENIED`.
