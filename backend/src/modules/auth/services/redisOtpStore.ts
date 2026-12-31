import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ServiceUnavailableError, TooManyRequestsError } from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type {
  AssertResendEligibleInput,
  IssueInitialOtpInput,
  IssuedOtpResult,
  OtpChallengeSnapshot,
  OtpPurpose,
  OtpResendMetaSnapshot,
  OtpStore,
  ReplaceOtpForResendInput,
  ReplacedOtpResult,
  RestoreReplacedOtpInput,
  VerifyOtpChallengeInput,
  VerifyOtpChallengeResult,
} from '../auth.types.js';
import { buildOtpChallengeKey, buildOtpMetaKey, InMemoryOtpStore } from './inMemoryOtpStore.js';

export const OTP_REDIS_KEY_PREFIX = 'voxora:auth:otp';

const SET_CHALLENGE_LUA = `
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'otpHash', ARGV[1],
  'purpose', ARGV[2],
  'attempts', '0',
  'maxAttempts', ARGV[3],
  'expiresAtMs', ARGV[4],
  'createdAtMs', ARGV[5],
  'challengeId', ARGV[6]
)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[7]))
return 1
`;

const SET_META_LUA = `
redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'purpose', ARGV[1],
  'lastSentAtMs', ARGV[2],
  'resendCount', ARGV[3],
  'maxResends', ARGV[4],
  'expiresAtMs', ARGV[5],
  'metaNonce', ARGV[6]
)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[7]))
return 1
`;

const CLAIM_RESEND_SLOT_LUA = `
local nowMs = tonumber(ARGV[2])
local cooldownMs = tonumber(ARGV[3])
local maxResends = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])
local newMetaNonce = ARGV[6]
local newExpiresAtMs = tonumber(ARGV[7])
local initialResendCount = tonumber(ARGV[8]) or 1

local hasPrev = 0
local prevPurpose = ''
local prevLastSentAtMs = ''
local prevResendCount = ''
local prevMaxResends = ''
local prevExpiresAtMs = ''
local prevNonce = ''
local nextResendCount = initialResendCount

if redis.call('EXISTS', KEYS[1]) == 1 then
  local vals = redis.call('HMGET', KEYS[1], 'purpose', 'lastSentAtMs', 'resendCount', 'maxResends', 'expiresAtMs', 'metaNonce')
  local storedPurpose = vals[1]
  local storedLastSentAtMs = tonumber(vals[2])
  local storedResendCount = tonumber(vals[3])
  local storedMaxResends = tonumber(vals[4]) or maxResends
  local storedExpiresAtMs = tonumber(vals[5])
  local storedNonce = vals[6] or ''

  if storedPurpose == ARGV[1] and storedExpiresAtMs and storedExpiresAtMs > nowMs then
    hasPrev = 1
    prevPurpose = storedPurpose
    prevLastSentAtMs = tostring(storedLastSentAtMs or 0)
    prevResendCount = tostring(storedResendCount or 0)
    prevMaxResends = tostring(storedMaxResends)
    prevExpiresAtMs = tostring(storedExpiresAtMs)
    prevNonce = storedNonce

    if storedResendCount and storedResendCount >= storedMaxResends then
      local remainingSec = math.max(1, math.ceil((storedExpiresAtMs - nowMs) / 1000))
      return { 'LIMIT_EXCEEDED', tostring(remainingSec) }
    end

    if storedLastSentAtMs and (nowMs - storedLastSentAtMs) < cooldownMs then
      local retrySec = math.max(1, math.ceil((cooldownMs - (nowMs - storedLastSentAtMs)) / 1000))
      return { 'COOLDOWN', tostring(retrySec) }
    end

    nextResendCount = (storedResendCount or 0) + 1
  end
end

redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'purpose', ARGV[1],
  'lastSentAtMs', tostring(nowMs),
  'resendCount', tostring(nextResendCount),
  'maxResends', tostring(maxResends),
  'expiresAtMs', tostring(newExpiresAtMs),
  'metaNonce', newMetaNonce
)
redis.call('PEXPIRE', KEYS[1], ttlMs)

return {
  'ALLOWED',
  tostring(hasPrev),
  prevPurpose,
  prevLastSentAtMs,
  prevResendCount,
  prevMaxResends,
  prevExpiresAtMs,
  prevNonce
}
`;

