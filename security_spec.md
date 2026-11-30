# Security & Access Control Specification — INFRA / MALIK AI & INFCLOUD

## 1. Authentication & Trust Boundary Model
- **Authentication**: Firebase Authentication (`request.auth != null && request.auth.uid != null`). Registered accounts use Email/Password or Google OAuth, and Guest sessions authenticate via Firebase Anonymous Authentication (`signInAnonymously`), eliminating forgeable `localStorage` guest objects and `X-Guest-Id` headers.
- **Server Bearer Verification**: All protected Express routes, Netlify Functions, and the `/api/live-voice` WebSocket verify Firebase ID tokens server-side via Firebase Admin SDK (`verifyIdToken`) and never trust client-supplied UIDs, emails, roles, plans, or credit counts.
- **Default Deny**: `match /{document=**} { allow read, write: if false; }` sits at the top of `firestore.rules`, and `match /{allPaths=**} { allow read, write: if false; }` closes `storage.rules`.

## 2. Collection & Role Access Matrix
| Collection / Path | Read (`get` / `list`) | Create | Update | Delete | Protected / Immutable Fields |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `users/{userId}` | Owner (`uid == userId`) | Owner (`uid == request.auth.uid`, valid email `<= 320`, allowlisted profile/settings keys) | Owner + `affectedKeys().hasOnly(['uid','email','displayName','photoURL','settings'])` | Owner (`uid == userId`) | `credits`, `ageTier`, `teenSafetyLocked`, `accountStatus`, `dob`, `birthDate`, `storageQuotaBytes`, `storageUsedBytes`, `storageReservedBytes` |
| `users/{userId}/assistant/{configDoc}` | Owner (`uid == userId`) + valid ID | Owner + `isValidAssistantDoc` + allowlisted keys | Owner + immutable `userId`/`assistantId` + allowlisted keys | Owner + valid ID | `userId`, `assistantId` |
| `users/{userId}/knowledgeGraph/{nodeId}` | Owner (`uid == userId`) + valid ID | Owner + `isValidKnowledgeNode` | Owner + immutable `nodeId`/`userId` + allowlisted keys | Owner + valid ID | `nodeId`, `userId` |
| `users/{userId}/tasks/{taskId}` | Owner (`uid == userId`) + valid ID | Owner + `isValidTask` + `request.time` | Owner + immutable `id`/`userId` + `request.time` | Owner + valid ID | `id`, `userId` |
| `users/{userId}/plugins/{pluginId}` | Owner (`uid == userId`) + valid ID | Owner + `isValidPlugin` | Owner + immutable `id`/`userId` + allowlisted keys | Owner + valid ID | `id`, `userId` |
| `users/{userId}/privateVault/{itemId}` | Owner + valid ID | Owner + valid ID + `isValidVaultItem` + `request.time` | Owner + immutable `uid`/`createdAt` + allowlisted keys | Owner + valid ID | `uid`, `createdAt` |
| `users/{userId}/billing/{walletId}` | Owner (`walletId == 'wallet'`) | Owner + `credits <= 70`, `totalCreditsSpent == 0`, `request.time` | Monotonic deduction / cooldown-verified refill / verified system owner | Denied (`false`) | `uid`, `refillCooldownMs`, `refillAmount` |
| `sessions/{sessionId}` | Owner (`existing().userId == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidSessionCreate` (`request.time`) | Owner + valid ID + `isValidSessionUpdate` (`request.time`, allowlisted keys) | Owner + valid ID | `id`, `userId`, `createdAt` |
| `sessions/{sessionId}/messages/{messageId}` | Valid ID on `get` + Parent `get()` Master Gate (`sessions/{sessionId}` owner == `request.auth.uid`) | Valid ID + Parent Master Gate + `isValidMessageCreate` (`content <= 100KB`, `role in ['user','assistant']`) | Valid ID + Parent Master Gate + `isValidMessageUpdate` (immutable `id`/`sessionId`/`userId`/`role`) | Valid ID + Parent Master Gate | `id`, `sessionId`, `userId`, `role` |
| `notebook/{snippetId}` | Owner (`userId == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidNotebookCreate` | Owner + valid ID + `isValidNotebookUpdate` | Owner + valid ID | `userId`, `createdAt` |
| `memories/{memoryId}` | Owner (`user_id == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidMemoryCreate` (`<= 1000` chars) | Owner + valid ID + `isValidMemoryUpdate` | Owner + valid ID | `user_id`, `created_at` |
| `feedback/{feedbackId}` | Owner (`userId == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidFeedback` (`request.time`) | Denied (`false`) | Denied (`false`) | `userId`, `createdAt` |
| `accountPolicies/{policyId}` | Denied (`false`) | Denied (`false`) | Denied (`false`) | Denied (`false`) | All (Server-only) |
| `cloudFiles/{fileId}` | Owner (`uid == request.auth.uid`) + valid ID on `get` | Owner + `isValidCloudFile` + `request.time` | Owner + `isValidCloudFile` + immutable `uid`/`createdAt` | Owner + valid ID | `uid`, `createdAt` |
| `cloudVersions/{versionId}` | Owner (`uid == request.auth.uid`) + valid ID on `get` | Owner + `isValidFileVersion` + parent `cloudFiles/{fileId}` ownership | Denied (`false`) | Owner + valid ID | Immutable snapshots |
| `cloudBackups/{backupId}` | Owner + valid ID on `get` | Owner + `isValidBackupManifest` | Denied (`false`) | Owner + valid ID | Immutable manifests |
| `cloudTrash/{trashId}` | Owner + valid ID on `get` | Owner + `isValidTrashItem` | Denied (`false`) | Owner + valid ID | Immutable trash snapshots |
| `sharedFolders/{folderId}` | Owner or member subdoc exists + valid ID | Owner + `isValidSharedFolder` + `request.time` | Owner + immutable `ownerUid`/`createdAt` | Owner + valid ID | `ownerUid`, `createdAt` |
| `sharedFolders/{folderId}/members/{memberId}` | Folder owner or member UID == `memberId` | Folder owner + `isValidSharedMember` | Folder owner + allowlisted keys | Folder owner or self (`uid == memberId`) | `uid`, `createdAt` |
| Storage `/infcloud/{uid}/{fileId}/{fileName}` | `request.auth.uid == uid` + validated `fileId`/`fileName` | Same + `request.resource.size <= 350MB` + `metadata.uid == uid` | Owner + `<= 350MB` + `metadata.uid == uid` | Owner (`request.auth.uid == uid`) | 350 MB ceiling |
