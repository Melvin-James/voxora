import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createRedisClient,
  disconnectRedis,
  type VoxoraRedisClient,
} from '../../src/database/redis/redisClient.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  buildRoomPresenceKey,
  buildRoomTypingExpKey,
  buildRoomTypingUsersKey,
  RedisChatEphemeralStateStore,
  TYPING_EXPIRY_MS,
  TYPING_THROTTLE_MS,
} from '../../src/modules/chat/stores/redisChatEphemeral.store.js';

const REDIS_TEST_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('RedisChatEphemeralStateStore Real Redis Lua Integration Tests', () => {
  const logger = createLogger({ appName: 'voxora-redis-chat-int', level: 'silent' });
  let client: VoxoraRedisClient;
  let nowMs = 1_767_250_000_000;
  let store: RedisChatEphemeralStateStore;
  const createdKeys = new Set<string>();

  function newRoomId(): string {
    const id = `test-chat-room-${randomUUID()}`;
    createdKeys.add(buildRoomPresenceKey(id));
    createdKeys.add(buildRoomTypingExpKey(id));
    createdKeys.add(buildRoomTypingUsersKey(id));
    return id;
  }

  beforeAll(async () => {
    client = createRedisClient(REDIS_TEST_URL, logger);
    try {
      await client.connect();
    } catch (error) {
      throw new Error(
        `Real Redis integration tests require a running Redis server at ${REDIS_TEST_URL}. Cause: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    store = new RedisChatEphemeralStateStore(client, () => nowMs);
  });

  afterEach(async () => {
    if (createdKeys.size > 0 && client.isOpen) {
      await client.del(Array.from(createdKeys));
      createdKeys.clear();
    }
  });

  afterAll(async () => {
    await disconnectRedis(client, logger);
  });

  it('tracks multi-tab room presence with bounded TTL and cleans up Redis keys on leave/eviction', async () => {
    const roomId = newRoomId();
    const presenceKey = buildRoomPresenceKey(roomId);

    const p1 = await store.addPresenceSocket(roomId, 's1', {
      userId: 'u1',
      displayName: 'Alice',
    });
    expect(p1.onlineCount).toBe(1);
    expect(await client.ttl(presenceKey)).toBeGreaterThan(0);

    const p2 = await store.addPresenceSocket(roomId, 's2', {
      userId: 'u1',
      displayName: 'Alice',
    });
    expect(p2.onlineCount).toBe(1);

    await store.addPresenceSocket(roomId, 's3', { userId: 'u2', displayName: 'Bob' });

    // Removing one tab of Alice preserves Alice's online presence
    const afterTab1 = await store.removePresenceSocket(roomId, 's1');
    expect(afterTab1.onlineCount).toBe(2);

    // Evicting Alice removes remaining socket s2 atomically via Lua without removing Bob
    const afterEvict = await store.removePresenceUserFromRoom(roomId, 'u1');
    expect(afterEvict.onlineCount).toBe(1);
    expect(afterEvict.users).toEqual([{ userId: 'u2', displayName: 'Bob' }]);

    // Removing final socket deletes key cleanly from Redis
    const afterBob = await store.removePresenceSocket(roomId, 's3');
    expect(afterBob.onlineCount).toBe(0);
    expect(await client.exists(presenceKey)).toBe(0);
  });

  it('throttles typing broadcasts, expires stale entries atomically via ZSET Lua, and cleans up empty keys', async () => {
    const roomId = newRoomId();
    const expKey = buildRoomTypingExpKey(roomId);
    const usersKey = buildRoomTypingUsersKey(roomId);

    const start1 = await store.markTypingStarted(roomId, 's1', {
      userId: 'u1',
      displayName: 'Alice',
    });
    expect(start1.shouldBroadcast).toBe(true);
    expect(start1.typingUsers).toEqual([{ userId: 'u1', displayName: 'Alice' }]);
    expect(await client.pTTL(expKey)).toBeGreaterThan(0);

    // Within throttle window -> extended TTL without re-broadcast
    nowMs += TYPING_THROTTLE_MS - 400;
    const throttled = await store.markTypingStarted(roomId, 's1', {
      userId: 'u1',
      displayName: 'Alice',
    });
    expect(throttled.shouldBroadcast).toBe(false);

    // Past throttle window -> allowed to broadcast again
    nowMs += TYPING_THROTTLE_MS + 100;
    const unthrottled = await store.markTypingStarted(roomId, 's1', {
      userId: 'u1',
      displayName: 'Alice',
    });
    expect(unthrottled.shouldBroadcast).toBe(true);

    // Advance past TYPING_EXPIRY_MS -> markTypingStopped detects pruned expiry as changed=true and clears keys
    nowMs += TYPING_EXPIRY_MS + 100;
    const expiredStop = await store.markTypingStopped(roomId, 'u1', 's1');
    expect(expiredStop.changed).toBe(true);
    expect(expiredStop.typingUsers).toEqual([]);
    expect(await client.exists([expKey, usersKey])).toBe(0);

    // Calling again on already-cleaned state reports changed=false
    const idleStop = await store.markTypingStopped(roomId, 'u1', 's1');
    expect(idleStop.changed).toBe(false);

    // Explicit stop deletes user typing across sockets cleanly
    await store.markTypingStarted(roomId, 's1', { userId: 'u1', displayName: 'Alice' });
    await store.markTypingStarted(roomId, 's2', { userId: 'u1', displayName: 'Alice' });
    const stopped = await store.markTypingStopped(roomId, 'u1');
    expect(stopped.changed).toBe(true);
    expect(stopped.typingUsers).toEqual([]);
    expect(await client.exists([expKey, usersKey])).toBe(0);
  });
});