const REPLACE_CHALLENGE_LUA = `
local nowMs = tonumber(ARGV[5])
local ttlMs = tonumber(ARGV[7])

local hasPrev = 0
local prevOtpHash = ''
local prevPurpose = ''
local prevAttempts = ''
local prevMaxAttempts = ''
local prevExpiresAtMs = ''
local prevCreatedAtMs = ''
local prevChallengeId = ''

if redis.call('EXISTS', KEYS[1]) == 1 then
  local vals = redis.call('HMGET', KEYS[1], 'otpHash', 'purpose', 'attempts', 'maxAttempts', 'expiresAtMs', 'createdAtMs', 'challengeId')
  local storedExp = tonumber(vals[5])
  if vals[1] and vals[2] == ARGV[2] and storedExp and storedExp > nowMs then
    hasPrev = 1
    prevOtpHash = vals[1]
    prevPurpose = vals[2]
    prevAttempts = vals[3] or '0'
    prevMaxAttempts = vals[4] or ARGV[3]
    prevExpiresAtMs = vals[5]
    prevCreatedAtMs = vals[6] or ARGV[5]
    prevChallengeId = vals[7] or ''
  end
end

redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'otpHash', ARGV[1],
  'purpose', ARGV[2],
  'attempts', '0',
  'maxAttempts', ARGV[3],
  'expiresAtMs', ARGV[4],
  'createdAtMs', ARGV[5],
  'challengeId', ARGV[6]
)
redis.call('PEXPIRE', KEYS[1], ttlMs)

return {
  tostring(hasPrev),
  prevOtpHash,
  prevPurpose,
  prevAttempts,
  prevMaxAttempts,
  prevExpiresAtMs,
  prevCreatedAtMs,
  prevChallengeId
}
`;

const RESTORE_CHALLENGE_CAS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end

local currentChallengeId = redis.call('HGET', KEYS[1], 'challengeId')
if currentChallengeId ~= ARGV[1] then
  return 0
end

local hasPrev = tonumber(ARGV[2]) or 0
if hasPrev ~= 1 then
  redis.call('DEL', KEYS[1])
  return 1
end

local prevExpiresAtMs = tonumber(ARGV[7]) or 0
local nowMs = tonumber(ARGV[10]) or 0
local remainingMs = prevExpiresAtMs - nowMs
if remainingMs <= 0 then
  redis.call('DEL', KEYS[1])
  return 1
end

redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'otpHash', ARGV[3],
  'purpose', ARGV[4],
  'attempts', ARGV[5],
  'maxAttempts', ARGV[6],
  'expiresAtMs', ARGV[7],
  'createdAtMs', ARGV[8],
  'challengeId', ARGV[9]
)
redis.call('PEXPIRE', KEYS[1], remainingMs)
return 1
`;

const RESTORE_META_CAS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end

local currentNonce = redis.call('HGET', KEYS[1], 'metaNonce')
if currentNonce ~= ARGV[1] then
  return 0
end

local hasPrev = tonumber(ARGV[2]) or 0
if hasPrev ~= 1 then
  redis.call('DEL', KEYS[1])
  return 1
end

local prevExpiresAtMs = tonumber(ARGV[7]) or 0
local nowMs = tonumber(ARGV[9]) or 0
local remainingMs = prevExpiresAtMs - nowMs
if remainingMs <= 0 then
  redis.call('DEL', KEYS[1])
  return 1
end

redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1],
  'purpose', ARGV[3],
  'lastSentAtMs', ARGV[4],
  'resendCount', ARGV[5],
  'maxResends', ARGV[6],
  'expiresAtMs', ARGV[7],
  'metaNonce', ARGV[8]
)
redis.call('PEXPIRE', KEYS[1], remainingMs)
return 1
`;

