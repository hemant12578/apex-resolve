'use client';

import type * as NexconnSdk from '@nexconn/chat';
import type { Message } from '@nexconn/chat';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

export type ChannelMeta = {
  channelId: string;
  kind: 'dm' | 'group' | 'room';
  id: string;
  title: string;
  path: string;
};

export type LiveToast = {
  id: string;
  channelId: string;
  title: string;
  body: string;
  path: string;
  count: number;
};

export type UnreadState = {
  unread: Record<string, number>;
  channels: Record<string, ChannelMeta>;
  toasts: LiveToast[];
  connected: boolean;
  userId: string;
};

const inboxSchema = z.object({
  region: z.enum(['SG', 'NA', 'SA']),
  appKey: z.string(),
  userId: z.string(),
  token: z.string(),
  channels: z
    .array(
      z.object({
        channelId: z.string(),
        kind: z.enum(['dm', 'group', 'room']),
        id: z.string(),
        title: z.string(),
        path: z.string(),
      }),
    )
    .optional(),
});

let sdkPromise: Promise<typeof NexconnSdk> | null = null;
let initialized = false;
let connectedUserId = '';
let connectingPromise: Promise<typeof NexconnSdk> | null = null;
let globalHandlerRegistered = false;
let activeChannelId: string | null = null;
let lifecycle: Promise<void> = Promise.resolve();
let lastInboxFetch = 0;

let state: UnreadState = {
  unread: {},
  channels: {},
  toasts: [],
  connected: false,
  userId: '',
};

const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function subscribeChatUnread(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getChatUnreadState(): UnreadState {
  return state;
}

export function useChatUnread(): UnreadState {
  return useSyncExternalStore(subscribeChatUnread, getChatUnreadState, getChatUnreadState);
}

export function scheduleSdkOp<T>(op: () => Promise<T>): Promise<T> {
  const result = lifecycle.then(op);
  lifecycle = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function getSdk(): Promise<typeof NexconnSdk> {
  if (!sdkPromise) {
    sdkPromise = import('@nexconn/chat');
  }
  return sdkPromise;
}

function summarizeIncoming(message: Message): string {
  const raw = typeof message.content?.text === 'string' ? message.content.text : '';
  if (!raw) return 'Sent you a message.';
  if (raw.startsWith('[Media:image|')) return 'Photo attachment';
  if (raw.startsWith('[Media:video|')) return 'Video attachment';
  if (raw.startsWith('[Media:file|')) return 'File attachment';
  if (raw.startsWith('[Sticker:')) {
    const parts = raw.slice(9, -1).split('|');
    return `${parts[0] || ''} ${parts[1] || 'Sticker'}`.trim();
  }
  if (raw.startsWith('> Replying:')) {
    const idx = raw.indexOf('\n');
    return (idx >= 0 ? raw.slice(idx + 1) : raw).slice(0, 100);
  }
  return raw.slice(0, 100);
}

function inferPath(channelId: string, meta?: ChannelMeta): string {
  if (meta?.path) return meta.path;
  if (channelId.startsWith('c')) {
    const raw = channelId.slice(1);
    const uuid = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
    return `/communities/${uuid}`;
  }
  if (channelId.startsWith('i')) {
    const raw = channelId.slice(1);
    const uuid = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
    return `/communication?tab=rooms&room=${uuid}`;
  }
  return '/communication?tab=chats';
}

function notifyBrowser(title: string, body: string) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body });
    setTimeout(() => n.close(), 5000);
  } catch {
    /* Notification API can be restricted in embedded webviews. */
  }
}

export async function refreshInboxMetadata(force = false): Promise<typeof NexconnSdk | null> {
  const now = Date.now();
  if (!force && now - lastInboxFetch < 30000 && connectedUserId) {
    return getSdk();
  }
  lastInboxFetch = now;
  try {
    const res = await fetch('/api/chat/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'inbox' }),
    });
    if (!res.ok) return null;
    const parsed = inboxSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const channelsMap: Record<string, ChannelMeta> = { ...state.channels };
    for (const c of parsed.data.channels ?? []) {
      channelsMap[c.channelId] = c;
    }
    state = { ...state, channels: channelsMap };
    emit();
    return ensureSharedConnection(parsed.data);
  } catch {
    return null;
  }
}

export async function refreshUnreadCounts(sdkArg?: typeof NexconnSdk): Promise<void> {
  try {
    const sdk = sdkArg ?? (await getSdk());
    if (!initialized || !connectedUserId) return;
    const res = await sdk.BaseChannel.getUnreadChannels([sdk.ChannelType.GROUP]);
    if (res.code !== 0 || !res.data) return;
    const nextUnread: Record<string, number> = {};
    for (const ch of res.data) {
      const cid = ch.identifier.channelId;
      if (cid === activeChannelId && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        continue;
      }
      if (ch.unreadCount > 0) {
        nextUnread[cid] = ch.unreadCount;
      }
    }
    state = { ...state, unread: nextUnread };
    emit();
  } catch {
    /* Non-fatal if SDK is offline or reconnecting. */
  }
}

