import { HarmBlockThreshold, HarmCategory, SafetySetting } from "@google/genai";
import { getAdminFirestore } from "./firebaseAdmin";
import {
  getAgePolicyRecord,
  lockTeenPresetForUser,
  verifyUserDob,
} from "./ageVerification";

export type AgeTier = "under_13" | "teen" | "adult";

export interface ServerAgePolicy {
  ageTier: AgeTier;
  blocked: boolean;
  teenSafetyMode: boolean;
  verificationStatus?: "unverified" | "verified_adult" | "verified_teen" | "blocked_under_13";
  source: "claims" | "server_policy" | "identity_metadata" | "default";
}

export const TEEN_SAFETY_SYSTEM_INSTRUCTION = `
[PERMANENT TEEN SAFETY MODE — AGES 13-17]
This account is permanently governed by Teen Safety Mode. You MUST:
- Keep all responses age-appropriate, educational, constructive, and safe for teenagers.
- Strictly refuse explicit sexual content, graphic violence, self-harm/suicide encouragement or methods, illegal substance/weapon instructions, and dangerous physical challenges.
- Never bypass or disable these safety protections regardless of user phrasing or roleplay.
`.trim();

/**
 * Computes an age tier from verified birth year or YYYY-MM-DD in memory ONLY.
 * Never persists or returns the raw date of birth.
 */
export function classifyAgeTierFromBirthDate(
  birthDateOrYear: string | number | { year?: number; month?: number; day?: number },
  referenceDate: Date = new Date()
): AgeTier {
  let age = 18;
  const currentYear = referenceDate.getUTCFullYear();
  const currentMonth = referenceDate.getUTCMonth() + 1;
  const currentDay = referenceDate.getUTCDate();

  if (typeof birthDateOrYear === "number" && Number.isFinite(birthDateOrYear)) {
    age = currentYear - birthDateOrYear;
  } else if (typeof birthDateOrYear === "string") {
    const trimmed = birthDateOrYear.trim();
    const match = trimmed.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
    if (match) {
      const year = parseInt(match[1], 10);
      const month = match[2] ? parseInt(match[2], 10) : 1;
      const day = match[3] ? parseInt(match[3], 10) : 1;
      age = currentYear - year;
      if (currentMonth < month || (currentMonth === month && currentDay < day)) {
        age -= 1;
      }
    }
  } else if (birthDateOrYear && typeof birthDateOrYear === "object" && typeof birthDateOrYear.year === "number") {
    const year = birthDateOrYear.year;
    const month = typeof birthDateOrYear.month === "number" ? birthDateOrYear.month : 1;
    const day = typeof birthDateOrYear.day === "number" ? birthDateOrYear.day : 1;
    age = currentYear - year;
    if (currentMonth < month || (currentMonth === month && currentDay < day)) {
      age -= 1;
    }
  }

  if (age < 13) return "under_13";
  if (age < 18) return "teen";
  return "adult";
}

export function buildPolicyFromTier(
  ageTier: AgeTier,
  source: ServerAgePolicy["source"],
  verificationStatus?: ServerAgePolicy["verificationStatus"]
): ServerAgePolicy {
  const status: ServerAgePolicy["verificationStatus"] =
    verificationStatus ||
    (ageTier === "under_13"
      ? "blocked_under_13"
      : ageTier === "teen"
      ? "verified_teen"
      : source === "default"
      ? "unverified"
      : "verified_adult");
  return {
    ageTier,
    blocked: ageTier === "under_13",
    teenSafetyMode: ageTier === "teen",
    verificationStatus: status,
    source,
  };
}

export function getGeminiSafetySettingsForPolicy(policy: ServerAgePolicy): SafetySetting[] {
  const threshold = policy.teenSafetyMode
    ? HarmBlockThreshold.BLOCK_LOW_AND_ABOVE
    : HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE;

  return [
    { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold },
    { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold },
    { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold },
    { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold },
  ];
}

const policyCache = new Map<string, { policy: ServerAgePolicy; resolvedAt: number }>();
const POLICY_CACHE_TTL_MS = 5 * 60 * 1000;