const VERIFY_AND_CONSUME_LUA = `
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
  return { 'NOT_FOUND', '0', '0' }
end

local vals = redis.call('HMGET', KEYS[1], 'otpHash', 'purpose', 'attempts', 'maxAttempts', 'expiresAtMs')
local storedHash = vals[1]
local storedPurpose = vals[2]
local attempts = tonumber(vals[3]) or 0
local maxAttempts = tonumber(vals[4]) or 5
local expiresAtMs = tonumber(vals[5]) or 0
local nowMs = tonumber(ARGV[3]) or 0

if not storedHash or storedPurpose ~= ARGV[2] then
  return { 'NOT_FOUND', '0', '0' }
end

if expiresAtMs <= nowMs then
  redis.call('DEL', KEYS[1])
  return { 'EXPIRED', tostring(attempts), tostring(maxAttempts) }
end

if attempts >= maxAttempts then
  redis.call('DEL', KEYS[1])
  return { 'ATTEMPTS_EXCEEDED', tostring(attempts), tostring(maxAttempts) }
end

if constantTimeEquals(storedHash, ARGV[1]) then
  redis.call('DEL', KEYS[1])
  return { 'VERIFIED', tostring(attempts), tostring(maxAttempts) }
end

local nextAttempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if nextAttempts >= maxAttempts then
  redis.call('DEL', KEYS[1])
  return { 'ATTEMPTS_EXCEEDED', tostring(nextAttempts), tostring(maxAttempts) }
end

return { 'INVALID', tostring(nextAttempts), tostring(maxAttempts) }
`;

const DELETE_IF_FIELD_MATCHES_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end
local currentValue = redis.call('HGET', KEYS[1], ARGV[1])
if currentValue == ARGV[2] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

export interface RedisOtpClient {
  isReady: boolean;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
  del(keys: string | string[]): Promise<number>;
  hGetAll(key: string): Promise<Record<string, string>>;
}

export interface RedisOtpStoreOptions {
  redisClient: RedisOtpClient | null;
  logger: AppLogger;
  failMode: 'closed' | 'memory_fallback';
  fallbackStore?: OtpStore;
  nowFn?: () => number;
}

function asStringArrayReply(reply: unknown, minLength: number, label: string): string[] {
  if (!Array.isArray(reply) || reply.length < minLength) {
    throw new Error(`Unexpected Redis Lua ${label} reply`);
  }
  return reply.map((item) => (item === null || item === undefined ? '' : String(item)));
}

function parsePreviousMeta(reply: string[], offset: number): OtpResendMetaSnapshot | null {
  if (reply[offset] !== '1') {
    return null;
  }

  return {
    purpose: (reply[offset + 1] || 'registration') as OtpPurpose,
    lastSentAtMs: Number(reply[offset + 2]),
    resendCount: Number(reply[offset + 3]),
    maxResends: Number(reply[offset + 4]),
    expiresAtMs: Number(reply[offset + 5]),
    metaNonce: reply[offset + 6] ?? '',
  };
}

function parsePreviousChallenge(reply: string[]): OtpChallengeSnapshot | null {
  if (reply[0] !== '1') {
    return null;
  }

  return {
    otpHash: reply[1] ?? '',
    purpose: (reply[2] || 'registration') as OtpPurpose,
    attempts: Number(reply[3]),
    maxAttempts: Number(reply[4]),
    expiresAtMs: Number(reply[5]),
    createdAtMs: Number(reply[6]),
    challengeId: reply[7] ?? '',
  };
}

export class RedisOtpStore implements OtpStore {
  private readonly redisClient: RedisOtpClient | null;
  private readonly logger: AppLogger;
  private readonly failMode: 'closed' | 'memory_fallback';
  private readonly fallbackStore: OtpStore;
  private readonly nowFn: () => number;

