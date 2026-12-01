# Security Specification — BedrockForge Firestore Rules

## 1. Data Invariants
1. Every document in `serverConfigs`, `commandMacros`, and `activityLogs` MUST belong to a verified authenticated user (`ownerId == request.auth.uid` and `request.auth.token.email_verified == true`).
2. `ownerId` and `createdAt` are immutable after document creation; `createdAt` and `updatedAt` MUST match `request.time`.
3. `serverConfigs/{configId}` and `commandMacros/{macroId}` validate all fields strictly by type, enum allowlist, string `.size()`, numeric bounds, and `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`.
4. `commandMacros.commands` MUST be a bounded non-empty list (`1 <= size <= 20`) whose first item is a bounded string.
5. `activityLogs` are append-only (`allow update: if false;`), readable/deletable only by their owner.
6. No unauthenticated access or cross-user reads/queries are permitted anywhere; a default-deny catch-all guards all other paths.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Create** on `/serverConfigs/s1` with valid schema -> DENIED (no auth).
2. **Unverified Email Write** on `/serverConfigs/s1` with `email_verified: false` -> DENIED.
3. **Identity Spoofing** on `/serverConfigs/s1` with `ownerId: "victim-uid"` -> DENIED.
4. **Shadow Field Injection** on `/serverConfigs/s1` adding `"isAdmin": true` -> DENIED (`hasOnly`).
5. **Cross-User Read (`get`)** on `/serverConfigs/victim-doc` by another signed-in user -> DENIED.
6. **Unscoped List Query** on `/serverConfigs` without matching `ownerId == request.auth.uid` -> DENIED.
7. **ID Poisoning** on `/serverConfigs/<200-char-invalid-id>` -> DENIED (`isValidId`).
8. **Immutable Field Tampering** updating `ownerId` or `createdAt` on `/serverConfigs/s1` -> DENIED.
9. **Client Timestamp Forgery** creating `/commandMacros/m1` with client-supplied `createdAt` != `request.time` -> DENIED.
10. **Oversized Array / Value Poisoning** creating `/commandMacros/m1` with 25 commands or non-string command -> DENIED.
11. **Invalid Enum / Port Out of Bounds** creating `/serverConfigs/s1` with `gamemode: "godmode"` or `port: 80` -> DENIED.
12. **Immutable Log Tampering** sending `update` on `/activityLogs/log1` -> DENIED (`allow update: if false`).
