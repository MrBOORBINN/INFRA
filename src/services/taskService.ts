/**
 * Cross-Chat Persistent Agent Task Service
 * Synchronizes background tasks across conversations using Firestore and server-side task workers.
 * Features real-time state listeners, cancellation propagation, and artifact tracking.
 */

import { 
  collection, 
  doc, 
  setDoc, 
  onSnapshot, 
  query, 
  orderBy, 
  limit, 
  serverTimestamp,
  updateDoc
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import { AgentTask, AgentTaskStatus, TaskLog } from '../types';

export class TaskService {
  private static instance: TaskService;
  private listeners: Map<string, () => void> = new Map();
  private tasksCache: Map<string, AgentTask> = new Map();
  private callbacks: Set<(tasks: AgentTask[]) => void> = new Set();

  private constructor() {}

  public static getInstance(): TaskService {
    if (!TaskService.instance) {
      TaskService.instance = new TaskService();
    }
    return TaskService.instance;
  }

  /**
   * Initializes real-time listener for current authenticated user's tasks
   */
  public initUserTaskListener(userId: string): () => void {
    // Clean up previous listener if any
    const existingUnsub = this.listeners.get(userId);
    if (existingUnsub) {
      existingUnsub();
      this.listeners.delete(userId);
    }

    if (!userId || !auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== userId) {
      return () => {};
    }

    try {
      const tasksRef = collection(db, 'users', userId, 'tasks');
      const q = query(tasksRef, orderBy('updatedAt', 'desc'), limit(50));

      const unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          this.tasksCache.clear();
          snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            const task: AgentTask = {
              id: docSnap.id,
              userId: data.userId || userId,
              conversationId: data.conversationId || '',
              conversationTitle: data.conversationTitle || 'General Task',
              title: data.title || 'Agent Operation',
              status: (data.status as AgentTaskStatus) || 'queued',
              progress: typeof data.progress === 'number' ? data.progress : 0,
              startedAt: data.startedAt || new Date().toISOString(),
              updatedAt: data.updatedAt || new Date().toISOString(),
              logs: Array.isArray(data.logs) ? data.logs : [],
              attachedFiles: Array.isArray(data.attachedFiles) ? data.attachedFiles : [],
              generatedArtifacts: Array.isArray(data.generatedArtifacts) ? data.generatedArtifacts : [],
              error: data.error
            };
            this.tasksCache.set(task.id, task);
          });
          this.notifySubscribers();
        },
        (error) => {
          console.warn("[TaskService] Firestore task listener notice:", error.message);
          // If offline or permission pending, query backend API
          this.syncFromBackend(userId);
        }
      );

      this.listeners.set(userId, unsubscribe);
      return unsubscribe;
    } catch (err) {
      console.warn("[TaskService] Error attaching listener:", err);
      return () => {};
    }
  }

  /**
   * Fallback sync from server API
   */
  public async syncFromBackend(userId: string): Promise<AgentTask[]> {
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl('/api/tasks'), { headers });
      if (res.ok) {
        const tasks: AgentTask[] = await res.json();
        for (const t of tasks) {
          this.tasksCache.set(t.id, t);
        }
        this.notifySubscribers();
        return tasks;
      }
    } catch (e) {
      console.warn("[TaskService] Backend task sync notice:", e);
    }
    return Array.from(this.tasksCache.values());
  }

  /**
   * Subscribe to task updates
   */
  public subscribe(cb: (tasks: AgentTask[]) => void): () => void {
    this.callbacks.add(cb);
    cb(this.getAllTasks());
    return () => {
      this.callbacks.delete(cb);
    };
  }

  private notifySubscribers() {
    const all = this.getAllTasks();
    for (const cb of this.callbacks) {
      try {
        cb(all);
      } catch (err) {
        console.error("[TaskService] Callback error:", err);
      }
    }
  }

  public getAllTasks(): AgentTask[] {
    return Array.from(this.tasksCache.values()).sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  }

  public getActiveTask(): AgentTask | null {
    const tasks = this.getAllTasks();
    return tasks.find(t => t.status === 'running' || t.status === 'queued') || null;
  }

  /**
   * Creates and dispatches a persistent background task
   */
  public async createTask(params: {
    title: string;
    conversationId: string;
    conversationTitle?: string;
    taskType?: string;
    payload?: any;
    attachedFiles?: AgentTask['attachedFiles'];
  }): Promise<AgentTask> {
    const user = auth.currentUser;
    const userId = user?.uid || 'anonymous';
    const taskId = `task_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const nowStr = new Date().toISOString();

    const newTask: AgentTask = {
      id: taskId,
      userId,
      conversationId: params.conversationId,
      conversationTitle: params.conversationTitle || 'Current Chat',
      title: params.title,
      status: 'running',
      progress: 5,
      startedAt: nowStr,
      updatedAt: nowStr,
      logs: [
        {
          timestamp: nowStr,
          level: 'info',
          message: `Task initialized: ${params.title}`
        }
      ],
      attachedFiles: params.attachedFiles || [],
      generatedArtifacts: []
    };

    // 1. Optimistic cache update
    this.tasksCache.set(taskId, newTask);
    this.notifySubscribers();

    // 2. Dispatch to server backend for execution if registered (non-guest) user
    if (user && !user.isAnonymous) {
      try {
        const idToken = await user.getIdToken();
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

        await fetch(getApiUrl('/api/tasks'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            taskId,
            title: params.title,
            conversationId: params.conversationId,
            conversationTitle: params.conversationTitle,
            attachedFiles: params.attachedFiles,
            taskType: params.taskType,
            payload: params.payload
          })
        });
      } catch (err) {
        console.warn("[TaskService] Server dispatch error:", err);
      }

      // 3. Persist to Firestore only for non-anonymous registered accounts
      if (db) {
        try {
          const taskDocRef = doc(db, 'users', userId, 'tasks', taskId);
          await setDoc(taskDocRef, {
            ...newTask,
            updatedAt: serverTimestamp()
          }, { merge: true });
        } catch (fsErr) {
          console.warn("[TaskService] Firestore task save note:", fsErr);
        }
      }
    }

    return newTask;
  }

  /**
   * Propagates real cancellation to server worker and updates status
   */
  public async cancelTask(taskId: string): Promise<boolean> {
    const task = this.tasksCache.get(taskId);
    if (!task) return false;

    const nowStr = new Date().toISOString();
    const updatedTask: AgentTask = {
      ...task,
      status: 'cancelled',
      updatedAt: nowStr,
      logs: [
        ...task.logs,
        {
          timestamp: nowStr,
          level: 'warn',
          message: 'Operation cancelled by user via Stop command.'
        }
      ]
    };

    // 1. Immediate local update
    this.tasksCache.set(taskId, updatedTask);
    this.notifySubscribers();

    // 2. Trigger server-side cancellation & Firestore update for registered users
    const user = auth.currentUser;
    if (user && !user.isAnonymous) {
      try {
        const idToken = await user.getIdToken();
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

        await fetch(getApiUrl(`/api/tasks/${taskId}/cancel`), {
          method: 'POST',
          headers
        });
      } catch (err) {
        console.warn("[TaskService] Server cancellation note:", err);
      }

      if (db) {
        try {
          const taskDocRef = doc(db, 'users', user.uid, 'tasks', taskId);
          await updateDoc(taskDocRef, {
            status: 'cancelled',
            updatedAt: serverTimestamp(),
            logs: updatedTask.logs
          });
        } catch (fsErr) {
          console.warn("[TaskService] Firestore cancel update note:", fsErr);
        }
      }
    }

    return true;
  }
}

export const taskService = TaskService.getInstance();
