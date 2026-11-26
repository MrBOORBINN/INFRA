# Security & Access Control Specification — INFRA / MALIK AI & INFCLOUD

## 1. Authentication & Trust Boundary Model
- **Authentication**: Firebase Authentication (`request.auth != null && request.auth.uid != null`). Registered accounts use Email/Password or Google OAuth without an email-verification hard-block in UI, so `isAuthenticated()` verifies valid Firebase Auth UID (`request.auth != null && request.auth.uid != null`).
- **Guest Isolation**: Guest mode uses a browser-local guest object (`isGuest: true`) persisted exclusively in browser `localStorage` and IndexedDB. Guests NEVER read or write Firestore or Firebase Storage; `'guest'` ownership bypasses in Firestore rules are strictly prohibited.
- **Default Deny**: `match /{document=**} { allow read, write: if false; }` sits at the top of `firestore.rules`, and `match /{allPaths=**} { allow read, write: if false; }` closes `storage.rules`.

## 2. Collection & Role Access Matrix
| Collection / Path | Read (`get` / `list`) | Create | Update | Delete | Protected Fields |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `users/{userId}` | Owner (`uid == userId`) | Owner (`uid == request.auth.uid`, valid email `<= 320`) | Owner (`uid` immutable) | Owner (`uid == userId`) | `credits`, `ageTier`, `teenSafetyLocked`, `accountStatus`, `dob`, `birthDate`, `storageQuotaBytes`, `storageUsedBytes`, `storageReservedBytes` |
| `users/{userId}/assistant/{configDoc}` | Owner (`uid == userId`) + valid ID | Owner + valid ID | Owner + valid ID | Owner + valid ID | — |
| `users/{userId}/knowledgeGraph/{nodeId}` | Owner (`uid == userId`) + valid ID | Owner + valid ID | Owner + valid ID | Owner + valid ID | — |
| `users/{userId}/tasks/{taskId}` | Owner (`uid == userId`) + valid ID | Owner + valid ID | Owner + valid ID | Owner + valid ID | — |
| `users/{userId}/plugins/{pluginId}` | Owner (`uid == userId`) + valid ID | Owner + valid ID | Owner + valid ID | Owner + valid ID | — |
| `users/{userId}/privateVault/{itemId}` | Owner + valid ID | Owner + valid ID + `isValidVaultItem` + `request.time` | Owner + immutable `uid`/`createdAt` + allowlisted keys | Owner + valid ID | `uid`, `createdAt` |
| `sessions/{sessionId}` | Owner (`existing().userId == request.auth.uid` or `existing().user_id == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidSession()` (`userId == request.auth.uid`) | Owner + valid ID + immutable owner UID | Owner + valid ID | `userId`, `user_id` |
| `sessions/{sessionId}/messages/{messageId}` | Valid ID on `get` + Parent `get()` Master Gate (`sessions/{sessionId}` owner == `request.auth.uid`) | Valid ID + Parent Master Gate + `isValidMessage()` (`userId == request.auth.uid`, `content <= 100KB`, `role in ['user','assistant']`) | Valid ID + Parent Master Gate + `isValidMessage()` + immutable `userId`/`sessionId` | Valid ID + Parent Master Gate | `sessionId`, `userId` |
| `notebook/{snippetId}` | Owner (`userId == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidNotebookSnippet()` | Owner + valid ID + immutable `userId` | Owner + valid ID | `userId` |
| `memories/{memoryId}` | Owner (`user_id == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidMemory()` | Owner + valid ID + immutable `user_id` + bounded size (`<= 1000`) | Owner + valid ID | `user_id` |
| `feedback/{feedbackId}` | Owner (`userId == request.auth.uid`) + valid ID on `get` | Valid ID + `isValidFeedback()` (`userId == request.auth.uid`) | Denied (`false`) | Denied (`false`) | `userId` |
| `accountPolicies/{policyId}` | Denied (`false`) | Denied (`false`) | Denied (`false`) | Denied (`false`) | All (Server-only) |
| `cloudFiles/{fileId}` | Owner (`uid == request.auth.uid`) + valid ID on `get` | Owner + `isValidCloudFile` + `request.time` | Owner + `isValidCloudFile` + immutable `uid`/`createdAt` | Owner + valid ID | `uid`, `createdAt` |
| `cloudVersions/{versionId}` | Owner (`uid == request.auth.uid`) + valid ID on `get` | Owner + `isValidFileVersion` + parent `cloudFiles/{fileId}` ownership | Denied (`false`) | Owner + valid ID | Immutable snapshots |
| `cloudBackups/{backupId}` | Owner + valid ID on `get` | Owner + `isValidBackupManifest` | Denied (`false`) | Owner + valid ID | Immutable manifests |
| `cloudTrash/{trashId}` | Owner + valid ID on `get` | Owner + `isValidTrashItem` | Denied (`false`) | Owner + valid ID | Immutable trash snapshots |
| `sharedFolders/{folderId}` | Owner or member subdoc exists + valid ID | Owner + `isValidSharedFolder` + `request.time` | Owner + immutable `ownerUid`/`createdAt` | Owner + valid ID | `ownerUid`, `createdAt` |
| `sharedFolders/{folderId}/members/{memberId}` | Folder owner or member UID == `memberId` | Folder owner + `isValidSharedMember` | Folder owner + allowlisted keys | Folder owner or self (`uid == memberId`) | `uid`, `createdAt` |
| Storage `/infcloud/{uid}/{fileId}/{fileName}` | `request.auth != null && request.auth.uid == uid` | Same + `request.resource.size <= 350 * 1024 * 1024` | Denied/Overwritten only by owner `<= 350MB` | Owner (`request.auth.uid == uid`) | 350 MB ceiling |

## 3. Dirty Dozen Exploit Mitigations
1. **Guest UID Bypass**: Removed `'guest'` fallback on `sessions` & `messages`.
2. **Ownerless Document Bypass**: Removed `!('userId' in existing())` / `!('user_id' in existing())` & `resource == null` bypasses on `sessions`, `notebook`, `memories`.
3. **Storage Quota Tampering**: Protected `storageQuotaBytes`, `storageUsedBytes`, `storageReservedBytes`, `credits`, `ageTier`, `teenSafetyLocked`, `accountStatus`, `dob`, `birthDate` in `users/{userId}` AND enforced `350 * 1024 * 1024` byte limit in `storage.rules` + server-authoritative atomic ledger (`server/cloudQuotaService.ts`).
4. **Cross-Tenant Message Injection**: Subcollection `sessions/{sessionId}/messages/{messageId}` enforces parent session ownership via `get()` Master Gate AND `incoming().userId == request.auth.uid`.
5. **1 MB Payload DoS / Oversized Doc**: Client strips binary/data-URL attachments (`sanitizeAttachmentsForFirestore`) and `firestore.rules` enforces `content.size() <= 100000`, `memory.size() <= 1000`, and `text.size() <= 50000`.
6. **Path Traversal IDs**: All single-doc rules validate `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, `<= 128`).
