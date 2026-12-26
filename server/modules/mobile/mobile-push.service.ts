import type { MobileDeviceRow } from '@/modules/database/index.js';
import type { ChatRunSnapshot } from '@/modules/websocket/index.js';
import type { NormalizedMessage } from '@/shared/types.js';

import type { ApnsEnvironment, ApnsNotification, ApnsResult } from './apns.client.js';
import { findLastReply } from './mobile-transcript.js';

const PREVIEW_CHARS = 240;
/** Apple budgets Live Activity updates; one every eight seconds stays well inside it. */
const ACTIVITY_UPDATE_INTERVAL_MS = 8_000;
const ACTIVITY_STALE_SECONDS = 30 * 60;
const ACTIVITY_LINGER_SECONDS = 10 * 60;
const ALERT_EXPIRY_SECONDS = 6 * 60 * 60;

type NotifiedChat = { id: string; title: string; isPrivate: boolean };
type ActivityStep = 'thinking' | 'writing' | 'command' | 'read' | 'edit' | 'search' | 'web' | 'lake' | 'agent' | 'tool';
type ActivityStatus = 'working' | 'waiting' | 'done' | 'failed' | 'stopped';

/** Mirrors `ChatActivityAttributes.ContentState` in the app; the names are the contract. */
type ActivityState = {
  status: ActivityStatus;
  step: ActivityStep;
  stepCount: number;
  startedAt: number;
  endedAt: number | null;
};

type Activity = {
  chatId: string;
  deviceId: string;
  environment: ApnsEnvironment;
  lastSentAt: number;
  timer: ReturnType<typeof setTimeout> | null;
};

export type MobilePushDependencies = {
  /** Null while there is no Apple key: the phone then learns by asking. */
  getApns(): { send(notification: ApnsNotification): Promise<ApnsResult> } | null;
  devices: {
    listWithPush(userId: number): MobileDeviceRow[];
    forgetPushToken(token: string): void;
  };
  getEnabledEvents(userId: number): { actionRequired: boolean; stop: boolean; error: boolean };
  now(): number;
};

