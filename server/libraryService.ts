import fs from 'fs';
import path from 'path';
import { sanitizeUntrustedContext } from './safetyEngine';

export interface LibraryDocument {
  id: string;
  uid: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  content: string;
  createdAt: string;
}

export interface LibrarySearchHit {
  id: string;
  name: string;
  score: number;
  excerpt: string;
  createdAt: string;
}

const WORKSPACES_ROOT = path.join(process.cwd(), 'workspaces');

function sanitizeUid(uid: string): string {
  return (uid || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function getUserLibraryDir(uid: string): string {
  const safeUid = sanitizeUid(uid);
  const dir = path.join(WORKSPACES_ROOT, safeUid, 'library');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getUserLibraryIndexPath(uid: string): string {
  return path.join(getUserLibraryDir(uid), 'index.json');
}

function readLibraryIndex(uid: string): LibraryDocument[] {
  try {
    const idxPath = getUserLibraryIndexPath(uid);
    if (!fs.existsSync(idxPath)) return [];
    const raw = fs.readFileSync(idxPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((d) => d && d.uid === uid) : [];
  } catch (err) {
    console.warn('[LibraryService] Failed reading index:', err);
    return [];
  }
}

function writeLibraryIndex(uid: string, docs: LibraryDocument[]) {
  const idxPath = getUserLibraryIndexPath(uid);
  fs.writeFileSync(idxPath, JSON.stringify(docs, null, 2), 'utf-8');
}

export function indexLibraryDocument(
  uid: string,
  input: { name: string; mimeType?: string; content: string }
): LibraryDocument {
  const safeName = path.basename((input.name || 'untitled.txt').replace(/[\\/]/g, '_')).slice(0, 120) || 'untitled.txt';
  const cleanContent = sanitizeUntrustedContext((input.content || '').slice(0, 200000));
  const docs = readLibraryIndex(uid);

  const doc: LibraryDocument = {
    id: `lib_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    uid,
    name: safeName,
    mimeType: input.mimeType || 'text/plain',
    sizeBytes: Buffer.byteLength(cleanContent, 'utf-8'),
    content: cleanContent,
    createdAt: new Date().toISOString()
  };

  // Replace existing file with exact same name if re-uploaded, or append
  const filtered = docs.filter((d) => d.name !== safeName).slice(-99);
  filtered.unshift(doc);
  writeLibraryIndex(uid, filtered);
  return doc;
}

export function listLibraryDocuments(uid: string): Array<Omit<LibraryDocument, 'content'> & { preview: string }> {
  return readLibraryIndex(uid).map((d) => ({
    id: d.id,
    uid: d.uid,
    name: d.name,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    createdAt: d.createdAt,
    preview: d.content.slice(0, 180)
  }));
}

export function deleteLibraryDocument(uid: string, docId: string): boolean {
  const docs = readLibraryIndex(uid);
  const next = docs.filter((d) => d.id !== docId);
  if (next.length === docs.length) return false;
  writeLibraryIndex(uid, next);
  return true;
}

export function searchUserLibrary(uid: string, query: string, limit: number = 5): LibrarySearchHit[] {
  const q = (query || '').toLowerCase().trim();
  if (!q) return [];
  const terms = q.split(/\s+/).filter((t) => t.length >= 2);
  const docs = readLibraryIndex(uid);
  if (docs.length === 0) return [];

  const hits: LibrarySearchHit[] = [];

  for (const doc of docs) {
    if (doc.uid !== uid) continue; // strict per-user isolation
    const lowerName = doc.name.toLowerCase();
    const lowerBody = doc.content.toLowerCase();

    let score = 0;
    if (lowerName.includes(q)) score += 10;
    if (lowerBody.includes(q)) score += 6;
    for (const term of terms) {
      if (lowerName.includes(term)) score += 4;
      if (lowerBody.includes(term)) score += 2;
    }

    if (score > 0 || terms.length === 0) {
      let bestIdx = lowerBody.indexOf(q);
      if (bestIdx < 0 && terms.length > 0) {
        for (const t of terms) {
          const i = lowerBody.indexOf(t);
          if (i >= 0) {
            bestIdx = i;
            break;
          }
        }
      }
      const start = Math.max(0, (bestIdx >= 0 ? bestIdx : 0) - 80);
      const excerpt = sanitizeUntrustedContext(doc.content.slice(start, start + 520));
      hits.push({
        id: doc.id,
        name: doc.name,
        score: score || 1,
        excerpt,
        createdAt: doc.createdAt
      });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function deleteAllUserLibraryDocuments(uid: string): void {
  try {
    const dir = getUserLibraryDir(uid);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn('[LibraryService] Failed deleting user library:', err);
  }
}
