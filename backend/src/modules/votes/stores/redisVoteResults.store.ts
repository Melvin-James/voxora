import { POLL_STATUSES, type PollStatus } from '../../polls/polls.types.js';
import type {
  ApplyCloseLuaOutcome,
  ApplyVoteLuaOutcome,
  InstallRebuiltOutcome,
  RedisCachedPollSnapshot,
  VoteResultsStore,
} from '../votes.types.js';

export const ACTIVE_POLL_RESULTS_TTL_SECONDS = 604_800; // 7 days
export const CLOSED_POLL_RESULTS_TTL_SECONDS = 86_400; // 24 hours

export function buildPollResultsKey(pollId: string): string {
  return `voxora:poll:{${pollId}}:results`;
}

export const APPLY_VOTE_IF_CONTIGUOUS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return { 'NEEDS_REBUILD' }
end

local incomingSeq = tonumber(ARGV[1])
local optionId = ARGV[2]
local ttlSeconds = tonumber(ARGV[3])
if not incomingSeq or incomingSeq < 1 or not ttlSeconds or ttlSeconds < 1 then
  return { 'MALFORMED', 'invalid_args' }
end

local watermarkRaw = redis.call('HGET', KEYS[1], 'watermark')
local totalRaw = redis.call('HGET', KEYS[1], 'total')
local status = redis.call('HGET', KEYS[1], 'status')
local watermark = tonumber(watermarkRaw)
local total = tonumber(totalRaw)
if not watermark or watermark < 0 or not total or total < 0 or (status ~= 'active' and status ~= 'closed' and status ~= 'draft') then
  return { 'MALFORMED', 'corrupt_hash' }
end

local optField = 'opt:' .. optionId
if redis.call('HEXISTS', KEYS[1], optField) == 0 then
  return { 'MALFORMED', 'missing_option' }
end

if incomingSeq <= watermark then
  return { 'ALREADY_APPLIED', watermark, redis.call('HGETALL', KEYS[1]) }
end

if incomingSeq > watermark + 1 then
  return { 'GAP_DETECTED', watermark }
end

redis.call('HINCRBY', KEYS[1], optField, 1)
redis.call('HINCRBY', KEYS[1], 'total', 1)
redis.call('HSET', KEYS[1], 'watermark', incomingSeq)
redis.call('EXPIRE', KEYS[1], ttlSeconds)
return { 'APPLIED', incomingSeq, redis.call('HGETALL', KEYS[1]) }
`;

export const APPLY_CLOSE_IF_CONTIGUOUS_LUA = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  return { 'NEEDS_REBUILD' }
end

local closeSeq = tonumber(ARGV[1])
local ttlSeconds = tonumber(ARGV[2])
if not closeSeq or closeSeq < 1 or not ttlSeconds or ttlSeconds < 1 then
  return { 'MALFORMED', 'invalid_args' }
end

local watermarkRaw = redis.call('HGET', KEYS[1], 'watermark')
local totalRaw = redis.call('HGET', KEYS[1], 'total')
local watermark = tonumber(watermarkRaw)
local total = tonumber(totalRaw)
if not watermark or watermark < 0 or not total or total < 0 then
  return { 'MALFORMED', 'corrupt_hash' }
end

if closeSeq <= watermark then
  return { 'ALREADY_APPLIED', watermark, redis.call('HGETALL', KEYS[1]) }
end

if closeSeq > watermark + 1 then
  return { 'GAP_DETECTED', watermark }
end

redis.call('HSET', KEYS[1], 'status', 'closed', 'watermark', closeSeq)
redis.call('EXPIRE', KEYS[1], ttlSeconds)
return { 'APPLIED', closeSeq, redis.call('HGETALL', KEYS[1]) }
`;