/** Markdown read aloud by a notification is noise: keep the words. */
export function toPreview(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, '')
    .replace(/[*_`~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : text;
}

const TOOL_STEPS: Record<string, ActivityStep> = {
  Bash: 'command', BashOutput: 'command', KillShell: 'command',
  Read: 'read', NotebookRead: 'read',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Grep: 'search', Glob: 'search', LS: 'search', ToolSearch: 'search',
  WebSearch: 'web', WebFetch: 'web',
  Task: 'agent', Agent: 'agent',
};

function readStep(event: NormalizedMessage): ActivityStep | null {
  if (event.kind === 'tool_use') {
    const name = event.toolName ?? '';
    return TOOL_STEPS[name] ?? (/hemilake/i.test(name) ? 'lake' : 'tool');
  }
  if (event.kind === 'thinking') {
    return 'thinking';
  }
  return event.kind === 'stream_delta' || event.kind === 'text' ? 'writing' : null;
}

/** The words the run ended with, whether the provider sent them whole or in pieces. */
function readRunReply(events: readonly NormalizedMessage[]): string | null {
  let streamed = '';
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.kind === 'stream_delta' && !event.parentToolUseId) {
      streamed = `${event.content ?? ''}${streamed}`;
    } else if (event.kind === 'text' || event.kind === 'tool_use') {
      break;
    }
  }
  return streamed.trim() || findLastReply(events);
}

/**
 * Tells phones what happened in a chat: a reply is ready, the assistant needs
 * an answer, or the run failed. It also moves the Live Activity on the lock
 * screen while a run works.
 *
 * Visible words are keys the app translates, so a phone reads them in its own
 * language. A private chat sends keys only, never its title or its text:
 * notifications pass through Apple and stay on the lock screen.
 */
export function createMobilePushService(dependencies: MobilePushDependencies) {
  /** Live Activities by their push token. Memory only: a restart ends the runs they follow too. */
  const activities = new Map<string, Activity>();
  const states = new Map<string, ActivityState>();

  const deliver = async (notification: ApnsNotification): Promise<void> => {
    const apns = dependencies.getApns();
    if (!apns) {
      return;
    }
    const result = await apns.send(notification);
    if (result.status === 'dead-token') {
      if (notification.type === 'alert') {
        dependencies.devices.forgetPushToken(notification.token);
      } else {
        activities.delete(notification.token);
      }
    } else if (result.status === 'failed') {
      console.warn('[Mobile] Apple did not take a notification', { type: notification.type, reason: result.reason });
    }
  };

  const alert = (
    userId: number,
    chat: NotifiedChat,
    input: {
      kind: 'done' | 'error' | 'permission' | 'question';
      reachesAllDevices: boolean;
      preview: string | null;
      requestId?: string;
      toolName?: string;
    },
  ): void => {
    const devices = dependencies.devices.listWithPush(userId)
      .filter((device) => input.reachesAllDevices || device.push_all_chats === 1);
    for (const device of devices) {
      const preview = !chat.isPrivate && device.push_previews === 1 ? input.preview : null;
      const title = !chat.isPrivate && chat.title
        ? { title: chat.title }
        : { 'title-loc-key': chat.isPrivate ? 'push.title.private' : 'push.title.chat' };
      const needsAnswer = input.kind === 'permission' || input.kind === 'question';
      void deliver({
        token: device.push_token!,
        environment: device.push_environment ?? 'production',
        type: 'alert',
        priority: 10,
        // A later notice of the same kind replaces the one still on screen.
        collapseId: needsAnswer ? input.requestId?.slice(0, 64) : `${chat.id}:done`,
        expiresInSeconds: ALERT_EXPIRY_SECONDS,
        payload: {
          aps: {
            alert: { ...title, ...(preview ? { body: preview } : { 'loc-key': `push.${input.kind}` }) },
            sound: 'default',
            category: `chat.${input.kind}`,
            'thread-id': chat.id,
            'interruption-level': needsAnswer ? 'time-sensitive' : 'active',
          },
          chatId: chat.id,
          kind: input.kind,
          ...(input.requestId ? { requestId: input.requestId } : {}),
          ...(chat.isPrivate ? { isPrivate: true } : input.toolName ? { toolName: input.toolName } : {}),
        },
      });
    }
  };

  const sendActivity = (token: string, activity: Activity, state: ActivityState): void => {
    activity.lastSentAt = dependencies.now();
    const seconds = Math.floor(dependencies.now() / 1000);
    const hasEnded = state.endedAt !== null;
    void deliver({
      token,
      environment: activity.environment,
      type: 'liveactivity',
      priority: hasEnded || state.status === 'waiting' ? 10 : 5,
      expiresInSeconds: ACTIVITY_STALE_SECONDS,
      payload: {
        aps: {
          timestamp: seconds,
          event: hasEnded ? 'end' : 'update',
          'content-state': state,
          'stale-date': seconds + ACTIVITY_STALE_SECONDS,
          ...(hasEnded ? { 'dismissal-date': seconds + ACTIVITY_LINGER_SECONDS } : {}),
        },
      },
    });
  };

  /** Sends now when it matters (waiting, ended), otherwise at the pace Apple allows. */
  const updateActivities = (chatId: string, state: ActivityState, isUrgent: boolean): void => {
    states.set(chatId, state);
    for (const [token, activity] of activities) {
      if (activity.chatId !== chatId) {
        continue;
      }
      const wait = activity.lastSentAt + ACTIVITY_UPDATE_INTERVAL_MS - dependencies.now();
      if (isUrgent || wait <= 0) {
        clearTimeout(activity.timer ?? undefined);
        activity.timer = null;
        sendActivity(token, activity, state);
      } else if (!activity.timer) {
        activity.timer = setTimeout(() => {
          activity.timer = null;
          const latest = states.get(chatId);
          if (latest && activities.get(token) === activity) {
            sendActivity(token, activity, latest);
          }
        }, wait);
        activity.timer.unref?.();
      }
    }
    if (state.endedAt !== null) {
      states.delete(chatId);
      for (const [token, activity] of activities) {
        if (activity.chatId === chatId) {
          activities.delete(token);
        }
      }
    }
  };

  const followRun = (run: ChatRunSnapshot, event: NormalizedMessage): void => {
    const chatId = run.appSessionId;
    const current = states.get(chatId) ?? {
      status: 'working', step: 'thinking', stepCount: 0, startedAt: Math.floor(run.startedAt / 1000), endedAt: null,
    };
    if (event.kind === 'complete') {
      const status = event.aborted ? 'stopped' : event.success === false || Number(event.exitCode ?? 0) !== 0 ? 'failed' : 'done';
      updateActivities(chatId, { ...current, status, endedAt: Math.floor(dependencies.now() / 1000) }, true);
      return;
    }
    if (event.kind === 'permission_request') {
      updateActivities(chatId, { ...current, status: 'waiting' }, true);
      return;
    }
    if (event.kind === 'permission_resolved' || event.kind === 'permission_cancelled') {
      updateActivities(chatId, { ...current, status: 'working' }, true);
      return;
    }
    const step = readStep(event);
    const isNewTool = event.kind === 'tool_use';
    if (step && (isNewTool || step !== current.step)) {
      updateActivities(chatId, { ...current, step, stepCount: current.stepCount + (isNewTool ? 1 : 0) }, false);
    }
  };

  return {
    isEnabled: (): boolean => dependencies.getApns() !== null,

    /** Follows a chat from a phone's lock screen until its run ends. */
    registerActivity(input: { chatId: string; deviceId: string; token: string; environment: ApnsEnvironment }): void {
      for (const [token, activity] of activities) {
        // Each activity renews its token; the old one stops working.
        if (activity.chatId === input.chatId && activity.deviceId === input.deviceId) {
          activities.delete(token);
        }
      }
      activities.set(input.token, {
        chatId: input.chatId,
        deviceId: input.deviceId,
        environment: input.environment,
        lastSentAt: 0,
        timer: null,
      });
    },

    unregisterActivity(chatId: string, deviceId: string): void {
      for (const [token, activity] of activities) {
        if (activity.chatId === chatId && activity.deviceId === deviceId) {
          activities.delete(token);
        }
      }
    },

    /** Reacts to one event of a chat's run. `isPhoneTurn` tells whether a phone started it. */
    handleRunEvent(input: {
      userId: number;
      chat: NotifiedChat;
      run: ChatRunSnapshot;
      event: NormalizedMessage;
      isPhoneTurn: boolean;
    }): void {
      if (!dependencies.getApns()) {
        return;
      }
      const { userId, chat, run, event, isPhoneTurn } = input;
      followRun(run, event);

      if (event.kind === 'permission_request') {
        if (!dependencies.getEnabledEvents(userId).actionRequired) {
          return;
        }
        const isQuestion = event.toolName === 'AskUserQuestion';
        const questions = (event.input as { questions?: Array<{ question?: string }> } | undefined)?.questions;
        alert(userId, chat, {
          kind: isQuestion ? 'question' : 'permission',
          // A run that waits stops working, whoever started it.
          reachesAllDevices: true,
          preview: isQuestion ? toPreview(questions?.[0]?.question ?? '') || null : null,
          requestId: event.requestId,
          toolName: event.toolName,
        });
        return;
      }

      if (event.kind !== 'complete' || event.aborted) {
        return;
      }
      const hasFailed = event.success === false || Number(event.exitCode ?? 0) !== 0;
      const enabled = dependencies.getEnabledEvents(userId);
      if (hasFailed ? enabled.error : enabled.stop) {
        const reply = hasFailed ? null : readRunReply(run.events);
        alert(userId, chat, {
          kind: hasFailed ? 'error' : 'done',
          reachesAllDevices: isPhoneTurn,
          preview: reply ? toPreview(reply) || null : null,
        });
      }
    },
  };
}