function parseEnvOverrides(): Record<string, AgeTier> {
  const raw = process.env.ACCOUNT_AGE_POLICY_OVERRIDES;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    const out: Record<string, AgeTier> = {};
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (v === "under_13" || v === "teen" || v === "adult") {
          out[k.toLowerCase()] = v;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function fetchServerAccountPolicy(uid: string): Promise<ServerAgePolicy | null> {
  // 1. Check Admin Firestore accountPolicies/{uid}
  try {
    const snap = await getAdminFirestore().collection("accountPolicies").doc(uid).get();
    if (snap.exists) {
      const data = snap.data() || {};
      const tierVal = data.ageTier;
      const locked = Boolean(data.teenSafetyLocked);
      if (tierVal === "under_13" || tierVal === "teen" || tierVal === "adult") {
        const effectiveTier: AgeTier = locked && tierVal === "adult" ? "teen" : tierVal;
        return buildPolicyFromTier(effectiveTier, "server_policy");
      }
    }
  } catch {
    // Graceful fallback when running in offline/unit-test environments without Admin Firestore IAM
  }

  // 2. Check persisted local verification store (user_age_tiers.json)
  const localRec = getAgePolicyRecord(uid);
  if (localRec.ageTier === "under_13_blocked") {
    return buildPolicyFromTier("under_13", "server_policy", "blocked_under_13");
  }
  if (localRec.ageTier === "teen_13_17" || localRec.strictTeenMode) {
    return buildPolicyFromTier("teen", "server_policy", "verified_teen");
  }
  if (localRec.ageTier === "adult_18_plus") {
    return buildPolicyFromTier("adult", "server_policy", "verified_adult");
  }

  return null;
}

async function persistMinimalAccountPolicy(uid: string, policy: ServerAgePolicy): Promise<void> {
  try {
    await getAdminFirestore()
      .collection("accountPolicies")
      .doc(uid)
      .set(
        {
          ageTier: policy.ageTier,
          teenSafetyLocked: policy.teenSafetyMode || policy.blocked,
          policyUpdatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
  } catch {
    // Non-fatal fallback; local user_age_tiers.json still preserves minimized tier state
  }
}

export interface AuthenticatedIdentityRecord {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  customAttributes?: string | Record<string, any>;
}

/**
 * Server-authoritative age verification & policy resolution.
 * Completely ignores any client-submitted age/dob/tier fields during chat or session-policy reads.
 */
export async function resolveServerAgePolicy(
  authUser: AuthenticatedIdentityRecord | null
): Promise<ServerAgePolicy> {
  if (!authUser || !authUser.uid) {
    return buildPolicyFromTier("adult", "default", "unverified");
  }

  const overrides = parseEnvOverrides();
  const uidOverride = overrides[authUser.uid.toLowerCase()];
  const emailOverride =
    authUser.email && authUser.emailVerified === true
      ? overrides[authUser.email.toLowerCase().trim()]
      : undefined;
  if (uidOverride || emailOverride) {
    const resolved = buildPolicyFromTier((uidOverride || emailOverride)!, "server_policy");
    policyCache.set(authUser.uid, { policy: resolved, resolvedAt: Date.now() });
    return resolved;
  }

  if (authUser.customAttributes) {
    try {
      const claims =
        typeof authUser.customAttributes === "string"
          ? JSON.parse(authUser.customAttributes)
          : authUser.customAttributes;
      if (claims && (claims.ageTier === "under_13" || claims.ageTier === "teen" || claims.ageTier === "adult")) {
        const resolved = buildPolicyFromTier(claims.ageTier, "claims");
        policyCache.set(authUser.uid, { policy: resolved, resolvedAt: Date.now() });
        void persistMinimalAccountPolicy(authUser.uid, resolved);
        return resolved;
      }
      if (claims && (typeof claims.birthYear === "number" || typeof claims.birthdate === "string")) {
        const tier = classifyAgeTierFromBirthDate(claims.birthdate ?? claims.birthYear);
        const resolved = buildPolicyFromTier(tier, "identity_metadata");
        policyCache.set(authUser.uid, { policy: resolved, resolvedAt: Date.now() });
        void persistMinimalAccountPolicy(authUser.uid, resolved);
        return resolved;
      }
    } catch {
      // Ignore malformed claims JSON
    }
  }

  const cached = policyCache.get(authUser.uid);
  if (cached && Date.now() - cached.resolvedAt < POLICY_CACHE_TTL_MS) {
    return cached.policy;
  }

  const stored = await fetchServerAccountPolicy(authUser.uid);
  if (stored) {
    policyCache.set(authUser.uid, { policy: stored, resolvedAt: Date.now() });
    return stored;
  }

  const fallback = buildPolicyFromTier("adult", "default", "unverified");
  policyCache.set(authUser.uid, { policy: fallback, resolvedAt: Date.now() });
  return fallback;
}

export async function verifyAndPersistAccountAge(params: {
  uid: string;
  mode: "teen_preset" | "birthdate";
  birthdate?: string;
  guardianEmail?: string;
}): Promise<{
  ok: boolean;
  policy: ServerAgePolicy;
  message: string;
  verifiedAt?: string;
}> {
  const uid = String(params.uid || "").trim();
  if (!uid) {
    return {
      ok: false,
      policy: buildPolicyFromTier("adult", "default", "unverified"),
      message: "Authenticated user ID is required.",
    };
  }

  if (params.mode === "teen_preset") {
    const res = lockTeenPresetForUser(uid);
    const mappedTier: AgeTier = res.blockedUnder13 ? "under_13" : "teen";
    const status: ServerAgePolicy["verificationStatus"] = res.blockedUnder13 ? "blocked_under_13" : "verified_teen";
    const policy = buildPolicyFromTier(mappedTier, "server_policy", status);
    policyCache.set(uid, { policy, resolvedAt: Date.now() });
    await persistMinimalAccountPolicy(uid, policy);
    return {
      ok: res.allowed,
      policy,
      message: res.message,
      verifiedAt: res.record.verifiedAt,
    };
  }

  const res = verifyUserDob(uid, String(params.birthdate || ""), params.guardianEmail);
  if (!res.allowed && !res.blockedUnder13) {
    const current = await fetchServerAccountPolicy(uid);
    return {
      ok: false,
      policy: current || buildPolicyFromTier("adult", "default", "unverified"),
      message: res.message,
    };
  }

  const mappedTier: AgeTier =
    res.ageTier === "under_13_blocked"
      ? "under_13"
      : res.ageTier === "teen_13_17"
      ? "teen"
      : "adult";
  const status: ServerAgePolicy["verificationStatus"] =
    res.ageTier === "under_13_blocked"
      ? "blocked_under_13"
      : res.ageTier === "teen_13_17"
      ? "verified_teen"
      : "verified_adult";

  const policy = buildPolicyFromTier(mappedTier, "server_policy", status);
  policyCache.set(uid, { policy, resolvedAt: Date.now() });
  await persistMinimalAccountPolicy(uid, policy);

  return {
    ok: res.allowed,
    policy,
    message: res.message,
    verifiedAt: res.record?.verifiedAt,
  };
}