export const SET_REBUILT_RESULTS_LUA = `
local rebuiltWatermark = tonumber(ARGV[1])
local status = ARGV[2]
local total = tonumber(ARGV[3])
local ttlSeconds = tonumber(ARGV[4])
if not rebuiltWatermark or rebuiltWatermark < 0 or not total or total < 0 or not ttlSeconds or ttlSeconds < 1 then
  return { 'MALFORMED', 'invalid_args' }
end
if status ~= 'active' and status ~= 'closed' and status ~= 'draft' then
  return { 'MALFORMED', 'invalid_status' }
end
if (#ARGV - 4) % 2 ~= 0 then
  return { 'MALFORMED', 'odd_option_pairs' }
end

if redis.call('EXISTS', KEYS[1]) == 1 then
  local currentWatermarkRaw = redis.call('HGET', KEYS[1], 'watermark')
  local currentTotalRaw = redis.call('HGET', KEYS[1], 'total')
  local currentWatermark = tonumber(currentWatermarkRaw)
  local currentTotal = tonumber(currentTotalRaw)
  if currentWatermark and currentTotal and currentWatermark >= rebuiltWatermark then
    return { 'KEPT_NEWER', currentWatermark, redis.call('HGETALL', KEYS[1]) }
  end
end

redis.call('DEL', KEYS[1])
redis.call('HSET', KEYS[1], 'watermark', rebuiltWatermark, 'status', status, 'total', total)
for i = 5, #ARGV, 2 do
  local optCount = tonumber(ARGV[i + 1])
  if not optCount or optCount < 0 then
    redis.call('DEL', KEYS[1])
    return { 'MALFORMED', 'invalid_option_count' }
  end
  redis.call('HSET', KEYS[1], 'opt:' .. ARGV[i], optCount)
end
redis.call('EXPIRE', KEYS[1], ttlSeconds)
return { 'REBUILT', rebuiltWatermark, redis.call('HGETALL', KEYS[1]) }
`;

export interface RedisVoteResultsClient {
  isReady: boolean;
  hGetAll(key: string): Promise<Record<string, string>>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

const VALID_POLL_STATUSES = new Set<string>(POLL_STATUSES);

function parseNonNegativeInt(raw: string | undefined, fieldName: string): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(`Malformed Redis integer for ${fieldName}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Out-of-range Redis integer for ${fieldName}`);
  }
  return value;
}

function parseSnapshotFromRecord(
  pollId: string,
  record: Record<string, string>,
): RedisCachedPollSnapshot {
  const statusRaw = record.status;
  if (!statusRaw || !VALID_POLL_STATUSES.has(statusRaw)) {
    throw new Error('Malformed poll status in Redis snapshot');
  }

  const watermark = parseNonNegativeInt(record.watermark, 'watermark');
  const totalVotes = parseNonNegativeInt(record.total, 'total');
  const countsByOptionId: Record<string, number> = {};

  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith('opt:')) {
      const optionId = key.slice(4);
      if (!optionId) {
        throw new Error('Empty optionId key in Redis snapshot');
      }
      countsByOptionId[optionId] = parseNonNegativeInt(value, key);
    }
  }

  return {
    pollId,
    status: statusRaw as PollStatus,
    watermark,
    totalVotes,
    countsByOptionId,
  };
}

function hgetAllReplyToRecord(rawHgetAll: unknown): Record<string, string> {
  if (Array.isArray(rawHgetAll)) {
    if (rawHgetAll.length % 2 !== 0) {
      throw new Error('Malformed HGETALL array reply length from Redis Lua');
    }
    const record: Record<string, string> = {};
    for (let i = 0; i < rawHgetAll.length; i += 2) {
      record[String(rawHgetAll[i])] = String(rawHgetAll[i + 1]);
    }
    return record;
  }

  if (rawHgetAll && typeof rawHgetAll === 'object') {
    const entries = Object.entries(rawHgetAll as Record<string, unknown>);
    const record: Record<string, string> = {};
    for (const [key, val] of entries) {
      record[key] = String(val);
    }
    return record;
  }

  throw new Error('Unexpected HGETALL reply format from Redis Lua');
}

export class RedisVoteResultsStore implements VoteResultsStore {
  constructor(private readonly redisClient: RedisVoteResultsClient | null) {}

  private assertReadyClient(): RedisVoteResultsClient {
    if (!this.redisClient || !this.redisClient.isReady) {
      throw new Error('Redis vote results store is unavailable');
    }
    return this.redisClient;
  }

  public async getResultsSnapshot(pollId: string): Promise<RedisCachedPollSnapshot | null> {
    const client = this.assertReadyClient();
    const record = await client.hGetAll(buildPollResultsKey(pollId));
    if (Object.keys(record).length === 0) {
      return null;
    }
    return parseSnapshotFromRecord(pollId, record);
  }

