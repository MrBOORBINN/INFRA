import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type StorageAdapterKind = "local" | "firebase" | "gcs" | "s3";

export interface StoredObjectMetadata {
  key: string;
  size: number;
  sha256: string;
  contentType: string;
  updatedAt: string;
}

export interface InfraObjectStorageAdapter {
  readonly kind: StorageAdapterKind;
  putObject(key: string, data: Buffer, contentType?: string): Promise<StoredObjectMetadata>;
  getObject(key: string): Promise<{ data: Buffer; metadata: StoredObjectMetadata } | null>;
  deleteObject(key: string): Promise<boolean>;
  listObjects(prefix?: string): Promise<StoredObjectMetadata[]>;
  verifyChecksum(key: string, expectedSha256: string): Promise<boolean>;
}

const VALID_STORAGE_ADAPTERS: ReadonlySet<StorageAdapterKind> = new Set([
  "local",
  "firebase",
  "gcs",
  "s3",
]);

export function getActiveStorageAdapter(): StorageAdapterKind {
  const raw = String(process.env.INFRA_STORAGE_ADAPTER || "local")
    .trim()
    .toLowerCase() as StorageAdapterKind;
  return VALID_STORAGE_ADAPTERS.has(raw) ? raw : "local";
}

export function getStorageAdapterStatus(): {
  adapter: StorageAdapterKind;
  configured: boolean;
  supportedAdapters: StorageAdapterKind[];
  targetDetail: string;
} {
  const adapter = getActiveStorageAdapter();
  let configured = false;
  let targetDetail = "local-disk";

  if (adapter === "local") {
    configured = true;
    targetDetail = "local-disk";
  } else if (adapter === "firebase") {
    configured = Boolean(
      process.env.FIREBASE_STORAGE_BUCKET?.trim() ||
        process.env.VITE_FIREBASE_STORAGE_BUCKET?.trim()
    );
    targetDetail = configured ? "firebase-storage-bucket-configured" : "missing-firebase-bucket";
  } else if (adapter === "gcs") {
    configured = Boolean(process.env.GCS_BUCKET?.trim());
    targetDetail = configured ? "gcs-bucket-configured" : "missing-gcs-bucket";
  } else if (adapter === "s3") {
    configured = Boolean(process.env.S3_BUCKET?.trim() && process.env.S3_REGION?.trim());
    targetDetail = configured ? "s3-bucket-configured" : "missing-s3-env";
  }

  return {
    adapter,
    configured,
    supportedAdapters: ["local", "firebase", "gcs", "s3"],
    targetDetail,
  };
}

function sanitizeStorageKey(rawKey: string): string {
  const normalized = String(rawKey || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  if (!normalized || normalized.includes("\0")) {
    throw new Error("Invalid object storage key.");
  }
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) {
    throw new Error("Path traversal segments are not allowed in object keys.");
  }
  return segments.join("/");
}

import { ensureDirSafe, resolveDataDir } from "./runtimePaths";

export class LocalDiskStorageAdapter implements InfraObjectStorageAdapter {
  public readonly kind: StorageAdapterKind = "local";
  private readonly rootDir: string;

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(
      rootDir || process.env.INFRA_LOCAL_STORAGE_DIR || resolveDataDir("storage")
    );
  }

  private resolveSafePath(rawKey: string): { key: string; filePath: string; metaPath: string } {
    const key = sanitizeStorageKey(rawKey);
    const filePath = path.resolve(this.rootDir, key);
    if (filePath !== this.rootDir && !filePath.startsWith(`${this.rootDir}${path.sep}`)) {
      throw new Error("Resolved storage path escapes adapter root directory.");
    }
    return {
      key,
      filePath,
      metaPath: `${filePath}.meta.json`,
    };
  }

  public async putObject(
    rawKey: string,
    data: Buffer,
    contentType: string = "application/octet-stream"
  ): Promise<StoredObjectMetadata> {
    const { key, filePath, metaPath } = this.resolveSafePath(rawKey);
    ensureDirSafe(path.dirname(filePath));

    const sha256 = crypto.createHash("sha256").update(data).digest("hex");
    const metadata: StoredObjectMetadata = {
      key,
      size: data.byteLength,
      sha256,
      contentType,
      updatedAt: new Date().toISOString(),
    };

    const tmpFile = `${filePath}.tmp-${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmpFile, data);
    fs.renameSync(tmpFile, filePath);

    const tmpMeta = `${metaPath}.tmp-${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(metadata, null, 2), "utf8");
    fs.renameSync(tmpMeta, metaPath);

    return metadata;
  }

  public async getObject(
    rawKey: string
  ): Promise<{ data: Buffer; metadata: StoredObjectMetadata } | null> {
    const { key, filePath, metaPath } = this.resolveSafePath(rawKey);
    if (!fs.existsSync(filePath)) return null;
    const data = fs.readFileSync(filePath);
    let metadata: StoredObjectMetadata;
    if (fs.existsSync(metaPath)) {
      metadata = JSON.parse(fs.readFileSync(metaPath, "utf8")) as StoredObjectMetadata;
    } else {
      metadata = {
        key,
        size: data.byteLength,
        sha256: crypto.createHash("sha256").update(data).digest("hex"),
        contentType: "application/octet-stream",
        updatedAt: fs.statSync(filePath).mtime.toISOString(),
      };
    }
    return { data, metadata };
  }

  public async deleteObject(rawKey: string): Promise<boolean> {
    const { filePath, metaPath } = this.resolveSafePath(rawKey);
    let deleted = false;
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      deleted = true;
    }
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
    }
    return deleted;
  }

  public async listObjects(prefix: string = ""): Promise<StoredObjectMetadata[]> {
    if (!fs.existsSync(this.rootDir)) return [];
    const results: StoredObjectMetadata[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && !entry.name.endsWith(".meta.json") && !entry.name.includes(".tmp-")) {
          const relKey = path.relative(this.rootDir, full).replace(/\\/g, "/");
          if (prefix && !relKey.startsWith(prefix)) continue;
          const metaPath = `${full}.meta.json`;
          if (fs.existsSync(metaPath)) {
            try {
              results.push(JSON.parse(fs.readFileSync(metaPath, "utf8")) as StoredObjectMetadata);
              continue;
            } catch {
              // Fallback to stat + hash below
            }
          }
          const buf = fs.readFileSync(full);
          results.push({
            key: relKey,
            size: buf.byteLength,
            sha256: crypto.createHash("sha256").update(buf).digest("hex"),
            contentType: "application/octet-stream",
            updatedAt: fs.statSync(full).mtime.toISOString(),
          });
        }
      }
    };
    walk(this.rootDir);
    return results.sort((a, b) => a.key.localeCompare(b.key));
  }

  public async verifyChecksum(rawKey: string, expectedSha256: string): Promise<boolean> {
    const item = await this.getObject(rawKey);
    if (!item) return false;
    const actual = crypto.createHash("sha256").update(item.data).digest("hex");
    return actual === expectedSha256.trim().toLowerCase();
  }
}

export function createStorageAdapter(): InfraObjectStorageAdapter {
  return new LocalDiskStorageAdapter();
}