  constructor(options: RedisOtpStoreOptions) {
    this.redisClient = options.redisClient;
    this.logger = options.logger;
    this.failMode = options.failMode;
    this.fallbackStore = options.fallbackStore ?? new InMemoryOtpStore({ nowFn: options.nowFn });
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async runWithFailurePolicy<T>(
    operation: string,
    redisAction: (client: RedisOtpClient) => Promise<T>,
    fallbackAction: () => Promise<T>,
  ): Promise<T> {
    if (!this.redisClient || !this.redisClient.isReady) {
      this.logger.error(
        { operation, reason: 'redis_not_ready', failMode: this.failMode },
        'Redis OTP store operation unavailable',
      );
      if (this.failMode === 'memory_fallback') {
        return fallbackAction();
      }
      throw new ServiceUnavailableError('Verification service is temporarily unavailable');
    }

    try {
      return await redisAction(this.redisClient);
    } catch (error) {
      if (error instanceof TooManyRequestsError) {
        throw error;
      }

      this.logger.error(
        { operation, reason: 'redis_command_error', failMode: this.failMode, err: error },
        'Redis OTP store operation failed',
      );
      if (this.failMode === 'memory_fallback') {
        return fallbackAction();
      }
      throw new ServiceUnavailableError('Verification service is temporarily unavailable');
    }
  }

  public async issueInitialChallenge(input: IssueInitialOtpInput): Promise<IssuedOtpResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const ttlMs = input.ttlSeconds * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const challengeId = randomUUID();
    const metaNonce = randomUUID();
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);

