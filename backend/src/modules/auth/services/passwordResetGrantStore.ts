import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ServiceUnavailableError } from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type {
  ConsumePasswordResetGrantInput,
  ConsumePasswordResetGrantResult,
  IssuePasswordResetGrantInput,
  PasswordResetGrantStore,
} from '../auth.types.js';

export function buildPasswordResetGrantKey(userId: string): string {
  return `voxora:auth:password-reset:grant:${userId}`;
}

export function generatePasswordResetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashPasswordResetToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

const ISSUE_GRANT_LUA = `
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'tokenHash', ARGV[1],
  'expiresAtMs', ARGV[2],
  'createdAtMs', ARGV[3]
)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]))
return 1
`;

const CONSUME_GRANT_LUA = `
local function constantTimeEquals(a, b)
  local lenA = #a
  local lenB = #b
  local diff = 0
  local maxLen = lenA
  if lenB > maxLen then
    maxLen = lenB
  end
  if lenA ~= lenB then
    diff = 1
  end
  for i = 1, maxLen do
    local byteA = i <= lenA and string.byte(a, i) or 0
    local byteB = i <= lenB and string.byte(b, i) or 0
    if byteA ~= byteB then
      diff = diff + 1
    end
  end
  return diff == 0
end

if redis.call('EXISTS', KEYS[1]) == 0 then
  return 'NOT_FOUND'
end

local vals = redis.call('HMGET', KEYS[1], 'tokenHash', 'expiresAtMs')
local storedHash = vals[1]
local expiresAtMs = tonumber(vals[2]) or 0
local nowMs = tonumber(ARGV[2]) or 0

if not storedHash then
  return 'NOT_FOUND'
end

if expiresAtMs <= nowMs then
  redis.call('DEL', KEYS[1])
  return 'EXPIRED'
end

if constantTimeEquals(storedHash, ARGV[1]) then
  redis.call('DEL', KEYS[1])
  return 'CONSUMED'
end

return 'INVALID'
`;

interface StoredGrantRecord {
  tokenHash: string;
  expiresAtMs: number;
  createdAtMs: number;
}

export class InMemoryPasswordResetGrantStore implements PasswordResetGrantStore {
  private readonly grants = new Map<string, StoredGrantRecord>();
  private readonly nowFn: () => number;

  constructor(options?: { nowFn?: () => number }) {
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  public clear(): void {
    this.grants.clear();
  }

  public getSnapshot(userId: string): StoredGrantRecord | null {
    const record = this.grants.get(buildPasswordResetGrantKey(userId));
    return record ? { ...record } : null;
  }

  public async issueGrant(input: IssuePasswordResetGrantInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const expiresAtMs = nowMs + input.ttlSeconds * 1000;
    this.grants.set(buildPasswordResetGrantKey(input.userId), {
      tokenHash: input.tokenHash,
      expiresAtMs,
      createdAtMs: nowMs,
    });
  }

  public async consumeGrant(
    input: ConsumePasswordResetGrantInput,
  ): Promise<ConsumePasswordResetGrantResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const key = buildPasswordResetGrantKey(input.userId);
    const grant = this.grants.get(key);

    if (!grant) {
      return { status: 'not_found' };
    }

    if (grant.expiresAtMs <= nowMs) {
      this.grants.delete(key);
      return { status: 'expired' };
    }

    if (constantTimeStringEqual(grant.tokenHash, input.candidateTokenHash)) {
      this.grants.delete(key);
      return { status: 'consumed' };
    }

    return { status: 'invalid' };
  }

  public async invalidateGrant(userId: string): Promise<void> {
    this.grants.delete(buildPasswordResetGrantKey(userId));
  }
}

export interface RedisPasswordResetGrantClient {
  isReady: boolean;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del(keys: string | string[]): Promise<number>;
}

export interface RedisPasswordResetGrantStoreOptions {
  redisClient: RedisPasswordResetGrantClient | null;
  logger: AppLogger;
  failMode: 'closed' | 'memory_fallback';
  fallbackStore?: PasswordResetGrantStore;
  nowFn?: () => number;
}

export class RedisPasswordResetGrantStore implements PasswordResetGrantStore {
  private readonly redisClient: RedisPasswordResetGrantClient | null;
  private readonly logger: AppLogger;
  private readonly failMode: 'closed' | 'memory_fallback';
  private readonly fallbackStore: PasswordResetGrantStore;
  private readonly nowFn: () => number;

  constructor(options: RedisPasswordResetGrantStoreOptions) {
    this.redisClient = options.redisClient;
    this.logger = options.logger;
    this.failMode = options.failMode;
    this.fallbackStore =
      options.fallbackStore ?? new InMemoryPasswordResetGrantStore({ nowFn: options.nowFn });
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async runWithFailurePolicy<T>(
    operation: string,
    redisAction: (client: RedisPasswordResetGrantClient) => Promise<T>,
    fallbackAction: () => Promise<T>,
  ): Promise<T> {
    if (!this.redisClient || !this.redisClient.isReady) {
      this.logger.error(
        { operation, reason: 'redis_not_ready', failMode: this.failMode },
        'Redis password-reset grant store unavailable',
      );
      if (this.failMode === 'memory_fallback') {
        return fallbackAction();
      }
      throw new ServiceUnavailableError('Password reset service is temporarily unavailable');
    }

    try {
      return await redisAction(this.redisClient);
    } catch (error) {
      this.logger.error(
        { operation, reason: 'redis_command_error', failMode: this.failMode, err: error },
        'Redis password-reset grant store operation failed',
      );
      if (this.failMode === 'memory_fallback') {
        return fallbackAction();
      }
      throw new ServiceUnavailableError('Password reset service is temporarily unavailable');
    }
  }

  public async issueGrant(input: IssuePasswordResetGrantInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const ttlMs = input.ttlSeconds * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const key = buildPasswordResetGrantKey(input.userId);

    await this.runWithFailurePolicy(
      'issue_password_reset_grant',
      async (client) => {
        await client.eval(ISSUE_GRANT_LUA, {
          keys: [key],
          arguments: [input.tokenHash, String(expiresAtMs), String(nowMs), String(ttlMs)],
        });
      },
      () => this.fallbackStore.issueGrant({ ...input, nowMs }),
    );
  }

  public async consumeGrant(
    input: ConsumePasswordResetGrantInput,
  ): Promise<ConsumePasswordResetGrantResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const key = buildPasswordResetGrantKey(input.userId);

    return this.runWithFailurePolicy(
      'consume_password_reset_grant',
      async (client) => {
        const reply = await client.eval(CONSUME_GRANT_LUA, {
          keys: [key],
          arguments: [input.candidateTokenHash, String(nowMs)],
        });

        switch (String(reply)) {
          case 'CONSUMED':
            return { status: 'consumed' };
          case 'NOT_FOUND':
            return { status: 'not_found' };
          case 'EXPIRED':
            return { status: 'expired' };
          case 'INVALID':
            return { status: 'invalid' };
          default:
            throw new Error(`Unexpected consume_password_reset_grant reply: ${String(reply)}`);
        }
      },
      () => this.fallbackStore.consumeGrant({ ...input, nowMs }),
    );
  }

  public async invalidateGrant(userId: string): Promise<void> {
    const key = buildPasswordResetGrantKey(userId);

    await this.runWithFailurePolicy(
      'invalidate_password_reset_grant',
      async (client) => {
        await client.del(key);
      },
      () => this.fallbackStore.invalidateGrant(userId),
    );
  }
}
