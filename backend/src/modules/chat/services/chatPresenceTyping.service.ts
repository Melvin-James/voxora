import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type {
  ChatEphemeralStateStore,
  RoomPresenceSnapshot,
  RoomPresenceUser,
  RoomTypingUser,
} from '../chat.types.js';
import { TYPING_EXPIRY_MS } from '../stores/redisChatEphemeral.store.js';

export interface ChatPresenceTypingServiceDeps {
  store: ChatEphemeralStateStore;
  logger: AppLogger;
  onTypingChanged?: (roomId: string, typingUsers: RoomTypingUser[]) => Promise<void> | void;
  typingExpiryDelayMs?: number;
}

/**
 * Coordinates multi-tab room presence and auto-expiring typing state.
 */
export class ChatPresenceTypingService {
  private readonly store: ChatEphemeralStateStore;
  private readonly logger: AppLogger;
  private readonly onTypingChanged?: (
    roomId: string,
    typingUsers: RoomTypingUser[],
  ) => Promise<void> | void;
  private readonly typingExpiryDelayMs: number;
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(deps: ChatPresenceTypingServiceDeps) {
    this.store = deps.store;
    this.logger = deps.logger;
    this.onTypingChanged = deps.onTypingChanged;
    this.typingExpiryDelayMs = deps.typingExpiryDelayMs ?? TYPING_EXPIRY_MS + 50;
  }

  private buildTimerKey(roomId: string, userId: string, socketId: string): string {
    return `${roomId}:${userId}:${socketId}`;
  }

  private clearTimer(key: string): void {
    const existing = this.typingTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.typingTimers.delete(key);
    }
  }

  private clearUserTimersInRoom(roomId: string, userId: string): void {
    const prefix = `${roomId}:${userId}:`;
    for (const [key, timer] of this.typingTimers.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.typingTimers.delete(key);
      }
    }
  }

  public async joinRoom(
    roomId: string,
    socketId: string,
    user: RoomPresenceUser,
  ): Promise<{ presence: RoomPresenceSnapshot; typingUsers: RoomTypingUser[] }> {
    const [presence, typingUsers] = await Promise.all([
      this.store.addPresenceSocket(roomId, socketId, user),
      this.store.getTypingUsers(roomId),
    ]);
    return { presence, typingUsers };
  }

  public async leaveRoomSocket(
    roomId: string,
    socketId: string,
    userId: string,
  ): Promise<{
    presence: RoomPresenceSnapshot;
    typingChanged: boolean;
    typingUsers: RoomTypingUser[];
  }> {
    this.clearTimer(this.buildTimerKey(roomId, userId, socketId));

    const [presence, typingOutcome] = await Promise.all([
      this.store.removePresenceSocket(roomId, socketId),
      this.store.markTypingStopped(roomId, userId, socketId),
    ]);

    return {
      presence,
      typingChanged: typingOutcome.changed,
      typingUsers: typingOutcome.typingUsers,
    };
  }

  public async evictUserFromRoom(
    roomId: string,
    userId: string,
  ): Promise<{
    presence: RoomPresenceSnapshot;
    typingChanged: boolean;
    typingUsers: RoomTypingUser[];
  }> {
    this.clearUserTimersInRoom(roomId, userId);

    const [presence, typingOutcome] = await Promise.all([
      this.store.removePresenceUserFromRoom(roomId, userId),
      this.store.markTypingStopped(roomId, userId),
    ]);

    return {
      presence,
      typingChanged: typingOutcome.changed,
      typingUsers: typingOutcome.typingUsers,
    };
  }

  public async startTyping(
    roomId: string,
    socketId: string,
    user: RoomTypingUser,
  ): Promise<{ shouldBroadcast: boolean; typingUsers: RoomTypingUser[] }> {
    const timerKey = this.buildTimerKey(roomId, user.userId, socketId);
    this.clearTimer(timerKey);

    const outcome = await this.store.markTypingStarted(roomId, socketId, user);

    const timer = setTimeout(() => {
      this.typingTimers.delete(timerKey);
      void this.handleTypingTimeout(roomId, user.userId, socketId);
    }, this.typingExpiryDelayMs);
    timer.unref();
    this.typingTimers.set(timerKey, timer);

    return outcome;
  }

  private async handleTypingTimeout(
    roomId: string,
    userId: string,
    socketId: string,
  ): Promise<void> {
    try {
      const outcome = await this.store.markTypingStopped(roomId, userId, socketId);
      if (outcome.changed) {
        await this.onTypingChanged?.(roomId, outcome.typingUsers);
      }
    } catch (error) {
      this.logger.warn(
        { roomId, userId, socketId, err: error },
        'Failed to expire stale typing indicator cleanly',
      );
    }
  }

  public async stopTyping(
    roomId: string,
    userId: string,
    socketId?: string,
  ): Promise<{ changed: boolean; typingUsers: RoomTypingUser[] }> {
    if (socketId) {
      this.clearTimer(this.buildTimerKey(roomId, userId, socketId));
    } else {
      this.clearUserTimersInRoom(roomId, userId);
    }

    return this.store.markTypingStopped(roomId, userId, socketId);
  }

  public dispose(): void {
    for (const timer of this.typingTimers.values()) {
      clearTimeout(timer);
    }
    this.typingTimers.clear();
  }
}