export async function clearUnreadForChannel(channelId: string): Promise<void> {
  if (!channelId) return;
  if (state.unread[channelId] || state.toasts.some((t) => t.channelId === channelId)) {
    const nextUnread = { ...state.unread };
    delete nextUnread[channelId];
    state = {
      ...state,
      unread: nextUnread,
      toasts: state.toasts.filter((t) => t.channelId !== channelId),
    };
    emit();
  }
  try {
    const sdk = await getSdk();
    if (!initialized || !connectedUserId) return;
    await new sdk.GroupChannel(channelId).clearUnreadCount();
  } catch {
    /* Best-effort sync. */
  }
}

export function setActiveChatChannel(channelId: string | null): void {
  activeChannelId = channelId;
  if (channelId) {
    void clearUnreadForChannel(channelId);
  }
}

export function dismissToast(id: string): void {
  state = { ...state, toasts: state.toasts.filter((t) => t.id !== id) };
  emit();
}

export async function ensureSharedConnection(session: {
  region: 'SG' | 'NA' | 'SA';
  appKey: string;
  userId: string;
  token: string;
}): Promise<typeof NexconnSdk> {
  if (connectingPromise && connectedUserId === session.userId) {
    return connectingPromise;
  }
  const run = scheduleSdkOp(async () => {
    const sdk = await getSdk();
    if (!initialized) {
      sdk.NCEngine.initialize({ appKey: session.appKey, areaCode: sdk.AreaCode[session.region] });
      sdk.NCEngine.registerCustomMessages([{ messageType: 'Apex:Workflow', isPersisted: true, isCounted: true }]);
      initialized = true;
    }

    if (!globalHandlerRegistered) {
      globalHandlerRegistered = true;
      sdk.NCEngine.addMessageHandler(
        'apex-global-alerts',
        new sdk.MessageHandler({
          onMessageReceived: ({ messages }) => {
            let changed = false;
            const nextUnread = { ...state.unread };
            let nextToasts = [...state.toasts];
            for (const msg of messages) {
              const cid = msg.channelIdentifier.channelId;
              const mine = msg.senderUserId === connectedUserId;
              const rawText = typeof msg.content?.text === 'string' ? msg.content.text : '';
              if (mine || !rawText || rawText.startsWith('[React:') || msg.messageType === 'Apex:Workflow') {
                continue;
              }
              const visibleInRoom =
                cid === activeChannelId &&
                typeof document !== 'undefined' &&
                document.visibilityState === 'visible';
              if (visibleInRoom) continue;

              const count = (nextUnread[cid] ?? 0) + 1;
              nextUnread[cid] = count;
              const meta = state.channels[cid];
              if (!meta) {
                void refreshInboxMetadata(true);
              }
              const title = meta?.title || (cid.startsWith('d') ? 'New direct message' : cid.startsWith('c') ? 'Group message' : 'Room message');
              const body = summarizeIncoming(msg);
              const path = inferPath(cid, meta);
              nextToasts = [
                { id: cid, channelId: cid, title, body, path, count },
                ...nextToasts.filter((t) => t.channelId !== cid),
              ].slice(0, 4);
              if (typeof document !== 'undefined' && (document.hidden || cid !== activeChannelId)) {
                notifyBrowser(title, body);
              }
              changed = true;
            }
            if (changed) {
              state = { ...state, unread: nextUnread, toasts: nextToasts };
              emit();
            }
          },
        }),
      );
      sdk.NCEngine.addChannelHandler(
        'apex-global-unread-sync',
        new sdk.ChannelHandler({
          onChannelUnreadStatusSync: () => {
            void refreshUnreadCounts(sdk);
          },
        }),
      );
    }

    const currentStatus = sdk.NCEngine.getConnectionStatus();
    if (connectedUserId !== session.userId || currentStatus !== sdk.ConnectionStatus.CONNECTED) {
      if (connectedUserId && connectedUserId !== session.userId) {
        await sdk.NCEngine.disconnect().catch(() => {});
      }
      const result = await sdk.NCEngine.connect({ token: session.token });
      if (result.code !== 0 || result.data?.userId !== session.userId) {
        throw new Error('Nexconn could not authenticate this session. Check the App Key and region.');
      }
      connectedUserId = session.userId;
    }

    state = { ...state, connected: true, userId: session.userId };
    emit();
    void refreshUnreadCounts(sdk);
    return sdk;
  });

  connectingPromise = run.finally(() => {
    connectingPromise = null;
  });
  return connectingPromise;
}

export async function ensureInboxStarted(): Promise<void> {
  await refreshInboxMetadata(false);
}