  public async applyVoteIfContiguous(input: {
    pollId: string;
    optionId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyVoteLuaOutcome> {
    const client = this.assertReadyClient();
    const ttl = input.ttlSeconds ?? ACTIVE_POLL_RESULTS_TTL_SECONDS;
    const reply = await client.eval(APPLY_VOTE_IF_CONTIGUOUS_LUA, {
      keys: [buildPollResultsKey(input.pollId)],
      arguments: [String(input.eventSequence), input.optionId, String(ttl)],
    });

    if (!Array.isArray(reply) || reply.length === 0) {
      throw new Error('Unexpected Redis Lua reply from APPLY_VOTE_IF_CONTIGUOUS');
    }

    const tag = String(reply[0]);
    if (tag === 'NEEDS_REBUILD') {
      return { status: 'needs_rebuild' };
    }
    if (tag === 'GAP_DETECTED') {
      const watermark = parseNonNegativeInt(String(reply[1]), 'gap_watermark');
      return { status: 'gap_detected', watermark };
    }
    if (tag === 'APPLIED' || tag === 'ALREADY_APPLIED') {
      const snapshot = parseSnapshotFromRecord(input.pollId, hgetAllReplyToRecord(reply[2]));
      return {
        status: tag === 'APPLIED' ? 'applied' : 'already_applied',
        snapshot,
      };
    }

    throw new Error(`Redis APPLY_VOTE Lua rejected input: ${tag} (${String(reply[1] ?? '')})`);
  }

  public async applyCloseIfContiguous(input: {
    pollId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyCloseLuaOutcome> {
    const client = this.assertReadyClient();
    const ttl = input.ttlSeconds ?? CLOSED_POLL_RESULTS_TTL_SECONDS;
    const reply = await client.eval(APPLY_CLOSE_IF_CONTIGUOUS_LUA, {
      keys: [buildPollResultsKey(input.pollId)],
      arguments: [String(input.eventSequence), String(ttl)],
    });

    if (!Array.isArray(reply) || reply.length === 0) {
      throw new Error('Unexpected Redis Lua reply from APPLY_CLOSE_IF_CONTIGUOUS');
    }

    const tag = String(reply[0]);
    if (tag === 'NEEDS_REBUILD') {
      return { status: 'needs_rebuild' };
    }
    if (tag === 'GAP_DETECTED') {
      const watermark = parseNonNegativeInt(String(reply[1]), 'gap_watermark');
      return { status: 'gap_detected', watermark };
    }
    if (tag === 'APPLIED' || tag === 'ALREADY_APPLIED') {
      const snapshot = parseSnapshotFromRecord(input.pollId, hgetAllReplyToRecord(reply[2]));
      return {
        status: tag === 'APPLIED' ? 'applied' : 'already_applied',
        snapshot,
      };
    }

    throw new Error(`Redis APPLY_CLOSE Lua rejected input: ${tag} (${String(reply[1] ?? '')})`);
  }

  public async installRebuiltSnapshot(input: {
    pollId: string;
    status: PollStatus;
    watermark: number;
    totalVotes: number;
    countsByOptionId: Record<string, number>;
    ttlSeconds?: number;
  }): Promise<InstallRebuiltOutcome> {
    const client = this.assertReadyClient();
    const ttl =
      input.ttlSeconds ??
      (input.status === 'closed'
        ? CLOSED_POLL_RESULTS_TTL_SECONDS
        : ACTIVE_POLL_RESULTS_TTL_SECONDS);

    const args: string[] = [
      String(input.watermark),
      input.status,
      String(input.totalVotes),
      String(ttl),
    ];

    for (const [optionId, count] of Object.entries(input.countsByOptionId)) {
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new Error(`Invalid option count for ${optionId}: ${count}`);
      }
      args.push(optionId, String(count));
    }

    const reply = await client.eval(SET_REBUILT_RESULTS_LUA, {
      keys: [buildPollResultsKey(input.pollId)],
      arguments: args,
    });

    if (!Array.isArray(reply) || reply.length === 0) {
      throw new Error('Unexpected Redis Lua reply from SET_REBUILT_RESULTS');
    }

    const tag = String(reply[0]);
    if (tag === 'REBUILT' || tag === 'KEPT_NEWER') {
      const snapshot = parseSnapshotFromRecord(input.pollId, hgetAllReplyToRecord(reply[2]));
      return {
        status: tag === 'REBUILT' ? 'rebuilt' : 'kept_newer',
        snapshot,
      };
    }

    throw new Error(
      `Redis SET_REBUILT_RESULTS Lua rejected input: ${tag} (${String(reply[1] ?? '')})`,
    );
  }
}
