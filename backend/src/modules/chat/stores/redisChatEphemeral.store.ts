import type { VoxoraRedisClient } from '../../../database/redis/redisClient.js';
import type {
  ChatEphemeralStateStore,
  RoomPresenceSnapshot,
  RoomPresenceUser,
  RoomTypingUser,
  TypingStartOutcome,
} from '../chat.types.js';

export const PRESENCE_KEY_TTL_SECONDS = 3600;
export const TYPING_EXPIRY_MS = 5000;
export const TYPING_THROTTLE_MS = 1500;
export const TYPING_SAFETY_KEY_TTL_MS = 10000;

export function buildRoomPresenceKey(roomId: string): string {
  return `voxora:room:{${roomId}}:presence:sockets`;
}

export function buildRoomTypingExpKey(roomId: string): string {
  return `voxora:room:{${roomId}}:typing:exp`;
}

export function buildRoomTypingUsersKey(roomId: string): string {
  return `voxora:room:{${roomId}}:typing:users`;
}

const REMOVE_PRESENCE_USER_LUA = `
local all = redis.call('HGETALL', KEYS[1])
local userIdPrefix = ARGV[1]
for i = 1, #all, 2 do
  local field = all[i]
  local raw = all[i + 1]
  local parsedOk, decoded = pcall(cjson.decode, raw)
  if parsedOk and type(decoded) == 'table' and decoded.userId == userIdPrefix then
    redis.call('HDEL', KEYS[1], field)
  end
end
if redis.call('HLEN', KEYS[1]) == 0 then
  redis.call('DEL', KEYS[1])
  return {}
end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
return redis.call('HGETALL', KEYS[1])
`;

const MARK_TYPING_START_LUA = `
local expKey = KEYS[1]
local usersKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local expiryMs = tonumber(ARGV[2])
local throttleMs = tonumber(ARGV[3])
local safetyTtlMs = tonumber(ARGV[4])
local member = ARGV[5]
local userId = ARGV[6]
local displayName = ARGV[7]

local expired = redis.call('ZRANGEBYSCORE', expKey, '-inf', nowMs)
for _, memberKey in ipairs(expired) do
  redis.call('ZREM', expKey, memberKey)
  redis.call('HDEL', usersKey, memberKey)
end

local existingRaw = redis.call('HGET', usersKey, member)
local shouldBroadcast = 1
local lastBroadcast = nowMs
if existingRaw then
  local parsedOk, decoded = pcall(cjson.decode, existingRaw)
  if parsedOk and type(decoded) == 'table' and type(decoded.lastBroadcastAtMs) == 'number' then
    if (nowMs - decoded.lastBroadcastAtMs) < throttleMs then
      shouldBroadcast = 0
      lastBroadcast = decoded.lastBroadcastAtMs
    end
  end
end

redis.call('ZADD', expKey, nowMs + expiryMs, member)
redis.call('HSET', usersKey, member, cjson.encode({
  userId = userId,
  displayName = displayName,
  lastBroadcastAtMs = lastBroadcast
}))
redis.call('PEXPIRE', expKey, safetyTtlMs)
redis.call('PEXPIRE', usersKey, safetyTtlMs)

return { shouldBroadcast, redis.call('HGETALL', usersKey) }
`;

const MARK_TYPING_STOP_LUA = `
local expKey = KEYS[1]
local usersKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local safetyTtlMs = tonumber(ARGV[2])
local targetMember = ARGV[3]
local targetUserId = ARGV[4]

local changed = 0
local expired = redis.call('ZRANGEBYSCORE', expKey, '-inf', nowMs)
for _, memberKey in ipairs(expired) do
  redis.call('ZREM', expKey, memberKey)
  redis.call('HDEL', usersKey, memberKey)
  changed = 1
end
if targetMember ~= '' then
  local removed = redis.call('ZREM', expKey, targetMember)
  redis.call('HDEL', usersKey, targetMember)
  if removed > 0 then
    changed = 1
  end
elseif targetUserId ~= '' then
  local prefix = targetUserId .. ':'
  local all = redis.call('HGETALL', usersKey)
  for i = 1, #all, 2 do
    local key = all[i]
    if string.sub(key, 1, #prefix) == prefix then
      redis.call('ZREM', expKey, key)
      redis.call('HDEL', usersKey, key)
      changed = 1
    end
  end
end

if redis.call('ZCARD', expKey) == 0 then
  redis.call('DEL', expKey, usersKey)
  return { changed, {} }
end

redis.call('PEXPIRE', expKey, safetyTtlMs)
redis.call('PEXPIRE', usersKey, safetyTtlMs)
return { changed, redis.call('HGETALL', usersKey) }
`;

const GET_TYPING_USERS_LUA = `
local expKey = KEYS[1]
local usersKey = KEYS[2]
local nowMs = tonumber(ARGV[1])

local expired = redis.call('ZRANGEBYSCORE', expKey, '-inf', nowMs)
for _, memberKey in ipairs(expired) do
  redis.call('ZREM', expKey, memberKey)
  redis.call('HDEL', usersKey, memberKey)
end

if redis.call('ZCARD', expKey) == 0 then
  redis.call('DEL', expKey, usersKey)
  return {}
end

return redis.call('HGETALL', usersKey)
`;

