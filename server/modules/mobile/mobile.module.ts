import { randomUUID } from 'node:crypto';

import { authenticateToken, generateToken } from '@/modules/auth/index.js';
import {
  mobileDevicesDb,
  notificationPreferencesDb,
  projectsDb,
  sessionDraftsDb,
  sessionsDb,
  userDb,
  userPreferencesDb,
} from '@/modules/database/index.js';
import { createProject } from '@/modules/projects/index.js';
import {
  providerRuntimeService,
  sessionConversationsSearchService,
  sessionsService,
} from '@/modules/providers/index.js';
import { dispatchQueuedMessages } from '@/modules/scheduled-messages/index.js';
import { chatRunRegistry, closeDeviceSockets, runDetachedChatTurn } from '@/modules/websocket/index.js';
import { WORKSPACES_ROOT } from '@/shared/utils.js';

import { createApnsKeyring } from './apns-key.js';
import { createMobileChatsService } from './mobile-chats.service.js';
import type { SearchMatch } from './mobile-chats.service.js';
import { createMobilePairingService } from './mobile-pairing.service.js';
import { createMobilePushService } from './mobile-push.service.js';
import { createMobileRouter } from './mobile.routes.js';

/** Raised when an older app could not work with this server any more. */
const MOBILE_API_VERSION = 1;
const SEARCH_TIMEOUT_MS = 15_000;
/** Lets a finished run let go of its chat before the queued turn takes it. */
const QUEUE_DISPATCH_DELAY_MS = 400;

async function ensureChatProject(projectPath: string): Promise<string> {
  const existing = projectsDb.getProjectPath(projectPath);
  if (existing && !existing.isArchived) {
    return existing.project_id;
  }
  return (await createProject({ projectPath, customName: 'Chat' })).project.projectId;
}

async function searchChats(projectPath: string, query: string, limit: number): Promise<SearchMatch[]> {
  const matches: SearchMatch[] = [];
  await sessionConversationsSearchService.search({
    query,
    limit,
    projectPath,
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    onTitleResults: (results) => {
      for (const result of results) {
        matches.push({ chatId: result.sessionId, snippet: null, highlights: [], role: null, timestamp: result.lastActivity });
      }
    },
    onProgress: (update) => {
      for (const session of update.projectResult?.sessions ?? []) {
        for (const match of session.matches) {
          matches.push({
            chatId: session.sessionId,
            snippet: match.snippet,
            highlights: match.highlights,
            role: match.role,
            timestamp: match.timestamp,
          });
        }
      }
    },
  });
  return matches;
}

const pairing = createMobilePairingService({
  devices: {
    create: (input) => mobileDevicesDb.create(input),
    listActive: (userId) => mobileDevicesDb.listActive(userId),
    revoke: (userId, id) => {
      const revoked = mobileDevicesDb.revoke(userId, id);
      if (revoked) {
        closeDeviceSockets(id);
      }
      return revoked;
    },
  },
  getUser: (userId) => userDb.getUserById(userId) ?? null,
  generateDeviceToken: (user, deviceId) => generateToken(user, deviceId),
  createId: () => randomUUID(),
  now: () => Date.now(),
});

const chats = createMobileChatsService({
  workspacesRoot: WORKSPACES_ROOT,
  getPreferences: (userId) => userPreferencesDb.getPreferences(userId),
  savePreferences: (userId, updates) => userPreferencesDb.savePreferences(userId, updates),
  ensureProject: ensureChatProject,
  sessions: {
    getById: (id) => sessionsDb.getSessionById(id),
    listPage: (projectPath, filter, limit, offset) => sessionsDb.getConversationsPage(projectPath, filter, limit, offset),
    create: (provider, projectPath, initialMessage, isPrivate) =>
      sessionsService.createAppSession(provider, projectPath, initialMessage, isPrivate),
    fetchHistory: (id, page) => sessionsService.fetchHistory(id, page),
    search: searchChats,
  },
  runs: {
    listRunning: () => chatRunRegistry.listRunningRuns(),
    isProcessing: (id) => chatRunRegistry.isProcessing(id),
    startTurn: (turn) => runDetachedChatTurn(turn, { runtime: providerRuntimeService }),
    abort: async (provider, id) => {
      // The same two steps as the web client's stop button.
      const aborted = await providerRuntimeService.abort(provider, id);
      chatRunRegistry.completeRun(id, { exitCode: aborted ? 0 : 1, aborted: true });
    },
    dispatchQueued: () => dispatchQueuedMessages(providerRuntimeService),
  },
  permissions: {
    listPending: (id) => providerRuntimeService.getPendingApprovalsForSession(id),
    resolve: (requestId, decision) => providerRuntimeService.resolveToolApproval(requestId, decision),
  },
  drafts: {
    get: (userId, scope) => sessionDraftsDb.getDrafts(userId).find((draft) => draft.scope === scope) ?? null,
    save: (userId, scope, draft) => sessionDraftsDb.saveDraft(userId, scope, draft),
  },
  now: () => Date.now(),
});

const apns = createApnsKeyring(process.env);
const push = createMobilePushService({
  getApns: () => apns.current(),
  devices: mobileDevicesDb,
  getEnabledEvents: (userId) => notificationPreferencesDb.getNotificationPreferences(userId).events,
  now: () => Date.now(),
});

let stopObserving: (() => void) | null = null;

/** Starts following runs, to notify phones and to send what they queued. */
export function initializeMobile(): void {
  stopObserving ??= chatRunRegistry.observe((run, event) => {
    const owner = chats.getRunChat(run);
    if (!owner) {
      return;
    }
    push.handleRunEvent({ ...owner, run, event, isPhoneTurn: chats.isPhoneTurn(run.appSessionId) });
    if (event.kind === 'complete') {
      setTimeout(() => {
        void chats.finishTurn(owner.userId, run.appSessionId)
          .catch((error: unknown) => console.error('[Mobile] Queued turn failed', error));
      }, QUEUE_DISPATCH_DELAY_MS).unref();
    }
  });
}

/** Stops following runs and closes the connection to Apple on server shutdown. */
export function closeMobile(): void {
  stopObserving?.();
  stopObserving = null;
  apns.close();
}

/** Mobile router assembled for the server entrypoint; it authenticates its own routes. */
export const mobileRoutes = createMobileRouter({
  authenticate: authenticateToken,
  pairing,
  chats,
  push,
  devices: mobileDevicesDb,
  getInfo: async (userId) => {
    const user = userDb.getUserById(userId);
    return { api: MOBILE_API_VERSION, user: user ? { id: user.id, username: user.username } : null };
  },
});