    return this.runWithFailurePolicy(
      'issue_initial_challenge',
      async (client) => {
        await client.eval(SET_META_LUA, {
          keys: [metaKey],
          arguments: [
            input.purpose,
            String(nowMs),
            '0',
            String(input.maxResends),
            String(expiresAtMs),
            metaNonce,
            String(ttlMs),
          ],
        });

        try {
          await client.eval(SET_CHALLENGE_LUA, {
            keys: [challengeKey],
            arguments: [
              input.otpHash,
              input.purpose,
              String(input.maxAttempts),
              String(expiresAtMs),
              String(nowMs),
              challengeId,
              String(ttlMs),
            ],
          });
        } catch (error) {
          await client.del(metaKey).catch(() => undefined);
          throw error;
        }

        return { challengeId };
      },
      () => this.fallbackStore.issueInitialChallenge({ ...input, nowMs }),
    );
  }

  public async assertResendEligible(input: AssertResendEligibleInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);

    await this.runWithFailurePolicy(
      'assert_resend_eligible',
      async (client) => {
        const fields = await client.hGetAll(metaKey);
        if (Object.keys(fields).length === 0) {
          return;
        }

        const storedPurpose = fields.purpose;
        const expiresAtMs = Number(fields.expiresAtMs ?? '0');
        const resendCount = Number(fields.resendCount ?? '0');
        const maxResends = Number(fields.maxResends ?? String(input.maxResends));
        const lastSentAtMs = Number(fields.lastSentAtMs ?? '0');

        if (
          storedPurpose !== input.purpose ||
          !Number.isFinite(expiresAtMs) ||
          expiresAtMs <= nowMs
        ) {
          return;
        }

        if (Number.isFinite(resendCount) && resendCount >= maxResends) {
          const remainingSec = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));
          throw new TooManyRequestsError(
            'Maximum verification code resends reached. Please wait before trying again.',
            remainingSec,
            ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED,
          );
        }

        const cooldownMs = input.cooldownSeconds * 1000;
        const elapsedMs = nowMs - lastSentAtMs;
        if (Number.isFinite(lastSentAtMs) && elapsedMs < cooldownMs) {
          const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
          throw new TooManyRequestsError(
            `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
            retryAfterSeconds,
            ERROR_CODES.OTP_RESEND_COOLDOWN,
          );
        }
      },
      () => this.fallbackStore.assertResendEligible({ ...input, nowMs }),
    );
  }

  public async replaceChallengeForResend(
    input: ReplaceOtpForResendInput,
  ): Promise<ReplacedOtpResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const ttlMs = input.ttlSeconds * 1000;
    const cooldownMs = input.cooldownSeconds * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const newChallengeId = randomUUID();
    const newMetaNonce = randomUUID();
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);

    return this.runWithFailurePolicy(
      'replace_challenge_for_resend',
      async (client) => {
        const metaReplyRaw = await client.eval(CLAIM_RESEND_SLOT_LUA, {
          keys: [metaKey],
          arguments: [
            input.purpose,
            String(nowMs),
            String(cooldownMs),
            String(input.maxResends),
            String(ttlMs),
            newMetaNonce,
            String(expiresAtMs),
            String(input.initialResendCount ?? 1),
          ],
        });

        const metaReply = asStringArrayReply(metaReplyRaw, 2, 'claim_resend_slot');
        if (metaReply[0] === 'LIMIT_EXCEEDED') {
          const retryAfter = Number(metaReply[1]) || input.ttlSeconds;
          throw new TooManyRequestsError(
            'Maximum verification code resends reached. Please wait before trying again.',
            retryAfter,
            ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED,
          );
        }

        if (metaReply[0] === 'COOLDOWN') {
          const retryAfter = Number(metaReply[1]) || input.cooldownSeconds;
          throw new TooManyRequestsError(
            `Please wait ${retryAfter} seconds before requesting another verification code.`,
            retryAfter,
            ERROR_CODES.OTP_RESEND_COOLDOWN,
          );
        }

        if (metaReply[0] !== 'ALLOWED' || metaReply.length < 8) {
          throw new Error('Unexpected claim_resend_slot status');
        }

        const previousMeta = parsePreviousMeta(metaReply, 1);

        let challengeReplyRaw: unknown;
        try {
          challengeReplyRaw = await client.eval(REPLACE_CHALLENGE_LUA, {
            keys: [challengeKey],
            arguments: [
              input.otpHash,
              input.purpose,
              String(input.maxAttempts),
              String(expiresAtMs),
              String(nowMs),
              newChallengeId,
              String(ttlMs),
            ],
          });
        } catch (error) {
          await this.restoreMetaCas(
            client,
            metaKey,
            input.purpose,
            newMetaNonce,
            previousMeta,
            nowMs,
          ).catch(() => undefined);
          throw error;
        }

        const challengeReply = asStringArrayReply(challengeReplyRaw, 8, 'replace_challenge');
        const previousChallenge = parsePreviousChallenge(challengeReply);

        return {
          challengeId: newChallengeId,
          metaNonce: newMetaNonce,
          previousChallenge,
          previousMeta,
        };
      },
      () => this.fallbackStore.replaceChallengeForResend({ ...input, nowMs }),
    );
  }

  public async restoreReplacedChallenge(input: RestoreReplacedOtpInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);

    await this.runWithFailurePolicy(
      'restore_replaced_challenge',
      async (client) => {
        const prevChallenge = input.previousChallenge;
        await client.eval(RESTORE_CHALLENGE_CAS_LUA, {
          keys: [challengeKey],
          arguments: [
            input.expectedChallengeId,
            prevChallenge ? '1' : '0',
            prevChallenge?.otpHash ?? '',
            prevChallenge?.purpose ?? input.purpose,
            String(prevChallenge?.attempts ?? 0),
            String(prevChallenge?.maxAttempts ?? 0),
            String(prevChallenge?.expiresAtMs ?? 0),
            String(prevChallenge?.createdAtMs ?? 0),
            prevChallenge?.challengeId ?? '',
            String(nowMs),
          ],
        });

        await this.restoreMetaCas(
          client,
          metaKey,
          input.purpose,
          input.expectedMetaNonce,
          input.previousMeta,
          nowMs,
        );
      },
      () => this.fallbackStore.restoreReplacedChallenge({ ...input, nowMs }),
    );
  }

  public async verifyAndConsume(input: VerifyOtpChallengeInput): Promise<VerifyOtpChallengeResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);

    return this.runWithFailurePolicy(
      'verify_and_consume',
      async (client) => {
        const rawReply = await client.eval(VERIFY_AND_CONSUME_LUA, {
          keys: [challengeKey],
          arguments: [input.candidateOtpHash, input.purpose, String(nowMs)],
        });
        const reply = asStringArrayReply(rawReply, 3, 'verify_and_consume');
        const status = reply[0];
        const attempts = Number(reply[1]) || 0;
        const maxAttempts = Number(reply[2]) || 0;

        switch (status) {
          case 'VERIFIED':
            return { status: 'verified', attempts, maxAttempts };
          case 'NOT_FOUND':
            return { status: 'not_found' };
          case 'EXPIRED':
            return { status: 'expired', attempts, maxAttempts };
          case 'ATTEMPTS_EXCEEDED':
            return { status: 'attempts_exceeded', attempts, maxAttempts };
          case 'INVALID':
            return {
              status: 'invalid',
              attempts,
              maxAttempts,
              remainingAttempts: Math.max(0, maxAttempts - attempts),
            };
          default:
            throw new Error(`Unexpected verify_and_consume status: ${status}`);
        }
      },
      () => this.fallbackStore.verifyAndConsume({ ...input, nowMs }),
    );
  }

  public async invalidateChallenge(
    userId: string,
    purpose: OtpPurpose,
    expectedChallengeId?: string,
  ): Promise<boolean> {
    const challengeKey = buildOtpChallengeKey(userId, purpose);

    return this.runWithFailurePolicy(
      'invalidate_challenge',
      async (client) => {
        if (expectedChallengeId !== undefined) {
          const reply = await client.eval(DELETE_IF_FIELD_MATCHES_LUA, {
            keys: [challengeKey],
            arguments: ['challengeId', expectedChallengeId],
          });
          return Number(reply) > 0;
        }

        const deleted = await client.del(challengeKey);
        return deleted > 0;
      },
      () => this.fallbackStore.invalidateChallenge(userId, purpose, expectedChallengeId),
    );
  }

  public async clearResendState(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): Promise<void> {
    const metaKey = buildOtpMetaKey(userId, purpose);

    await this.runWithFailurePolicy(
      'clear_resend_state',
      async (client) => {
        await client.del(metaKey);
      },
      () => this.fallbackStore.clearResendState(userId, purpose),
    );
  }

  public async invalidateForUser(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): Promise<void> {
    const challengeKey = buildOtpChallengeKey(userId, purpose);
    const metaKey = buildOtpMetaKey(userId, purpose);

    await this.runWithFailurePolicy(
      'invalidate_for_user',
      async (client) => {
        await Promise.all([client.del(challengeKey), client.del(metaKey)]);
      },
      () => this.fallbackStore.invalidateForUser(userId, purpose),
    );
  }

  private async restoreMetaCas(
    client: RedisOtpClient,
    metaKey: string,
    purpose: OtpPurpose,
    expectedMetaNonce: string,
    previousMeta: OtpResendMetaSnapshot | null,
    nowMs: number,
  ): Promise<void> {
    await client.eval(RESTORE_META_CAS_LUA, {
      keys: [metaKey],
      arguments: [
        expectedMetaNonce,
        previousMeta ? '1' : '0',
        previousMeta?.purpose ?? purpose,
        String(previousMeta?.lastSentAtMs ?? 0),
        String(previousMeta?.resendCount ?? 0),
        String(previousMeta?.maxResends ?? 0),
        String(previousMeta?.expiresAtMs ?? 0),
        previousMeta?.metaNonce ?? '',
        String(nowMs),
      ],
    });
  }
}