function parsePresenceUsersFromValues(values: Iterable<string>): RoomPresenceUser[] {
  const byUserId = new Map<string, RoomPresenceUser>();
  for (const raw of values) {
    try {
      const parsed = JSON.parse(raw) as { userId?: unknown; displayName?: unknown };
      if (
        typeof parsed.userId === 'string' &&
        parsed.userId.length > 0 &&
        typeof parsed.displayName === 'string' &&
        parsed.displayName.length > 0
      ) {
        byUserId.set(parsed.userId, {
          userId: parsed.userId,
          displayName: parsed.displayName,
        });
      }
    } catch {
      // Ignore malformed presence entries defensively.
    }
  }

  return Array.from(byUserId.values()).sort((a, b) => {
    const nameCompare = a.displayName.localeCompare(b.displayName);
    return nameCompare !== 0 ? nameCompare : a.userId.localeCompare(b.userId);
  });
}

function parseUsersFromHGetAllArray(flatArray: unknown): RoomTypingUser[] {
  if (!Array.isArray(flatArray)) {
    return [];
  }

  const values: string[] = [];
  for (let i = 1; i < flatArray.length; i += 2) {
    const val = flatArray[i];
    if (typeof val === 'string') {
      values.push(val);
    }
  }
  return parsePresenceUsersFromValues(values);
}

export class RedisChatEphemeralStateStore implements ChatEphemeralStateStore {
  constructor(
    private readonly redisClient: VoxoraRedisClient | null,
    private readonly nowMsFn: () => number = () => Date.now(),
  ) {}

  private requireClient(): VoxoraRedisClient {
    if (!this.redisClient || !this.redisClient.isReady) {
      throw new Error('Redis client is not available for ephemeral chat state');
    }
    return this.redisClient;
  }

  public async addPresenceSocket(
    roomId: string,
    socketId: string,
    user: RoomPresenceUser,
  ): Promise<RoomPresenceSnapshot> {
    const client = this.requireClient();
    const key = buildRoomPresenceKey(roomId);
    const payload = JSON.stringify({ userId: user.userId, displayName: user.displayName });

    await client.multi().hSet(key, socketId, payload).expire(key, PRESENCE_KEY_TTL_SECONDS).exec();

    return this.getRoomPresence(roomId);
  }

  public async removePresenceSocket(
    roomId: string,
    socketId: string,
  ): Promise<RoomPresenceSnapshot> {
    const client = this.requireClient();
    const key = buildRoomPresenceKey(roomId);
    await client.hDel(key, socketId);
    const remainingCount = await client.hLen(key);
    if (remainingCount === 0) {
      await client.del(key);
      return { roomId, onlineCount: 0, users: [] };
    }
    await client.expire(key, PRESENCE_KEY_TTL_SECONDS);
    return this.getRoomPresence(roomId);
  }

  public async removePresenceUserFromRoom(
    roomId: string,
    userId: string,
  ): Promise<RoomPresenceSnapshot> {
    const client = this.requireClient();
    const key = buildRoomPresenceKey(roomId);
    const result = await client.eval(REMOVE_PRESENCE_USER_LUA, {
      keys: [key],
      arguments: [userId, String(PRESENCE_KEY_TTL_SECONDS)],
    });
    const users = parseUsersFromHGetAllArray(result);
    return {
      roomId,
      onlineCount: users.length,
      users,
    };
  }

  public async getRoomPresence(roomId: string): Promise<RoomPresenceSnapshot> {
    const client = this.requireClient();
    const rawMap = await client.hGetAll(buildRoomPresenceKey(roomId));
    const users = parsePresenceUsersFromValues(Object.values(rawMap));
    return {
      roomId,
      onlineCount: users.length,
      users,
    };
  }

  public async markTypingStarted(
    roomId: string,
    socketId: string,
    user: RoomTypingUser,
  ): Promise<TypingStartOutcome> {
    const client = this.requireClient();
    const nowMs = this.nowMsFn();
    const member = `${user.userId}:${socketId}`;

    const raw = await client.eval(MARK_TYPING_START_LUA, {
      keys: [buildRoomTypingExpKey(roomId), buildRoomTypingUsersKey(roomId)],
      arguments: [
        String(nowMs),
        String(TYPING_EXPIRY_MS),
        String(TYPING_THROTTLE_MS),
        String(TYPING_SAFETY_KEY_TTL_MS),
        member,
        user.userId,
        user.displayName,
      ],
    });

    const tuple = Array.isArray(raw) ? raw : [];
    const shouldBroadcast = Number(tuple[0]) === 1;
    const typingUsers = parseUsersFromHGetAllArray(tuple[1]);

    return {
      shouldBroadcast,
      typingUsers,
    };
  }

  public async markTypingStopped(
    roomId: string,
    userId: string,
    socketId?: string,
  ): Promise<{ changed: boolean; typingUsers: RoomTypingUser[] }> {
    const client = this.requireClient();
    const nowMs = this.nowMsFn();
    const targetMember = socketId ? `${userId}:${socketId}` : '';

    const raw = await client.eval(MARK_TYPING_STOP_LUA, {
      keys: [buildRoomTypingExpKey(roomId), buildRoomTypingUsersKey(roomId)],
      arguments: [String(nowMs), String(TYPING_SAFETY_KEY_TTL_MS), targetMember, userId],
    });

    const tuple = Array.isArray(raw) ? raw : [];
    const changed = Number(tuple[0]) === 1;
    const typingUsers = parseUsersFromHGetAllArray(tuple[1]);

    return {
      changed,
      typingUsers,
    };
  }

  public async getTypingUsers(roomId: string): Promise<RoomTypingUser[]> {
    const client = this.requireClient();
    const nowMs = this.nowMsFn();
    const raw = await client.eval(GET_TYPING_USERS_LUA, {
      keys: [buildRoomTypingExpKey(roomId), buildRoomTypingUsersKey(roomId)],
      arguments: [String(nowMs)],
    });

    return parseUsersFromHGetAllArray(raw);
  }
}
