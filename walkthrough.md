# Security Summary

**Reviewed Files**: 24
**Issues Resolved**: 9

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Production Source Maps | `vite.config.ts`, `package.json` | 15, 7 | Client and server build emitted readable `.map` source maps or could expose source structure in production artifacts. | Medium | Fixed | Set `build.sourcemap: false` in `vite.config.ts` and removed `--sourcemap` from `npm run build` in `package.json`. |
| Guest & Anonymous Access Bypass | `src/components/AuthScreen.tsx`, `src/App.tsx`, `server.ts`, `firestore.rules` | Auth Flow | Guest login button, anonymous sessions, and unauthenticated bypass paths remained on several endpoints and UI states. | High | Fixed | Removed guest login button and `signInAnonymously`; `onAuthStateChanged` signs out anonymous sessions; `requireVerifiedAccount` enforced across protected APIs and Live Voice WS; Firestore and Storage rules reject `sign_in_provider == 'anonymous'`. |
| Unverified Email/Password Bypass | `firestore.rules`, `storage.rules`, `server.ts`, `src/App.tsx` | 9, 5 | Newly registered email/password users could potentially invoke API routes or access Firestore/Storage documents before clicking their email verification link. | High | Fixed | Added `requireVerifiedAccount` across operational routes, enforced `email_verified == true` for `password` provider inside `firestore.rules` and `storage.rules`, and gated the React UI with `EmailVerificationScreen`. |
| OAuth Callback Wildcard Origin | `server.ts` | 2126 | `/auth/oauth/callback` used `window.opener.postMessage(..., '*')`, permitting cross-origin opener windows to receive callback payloads or Trello hash tokens. | High | Fixed | Restricted `postMessage` target origin to `ALLOWED_ORIGIN` (when configured) or `window.location.origin`, and verified `isTrustedOAuthOrigin` on the client listener. |
| Camera Hardware Permission Header | `server/httpSecurity.ts` | 48 | `Permissions-Policy` header set `camera=()`, blocking real browser `getUserMedia` camera capture. | Medium | Fixed | Updated `Permissions-Policy` to `camera=(self), microphone=(self), geolocation=(), interest-cohort=()` and `X-Frame-Options` to `SAMEORIGIN`. |
| Hardcoded Console URL & Auth Mixing | `src/components/AuthScreen.tsx` | Auth Form | Auth screen exposed an external Firebase console link and mixed sign-in/signup behaviors. | Medium | Fixed | Separated explicit Sign In, Create Account, and Forgot Password tabs; removed all external console links; added mapped Firebase Auth error handling and email verification enforcement. |
| Model Runtime Config & Thinking Clamp | `server/infraConfig.ts`, `server/aiProviders.ts` | Gemini Turn | Missing `GEMINI_MODEL` env crashed requests and `ThinkingLevel.MINIMAL` caused 400 errors on non-flash-lite models. | High | Fixed | Added `getDefaultUpstreamModel` safe defaults while preserving env overrides, clamped unsupported thinking levels per model family, and prioritized native `{ googleSearch: {} }` grounding when Research mode is active. |
| Internal Provider & Dev Surface Exposure | `src/components/InputBar.tsx`, `src/components/chat/ChatMessageItem.tsx`, `src/components/settings/SettingsView.tsx` | UI Layer | Raw upstream provider/model strings and internal developer tabs were displayed in regular user chat and settings UI. | Medium | Fixed | Replaced composer bar and message footers with the 6 branded INFRA models (`ATOM`, `VOLT`, `CORE`, `CODE`, `VISION`, `RESEARCH`) and removed developer/internal tabs from regular user Settings. |
| Dependency Audit Findings | `package.json` | Dev & Transitive Deps | Transitive `undici` / `ws` / `websocket-driver` / `qs` advisories flagged by `npm audit --omit=dev`. | Low-Medium | Needs Follow-Up | Core packages (`vite` v7.3.8, `ws` v8.23.0, `firebase` v13.4.0) are already on modern branches; transitive fixes requiring breaking Firebase major downgrades are tracked for future upstream SDK bumps. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server/infraConfig.ts`, `server/aiProviders.ts` | All LLM provider keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) and admin secrets (`OWNER_EMAILS`, `ADMIN_TOKEN`) remain server-side in `process.env`; zero keys exist in `src/` or `dist/`. |
| Third-Party Integration Tokens | `server/integrationsHub.ts` | User OAuth access/refresh tokens for all 13 integrations are encrypted per-user with AES-256-GCM at rest (`data/user_integrations/<uid>.json`) and never serialized to API responses. |
| Owner Access Control | `server.ts`, `server/firebaseAdmin.ts` | Owner privileges require a verified Firebase ID token, `emailVerified === true`, membership in `OWNER_EMAILS`, and server `ADMIN_TOKEN` validation; client-supplied role/tier/email headers are ignored. |
| Firestore & Storage Isolation | `firestore.rules`, `storage.rules` | Strict tenant UID isolation, anonymous sign-in rejection, email verification enforcement for password sign-ins, and immutable server-managed billing/quota fields. |
| Storage & DB Path Confinement | `server/storageAdapter.ts`, `server/databaseAdapter.ts` | Object keys and document IDs are sanitized and checked with `path.resolve` prefix assertions, using atomic temp-file renames (`writeFileSync` + `renameSync`) to prevent partial writes or directory traversal. |
| SSRF Protection | `server.ts`, `tests/verification.test.ts` | `/api/fetch-url` rejects loopback, link-local metadata IPs (`169.254.169.254`), RFC1918 private ranges, non-HTTP(S) schemes, and restricted ports. |

## PoC Verification

### 1. Unauthenticated, Anonymous & Unverified Password Rejection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Non-Anonymous & Email Verification Enforcement |
| Impact | High |
| Affected File | `server.ts` (`/api/chat`, `/api/integrations`), `firestore.rules:9`, `storage.rules:4` |
| Test Scenario | `POST /api/chat` or `GET /api/integrations` without a Bearer token, with an anonymous session, or with an unverified `password` account token |

#### How It Was Fixed
Protected endpoints call `requireAuth` followed by `requireVerifiedAccount` (which enforces `!isAnonymous` and requires `emailVerified === true` whenever `signInProvider === 'password'`). `firestore.rules` and `storage.rules` enforce the same check natively on `request.auth.token`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller sends `GET /api/integrations` with an unverified `password` token | Request enters handler at `server.ts:2017` |
| 2 | `requireVerifiedAccount` inspects `authUser.signInProvider === 'password' && authUser.emailVerified !== true` | Returns HTTP `403` (`EMAIL_VERIFICATION_REQUIRED`) |
| 3 | Same token queries Firestore directly | `isAuthenticated()` at `firestore.rules:9` evaluates to `false` and denies access |

#### Conclusion
**Fix Verified** - Neither unauthenticated callers, anonymous tokens, nor unverified email/password signups can bypass API routes, Firestore, or Cloud Storage.

### 2. OAuth Callback Cross-Origin `postMessage` & CSRF State Guard
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Origin `postMessage` Target Origin & OAuth CSRF |
| Impact | High |
| Affected File | `server.ts:2126`, `server/integrationsHub.ts:523`, `src/services/integrationsService.ts:215` |
| Test Scenario | Attacker crafts `/auth/oauth/callback?code=fake&state=tampered` or attempts to receive `INFRA_TRELLO_TOKEN_FRAGMENT` from an untrusted opener origin |

#### How It Was Fixed
Callback handlers resolve `targetOrigin` strictly from `ALLOWED_ORIGIN` or `window.location.origin` (never wildcard `'*'`), and `completeThirdPartyOAuthCallback` / `completeTrelloFragmentAuth` reject any state missing from the single-use `pendingStates` map.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Tampered request arrives at `GET /auth/oauth/callback?code=fake&state=tampered` | Handler calls `completeThirdPartyOAuthCallback` (`server.ts:2155`) |
| 2 | `pendingStates.get('tampered')` returns `undefined` (`integrationsHub.ts:647`) | Throws invalid/expired state error (`400`) |
| 3 | On valid callback, response posts strictly to `ALLOWED_ORIGIN` or `window.location.origin` (`server.ts:2137`) | Untrusted cross-origin windows cannot read callback payloads |

#### Conclusion
**Fix Verified** - OAuth callbacks validate single-use cryptographic `state` and post messages only to trusted origins.

### 3. Zero Production Source Maps & No Client Secret Leakage
#### Summary
| Field | Value |
|---|---|
| Issue Type | Production Bundle Exposure |
| Impact | Medium |
| Affected File | `vite.config.ts:15`, `package.json:7` |
| Test Scenario | Run `npm run build` and inspect `dist/` for `.map` files or private environment keys |

#### How It Was Fixed
Configured `build: { sourcemap: false }` in `vite.config.ts` and removed `--sourcemap` from `esbuild` in `package.json`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `npm run build` invokes `vite build` then `esbuild server.ts` | Production assets emitted to `dist/` |
| 2 | Vite applies `build.sourcemap: false`; esbuild omits `--sourcemap` | Zero `.map` files generated |
| 3 | Bundle scan checks `dist/` for `AIza`, `sk-ant-`, `ADMIN_TOKEN`, `OWNER_EMAILS` | Zero secret matches found |

#### Conclusion
**Fix Verified** - Production bundles ship cleanly with zero source maps and zero exposed secrets.
