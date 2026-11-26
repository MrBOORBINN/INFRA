import fs from 'fs';
import path from 'path';

export type AgeTier = 'unverified' | 'under_13_blocked' | 'teen_13_17' | 'adult_18_plus';

export interface AgePolicyRecord {
  uid: string;
  ageTier: AgeTier;
  birthYearMonth?: string; // Minimized storage (YYYY-MM), never full DOB
  strictTeenMode: boolean;
  blockedUnder13: boolean;
  guardianNotificationsEnabled: boolean;
  guardianEmail?: string;
  verifiedAt: string;
  updatedAt: string;
}

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const AGE_TIERS_FILE = path.join(DATA_DIR, 'user_age_tiers.json');

const agePolicyCache = new Map<string, AgePolicyRecord>();

function loadAgePolicies() {
  try {
    if (fs.existsSync(AGE_TIERS_FILE)) {
      const raw = fs.readFileSync(AGE_TIERS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [uid, record] of Object.entries(parsed)) {
          agePolicyCache.set(uid, record as AgePolicyRecord);
        }
      }
    }
  } catch (err) {
    console.warn('[AgeVerification] Failed loading age policy cache:', err);
  }
}
loadAgePolicies();

function saveAgePolicies() {
  try {
    const out: Record<string, AgePolicyRecord> = {};
    for (const [uid, record] of agePolicyCache.entries()) {
      out[uid] = record;
    }
    fs.writeFileSync(AGE_TIERS_FILE, JSON.stringify(out, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[AgeVerification] Failed saving age policy cache:', err);
  }
}

export function calculateExactUtcAge(dobString: string): { valid: boolean; age?: number; yearMonth?: string; error?: string } {
  const trimmed = (dobString || '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return { valid: false, error: 'Please enter a valid date of birth in YYYY-MM-DD format.' };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
    return { valid: false, error: 'Please enter a valid calendar date of birth.' };
  }

  const dobDate = new Date(Date.UTC(year, month - 1, day));
  if (
    dobDate.getUTCFullYear() !== year ||
    dobDate.getUTCMonth() !== month - 1 ||
    dobDate.getUTCDate() !== day
  ) {
    return { valid: false, error: 'That calendar date does not exist.' };
  }

  const now = new Date();
  const nowUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (dobDate.getTime() > nowUtc.getTime()) {
    return { valid: false, error: 'Date of birth cannot be in the future.' };
  }

  let age = nowUtc.getUTCFullYear() - year;
  const monthDiff = nowUtc.getUTCMonth() - (month - 1);
  if (monthDiff < 0 || (monthDiff === 0 && nowUtc.getUTCDate() < day)) {
    age--;
  }

  if (age < 0 || age > 125) {
    return { valid: false, error: 'Please enter a realistic date of birth.' };
  }

  return {
    valid: true,
    age,
    yearMonth: `${match[1]}-${match[2]}`
  };
}

export function verifyUserDob(uid: string, dob: string, guardianEmail?: string): {
  allowed: boolean;
  ageTier: AgeTier;
  strictTeenMode: boolean;
  blockedUnder13: boolean;
  message: string;
  record?: AgePolicyRecord;
} {
  const safeUid = (uid || 'guest').trim();
  const parsed = calculateExactUtcAge(dob);
  if (!parsed.valid || parsed.age === undefined) {
    return {
      allowed: false,
      ageTier: 'unverified',
      strictTeenMode: false,
      blockedUnder13: false,
      message: parsed.error || 'Invalid date of birth.'
    };
  }

  const nowIso = new Date().toISOString();
  if (parsed.age < 13) {
    const blockedRecord: AgePolicyRecord = {
      uid: safeUid,
      ageTier: 'under_13_blocked',
      strictTeenMode: true,
      blockedUnder13: true,
      guardianNotificationsEnabled: false,
      verifiedAt: nowIso,
      updatedAt: nowIso
    };
    agePolicyCache.set(safeUid, blockedRecord);
    saveAgePolicies();
    return {
      allowed: false,
      ageTier: 'under_13_blocked',
      strictTeenMode: true,
      blockedUnder13: true,
      message: 'INFRA accounts and AI access are unavailable for users under 13 years old.',
      record: blockedRecord
    };
  }

  const isTeen = parsed.age >= 13 && parsed.age <= 17;
  const tier: AgeTier = isTeen ? 'teen_13_17' : 'adult_18_plus';
  const existing = agePolicyCache.get(safeUid);

  const record: AgePolicyRecord = {
    uid: safeUid,
    ageTier: tier,
    birthYearMonth: parsed.yearMonth,
    strictTeenMode: isTeen,
    blockedUnder13: false,
    guardianNotificationsEnabled: isTeen
      ? (existing?.guardianNotificationsEnabled ?? Boolean(guardianEmail))
      : false,
    guardianEmail: isTeen ? (guardianEmail?.trim() || existing?.guardianEmail) : undefined,
    verifiedAt: existing?.verifiedAt || nowIso,
    updatedAt: nowIso
  };

  agePolicyCache.set(safeUid, record);
  saveAgePolicies();

  return {
    allowed: true,
    ageTier: tier,
    strictTeenMode: isTeen,
    blockedUnder13: false,
    message: isTeen
      ? 'Verified teen account (13–17). Strict Teen Safety Mode is permanently enabled.'
      : 'Age verified (18+). Standard safety protections active.',
    record
  };
}

export function getAgePolicyRecord(uid: string): AgePolicyRecord {
  const safeUid = (uid || 'guest').trim();
  const existing = agePolicyCache.get(safeUid);
  if (existing) {
    return existing;
  }
  return {
    uid: safeUid,
    ageTier: 'unverified',
    strictTeenMode: false,
    blockedUnder13: false,
    guardianNotificationsEnabled: false,
    verifiedAt: '',
    updatedAt: ''
  };
}

export function updateGuardianControls(
  uid: string,
  updates: { guardianNotificationsEnabled?: boolean; guardianEmail?: string }
): AgePolicyRecord {
  const existing = getAgePolicyRecord(uid);
  const next: AgePolicyRecord = {
    ...existing,
    uid,
    guardianNotificationsEnabled:
      typeof updates.guardianNotificationsEnabled === 'boolean'
        ? updates.guardianNotificationsEnabled
        : existing.guardianNotificationsEnabled,
    guardianEmail:
      updates.guardianEmail !== undefined
        ? updates.guardianEmail.trim() || undefined
        : existing.guardianEmail,
    updatedAt: new Date().toISOString()
  };
  agePolicyCache.set(uid, next);
  saveAgePolicies();
  return next;
}

export function deleteUserAgeData(uid: string): void {
  if (agePolicyCache.has(uid)) {
    agePolicyCache.delete(uid);
    saveAgePolicies();
  }
}
