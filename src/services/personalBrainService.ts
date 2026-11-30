/**
 * Personal Brain & Knowledge Graph Service
 * Provides isolated long-term knowledge graphs, semantic association, and adaptive feedback learning per user.
 * Skips Firestore completely in anonymous guest sessions to prevent quota exhaustion.
 */

import { collection, doc, getDocs, setDoc, deleteDoc, query, orderBy } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { KnowledgeNode } from '../types';

function isRegisteredSession(userId: string): boolean {
  return Boolean(
    userId &&
    userId !== 'guest' &&
    auth.currentUser &&
    !auth.currentUser.isAnonymous &&
    auth.currentUser.uid === userId
  );
}

export async function getUserKnowledgeGraph(userId: string): Promise<KnowledgeNode[]> {
  const localKey = `infra_knowledge_${userId}`;
  const legacyKey = `infbott_knowledge_${userId}`;

  if (!isRegisteredSession(userId)) {
    const cached = localStorage.getItem(localKey) || localStorage.getItem(legacyKey);
    try {
      return cached ? JSON.parse(cached) : [];
    } catch {
      return [];
    }
  }

  try {
    const q = query(
      collection(db, 'users', userId, 'knowledgeGraph'),
      orderBy('lastReinforced', 'desc')
    );
    const snap = await getDocs(q);
    const nodes: KnowledgeNode[] = [];
    snap.forEach((d) => {
      nodes.push(d.data() as KnowledgeNode);
    });
    localStorage.setItem(localKey, JSON.stringify(nodes));
    return nodes;
  } catch {
    const cached = localStorage.getItem(localKey) || localStorage.getItem(legacyKey);
    try {
      return cached ? JSON.parse(cached) : [];
    } catch {
      return [];
    }
  }
}

export async function addKnowledgeNode(
  userId: string,
  node: Omit<KnowledgeNode, 'nodeId' | 'userId' | 'lastReinforced'>
): Promise<KnowledgeNode> {
  const nodeId = `knode_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const fullNode: KnowledgeNode = {
    ...node,
    nodeId,
    userId,
    lastReinforced: new Date().toISOString(),
  };

  if (isRegisteredSession(userId)) {
    try {
      const ref = doc(db, 'users', userId, 'knowledgeGraph', nodeId);
      await setDoc(ref, fullNode);
    } catch (err) {
      console.warn("[PersonalBrain] Firestore write note:", err);
    }
  }

  const localKey = `infra_knowledge_${userId}`;
  const legacyKey = `infbott_knowledge_${userId}`;
  try {
    const cached = localStorage.getItem(localKey) || localStorage.getItem(legacyKey);
    const list: KnowledgeNode[] = cached ? JSON.parse(cached) : [];
    list.unshift(fullNode);
    localStorage.setItem(localKey, JSON.stringify(list));
  } catch {}

  return fullNode;
}

export async function deleteKnowledgeNode(userId: string, nodeId: string): Promise<void> {
  if (isRegisteredSession(userId)) {
    try {
      const ref = doc(db, 'users', userId, 'knowledgeGraph', nodeId);
      await deleteDoc(ref);
    } catch (err) {
      console.warn("[PersonalBrain] Failed to delete node:", err);
    }
  }

  const localKey = `infra_knowledge_${userId}`;
  const legacyKey = `infbott_knowledge_${userId}`;
  try {
    const cached = localStorage.getItem(localKey) || localStorage.getItem(legacyKey);
    if (cached) {
      const list: KnowledgeNode[] = JSON.parse(cached);
      const filtered = list.filter((n) => n.nodeId !== nodeId);
      localStorage.setItem(localKey, JSON.stringify(filtered));
    }
  } catch {}
}

/**
 * Searches the user's isolated knowledge graph for terms matching user inquiry.
 */
export function queryKnowledgeGraph(nodes: KnowledgeNode[], queryText: string, limit: number = 3): KnowledgeNode[] {
  if (!queryText || nodes.length === 0) return [];
  const tokens = queryText.toLowerCase().split(/\s+/).filter((t) => t.length > 2);

  const scored = nodes.map((node) => {
    let score = 0;
    const combined = `${node.title} ${node.content} ${node.category}`.toLowerCase();
    for (const token of tokens) {
      if (combined.includes(token)) {
        score += 10;
      }
    }
    score += Math.min(node.confidence, 10);
    return { node, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.node);
}

/**
 * Formats relevant knowledge nodes into safe, isolated context for the assistant.
 */
export function formatKnowledgeForContext(nodes: KnowledgeNode[]): string {
  if (!nodes || nodes.length === 0) return '';
  const entries = nodes.map((n) => `- [${n.category.toUpperCase()}] ${n.title}: ${n.content}`).join('\n');
  return `\n\n[USER PERSONAL KNOWLEDGE GRAPH]:\n${entries}\n[END OF KNOWLEDGE GRAPH]\n`;
}
