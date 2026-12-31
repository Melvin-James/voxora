import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../src/modules/auth/auth.types.js';
import type { ChatRealtimePublisher, RoomTypingUser } from '../../src/modules/chat/chat.types.js';
import { decodeChatCursor } from '../../src/modules/chat/chat.validators.js';
import { InMemoryChatRepository } from '../../src/modules/chat/repositories/inMemoryChat.repository.js';
import { ChatService } from '../../src/modules/chat/services/chat.service.js';
import { ChatPresenceTypingService } from '../../src/modules/chat/services/chatPresenceTyping.service.js';
import { InMemoryChatEphemeralStateStore } from '../../src/modules/chat/stores/inMemoryChatEphemeral.store.js';
import type { RoomMembershipReader, RoomRole } from '../../src/modules/rooms/rooms.types.js';

function makeUser(userId: string, displayName: string): AuthenticatedUser {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    userId,
    email: `${userId}@example.com`,
    displayName,
    authVersion: 0,
    jti: `jti-${userId}`,
    iat: nowSec,
    exp: nowSec + 900,
  };
}

describe('ChatService & ChatPresenceTypingService Unit Tests', () => {
  const logger = createLogger({ appName: 'voxora-chat-unit', level: 'silent' });
  const disposables: Array<() => void> = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const cleanup of disposables.splice(0)) {
      cleanup();
    }
  });

  it('enforces room membership, idempotent sends without re-broadcasting, ownership rules, and soft delete semantics', async () => {
    const repo = new InMemoryChatRepository();
    const roles = new Map<string, RoomRole>([
      ['room-1:user-a', 'owner'],
      ['room-1:user-b', 'member'],
    ]);
    const membershipReader: RoomMembershipReader = {
      findMembershipRole: async (roomId, userId) => roles.get(`${roomId}:${userId}`) ?? null,
    };

    const publisher: ChatRealtimePublisher = {
      publishMessageCreated: vi.fn(),
      publishMessageUpdated: vi.fn(),
      publishMessageDeleted: vi.fn(),
      clearUserTypingInRoom: vi.fn(),
    };

    let currentMs = 1_767_200_000_000;
    const service = new ChatService({
      chatRepository: repo,
      roomMembershipReader: membershipReader,
      logger,
      realtimePublisher: publisher,
      nowFn: () => new Date((currentMs += 1000)),
    });

    const userA = makeUser('user-a', 'Alice');
    const userB = makeUser('user-b', 'Bob');
    const outsider = makeUser('user-outsider', 'Eve');

    // Outsider blocked on send and history
    await expect(
      service.sendMessage(outsider, 'room-1', {
        content: 'Intrude',
        clientMessageId: 'client-msg-0001',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.ROOM_ACCESS_DENIED });
    await expect(service.listMessages(outsider, 'room-1', { limit: 10 })).rejects.toMatchObject({
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });

    // Send & idempotent retry
    const first = await service.sendMessage(userA, 'room-1', {
      content: 'First persisted message',
      clientMessageId: 'client-idemp-1',
    });
    expect(first.isDuplicate).toBe(false);
    expect(publisher.publishMessageCreated).toHaveBeenCalledTimes(1);
    expect(publisher.clearUserTypingInRoom).toHaveBeenCalledWith('room-1', 'user-a');

    const replay = await service.sendMessage(userA, 'room-1', {
      content: 'First persisted message retry',
      clientMessageId: 'client-idemp-1',
    });
    expect(replay.isDuplicate).toBe(true);
    expect(replay.message.id).toBe(first.message.id);
    expect(replay.message.content).toBe('First persisted message');
    expect(publisher.publishMessageCreated).toHaveBeenCalledTimes(1);

    // Non-author edit & delete rejected
    await expect(
      service.editMessage(userB, 'room-1', first.message.id, { content: 'Tamper' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });
    await expect(service.deleteMessage(userB, 'room-1', first.message.id)).rejects.toMatchObject({
      code: ERROR_CODES.FORBIDDEN,
    });

    // Author edit succeeds and broadcasts
    const edited = await service.editMessage(userA, 'room-1', first.message.id, {
      content: 'Edited content',
    });
    expect(edited.content).toBe('Edited content');
    expect(edited.editedAt).not.toBeNull();
    expect(publisher.publishMessageUpdated).toHaveBeenCalledTimes(1);

    // Soft delete hides content, broadcasts once, blocks edit, and tolerates repeated delete
    const deleted1 = await service.deleteMessage(userA, 'room-1', first.message.id);
    expect(deleted1.deleted).toBe(true);
    expect(deleted1.content).toBeNull();
    expect(deleted1.deletedAt).not.toBeNull();
    expect(publisher.publishMessageDeleted).toHaveBeenCalledTimes(1);

    const deleted2 = await service.deleteMessage(userA, 'room-1', first.message.id);
    expect(deleted2.deleted).toBe(true);
    expect(deleted2.content).toBeNull();
    expect(publisher.publishMessageDeleted).toHaveBeenCalledTimes(1);

    await expect(
      service.editMessage(userA, 'room-1', first.message.id, { content: 'Resurrect' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.CHAT_MESSAGE_DELETED });

    await expect(
      service.editMessage(userA, 'room-1', 'nonexistent-msg', { content: 'Nope' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.CHAT_MESSAGE_NOT_FOUND });

    // Cursor pagination over 3 messages
    const m2 = await service.sendMessage(userB, 'room-1', {
      content: 'Msg 2',
      clientMessageId: 'client-idemp-2',
    });
    const m3 = await service.sendMessage(userA, 'room-1', {
      content: 'Msg 3',
      clientMessageId: 'client-idemp-3',
    });

    const page1 = await service.listMessages(userB, 'room-1', { limit: 2 });
    expect(page1.messages.map((m) => m.id)).toEqual([m3.message.id, m2.message.id]);
    expect(page1.pagination.hasMore).toBe(true);
    expect(page1.pagination.nextCursor).toBeTruthy();

    const page2 = await service.listMessages(userB, 'room-1', {
      limit: 2,
      cursor: decodeChatCursor(page1.pagination.nextCursor!)!,
    });
    expect(page2.messages.map((m) => m.id)).toEqual([first.message.id]);
    expect(page2.pagination.hasMore).toBe(false);
  });

  it('tracks multi-tab presence, typing throttling, eviction, and timer auto-expiry', async () => {
    vi.useFakeTimers();
    let nowMs = 1_000_000;
    const store = new InMemoryChatEphemeralStateStore(() => nowMs);
    const typingBroadcasts: Array<{ roomId: string; typingUsers: RoomTypingUser[] }> = [];

    const service = new ChatPresenceTypingService({
      store,
      logger,
      typingExpiryDelayMs: 5050,
      onTypingChanged: (roomId, typingUsers) => {
        typingBroadcasts.push({ roomId, typingUsers });
      },
    });
    disposables.push(() => service.dispose());

    // User A joins across 2 tabs -> onlineCount stays 1; User B joins -> onlineCount 2
    const p1 = await service.joinRoom('room-1', 'sock-a1', { userId: 'u-a', displayName: 'Alice' });
    expect(p1.presence.onlineCount).toBe(1);
    const p2 = await service.joinRoom('room-1', 'sock-a2', { userId: 'u-a', displayName: 'Alice' });
    expect(p2.presence.onlineCount).toBe(1);
    const p3 = await service.joinRoom('room-1', 'sock-b1', { userId: 'u-b', displayName: 'Bob' });
    expect(p3.presence.onlineCount).toBe(2);

    // Leaving 1 tab of User A preserves online status
    const leftTab1 = await service.leaveRoomSocket('room-1', 'sock-a1', 'u-a');
    expect(leftTab1.presence.onlineCount).toBe(2);

    // Typing start throttles bursts inside 1500ms window and auto-expires after 5050ms
    const t1 = await service.startTyping('room-1', 'sock-a2', {
      userId: 'u-a',
      displayName: 'Alice',
    });
    expect(t1.shouldBroadcast).toBe(true);
    expect(t1.typingUsers).toEqual([{ userId: 'u-a', displayName: 'Alice' }]);

    nowMs += 500;
    const t2 = await service.startTyping('room-1', 'sock-a2', {
      userId: 'u-a',
      displayName: 'Alice',
    });
    expect(t2.shouldBroadcast).toBe(false);

    nowMs += 5100;
    await vi.advanceTimersByTimeAsync(5100);
    expect(typingBroadcasts).toEqual([{ roomId: 'room-1', typingUsers: [] }]);

    // Evicting User B removes both presence and active typing cleanly
    await service.startTyping('room-1', 'sock-b1', { userId: 'u-b', displayName: 'Bob' });
    const evicted = await service.evictUserFromRoom('room-1', 'u-b');
    expect(evicted.presence.onlineCount).toBe(1);
    expect(evicted.presence.users.map((u) => u.userId)).toEqual(['u-a']);
    expect(evicted.typingChanged).toBe(true);
    expect(evicted.typingUsers).toEqual([]);
  });
});
