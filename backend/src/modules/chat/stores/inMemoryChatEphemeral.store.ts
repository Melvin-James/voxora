import type {
  ChatEphemeralStateStore,
  RoomPresenceSnapshot,
  RoomPresenceUser,
  RoomTypingUser,
  TypingStartOutcome,
} from '../chat.types.js';
import { TYPING_EXPIRY_MS, TYPING_THROTTLE_MS } from './redisChatEphemeral.store.js';

interface TypingEntry {
  userId: string;
  displayName: string;
  expiresAtMs: number;
  lastBroadcastAtMs: number;
}

function sortUniqueUsers<T extends { userId: string; displayName: string }>(
  items: Iterable<T>,
): Array<{ userId: string; displayName: string }> {
  const unique = new Map<string, { userId: string; displayName: string }>();
  for (const item of items) {
    unique.set(item.userId, { userId: item.userId, displayName: item.displayName });
  }
  return Array.from(unique.values()).sort((a, b) => {
    const cmp = a.displayName.localeCompare(b.displayName);
    return cmp !== 0 ? cmp : a.userId.localeCompare(b.userId);
  });
}

export class InMemoryChatEphemeralStateStore implements ChatEphemeralStateStore {
  private readonly presenceByRoom = new Map<string, Map<string, RoomPresenceUser>>();
  private readonly typingByRoom = new Map<string, Map<string, TypingEntry>>();

  constructor(private readonly nowMsFn: () => number = () => Date.now()) {}

  private pruneExpiredTyping(roomId: string): {
    roomTyping: Map<string, TypingEntry>;
    prunedAny: boolean;
  } {
    const nowMs = this.nowMsFn();
    let roomTyping = this.typingByRoom.get(roomId);
    if (!roomTyping) {
      roomTyping = new Map();
      this.typingByRoom.set(roomId, roomTyping);
      return { roomTyping, prunedAny: false };
    }

    let prunedAny = false;
    for (const [memberKey, entry] of roomTyping.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        roomTyping.delete(memberKey);
        prunedAny = true;
      }
    }

    if (roomTyping.size === 0) {
      this.typingByRoom.delete(roomId);
    }

    return { roomTyping, prunedAny };
  }

  public async addPresenceSocket(
    roomId: string,
    socketId: string,
    user: RoomPresenceUser,
  ): Promise<RoomPresenceSnapshot> {
    let roomPresence = this.presenceByRoom.get(roomId);
    if (!roomPresence) {
      roomPresence = new Map();
      this.presenceByRoom.set(roomId, roomPresence);
    }
    roomPresence.set(socketId, { userId: user.userId, displayName: user.displayName });
    const users = sortUniqueUsers(roomPresence.values());
    return { roomId, onlineCount: users.length, users };
  }

  public async removePresenceSocket(
    roomId: string,
    socketId: string,
  ): Promise<RoomPresenceSnapshot> {
    const roomPresence = this.presenceByRoom.get(roomId);
    if (!roomPresence) {
      return { roomId, onlineCount: 0, users: [] };
    }
    roomPresence.delete(socketId);
    if (roomPresence.size === 0) {
      this.presenceByRoom.delete(roomId);
      return { roomId, onlineCount: 0, users: [] };
    }
    const users = sortUniqueUsers(roomPresence.values());
    return { roomId, onlineCount: users.length, users };
  }

  public async removePresenceUserFromRoom(
    roomId: string,
    userId: string,
  ): Promise<RoomPresenceSnapshot> {
    const roomPresence = this.presenceByRoom.get(roomId);
    if (!roomPresence) {
      return { roomId, onlineCount: 0, users: [] };
    }
    for (const [socketId, member] of roomPresence.entries()) {
      if (member.userId === userId) {
        roomPresence.delete(socketId);
      }
    }
    if (roomPresence.size === 0) {
      this.presenceByRoom.delete(roomId);
      return { roomId, onlineCount: 0, users: [] };
    }
    const users = sortUniqueUsers(roomPresence.values());
    return { roomId, onlineCount: users.length, users };
  }

  public async getRoomPresence(roomId: string): Promise<RoomPresenceSnapshot> {
    const roomPresence = this.presenceByRoom.get(roomId);
    if (!roomPresence) {
      return { roomId, onlineCount: 0, users: [] };
    }
    const users = sortUniqueUsers(roomPresence.values());
    return { roomId, onlineCount: users.length, users };
  }

  public async markTypingStarted(
    roomId: string,
    socketId: string,
    user: RoomTypingUser,
  ): Promise<TypingStartOutcome> {
    const nowMs = this.nowMsFn();
    const { roomTyping } = this.pruneExpiredTyping(roomId);
    if (!this.typingByRoom.has(roomId)) {
      this.typingByRoom.set(roomId, roomTyping);
    }

    const memberKey = `${user.userId}:${socketId}`;
    const existing = roomTyping.get(memberKey);

    let shouldBroadcast = true;
    let lastBroadcastAtMs = nowMs;
    if (existing && nowMs - existing.lastBroadcastAtMs < TYPING_THROTTLE_MS) {
      shouldBroadcast = false;
      lastBroadcastAtMs = existing.lastBroadcastAtMs;
    }

    roomTyping.set(memberKey, {
      userId: user.userId,
      displayName: user.displayName,
      expiresAtMs: nowMs + TYPING_EXPIRY_MS,
      lastBroadcastAtMs,
    });

    return {
      shouldBroadcast,
      typingUsers: sortUniqueUsers(roomTyping.values()),
    };
  }

  public async markTypingStopped(
    roomId: string,
    userId: string,
    socketId?: string,
  ): Promise<{ changed: boolean; typingUsers: RoomTypingUser[] }> {
    const { roomTyping, prunedAny } = this.pruneExpiredTyping(roomId);
    let changed = prunedAny;

    if (socketId) {
      if (roomTyping.delete(`${userId}:${socketId}`)) {
        changed = true;
      }
    } else {
      const prefix = `${userId}:`;
      for (const memberKey of roomTyping.keys()) {
        if (memberKey.startsWith(prefix)) {
          roomTyping.delete(memberKey);
          changed = true;
        }
      }
    }

    if (roomTyping.size === 0) {
      this.typingByRoom.delete(roomId);
      return { changed, typingUsers: [] };
    }

    return {
      changed,
      typingUsers: sortUniqueUsers(roomTyping.values()),
    };
  }

  public async getTypingUsers(roomId: string): Promise<RoomTypingUser[]> {
    const { roomTyping } = this.pruneExpiredTyping(roomId);
    return sortUniqueUsers(roomTyping.values());
  }

  public clear(): void {
    this.presenceByRoom.clear();
    this.typingByRoom.clear();
  }
}
