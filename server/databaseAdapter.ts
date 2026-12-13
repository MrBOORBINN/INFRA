import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type DatabaseAdapterKind = "file" | "firestore" | "postgres";

const VALID_DB_ADAPTERS: ReadonlySet<DatabaseAdapterKind> = new Set([
  "file",
  "firestore",
  "postgres",
]);

export function getActiveDatabaseAdapter(): DatabaseAdapterKind {
  const raw = String(process.env.INFRA_DB_ADAPTER || "file")
    .trim()
    .toLowerCase() as DatabaseAdapterKind;
  return VALID_DB_ADAPTERS.has(raw) ? raw : "file";
}

export function getDatabaseAdapterStatus(): {
  adapter: DatabaseAdapterKind;
  configured: boolean;
  supportedAdapters: DatabaseAdapterKind[];
  postgresUrlConfigured: boolean;
  firestoreProjectConfigured: boolean;
} {
  const adapter = getActiveDatabaseAdapter();
  const postgresUrlConfigured = Boolean(process.env.DATABASE_URL?.trim());
  const firestoreProjectConfigured = Boolean(
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
      process.env.GCLOUD_PROJECT?.trim() ||
      process.env.FIREBASE_PROJECT_ID?.trim()
  );

  let configured = false;
  if (adapter === "file") {
    configured = true;
  } else if (adapter === "postgres") {
    configured = postgresUrlConfigured;
  } else if (adapter === "firestore") {
    configured = firestoreProjectConfigured || true;
  }

  return {
    adapter,
    configured,
    supportedAdapters: ["file", "firestore", "postgres"],
    postgresUrlConfigured,
    firestoreProjectConfigured,
  };
}

/**
 * Atomic JSON file document store used when INFRA_DB_ADAPTER=file or as a local write-through mirror.
 * Prevents path traversal and partial writes via write-temp-and-rename.
 */
import { ensureDirSafe, resolveDataDir } from "./runtimePaths";

export class JsonDocumentStore<T extends Record<string, any>> {
  private readonly baseDir: string;

  constructor(collectionName: string, baseRoot?: string) {
    const safeCollection = collectionName.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!safeCollection) {
      throw new Error("Invalid collection name.");
    }
    this.baseDir = path.resolve(
      baseRoot || process.env.INFRA_DB_DATA_DIR || resolveDataDir("db"),
      safeCollection
    );
  }

  private resolveDocPath(docId: string): string {
    const safeId = String(docId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safeId || safeId === "." || safeId === "..") {
      throw new Error("Invalid document ID.");
    }
    const target = path.resolve(this.baseDir, `${safeId}.json`);
    if (!target.startsWith(`${this.baseDir}${path.sep}`)) {
      throw new Error("Resolved document path escapes collection root.");
    }
    return target;
  }

  public get(docId: string): T | null {
    const filePath = this.resolveDocPath(docId);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
    } catch {
      return null;
    }
  }

  public set(docId: string, data: T): T {
    const filePath = this.resolveDocPath(docId);
    ensureDirSafe(this.baseDir);
    const tmpPath = `${filePath}.tmp-${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
    return data;
  }

  public delete(docId: string): boolean {
    const filePath = this.resolveDocPath(docId);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    return true;
  }

  public listIds(): string[] {
    if (!fs.existsSync(this.baseDir)) return [];
    return fs
      .readdirSync(this.baseDir)
      .filter((name) => name.endsWith(".json") && !name.includes(".tmp-"))
      .map((name) => name.slice(0, -5))
      .sort();
  }
}
