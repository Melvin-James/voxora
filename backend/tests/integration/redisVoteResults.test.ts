import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createRedisClient,
  disconnectRedis,
  type VoxoraRedisClient,
} from '../../src/database/redis/redisClient.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  ACTIVE_POLL_RESULTS_TTL_SECONDS,
  buildPollResultsKey,
  CLOSED_POLL_RESULTS_TTL_SECONDS,
  RedisVoteResultsStore,
} from '../../src/modules/votes/stores/redisVoteResults.store.js';

const REDIS_TEST_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('RedisVoteResultsStore Real Redis Lua Integration Tests', () => {
  const logger = createLogger({ appName: 'voxora-redis-votes-int', level: 'silent' });
  let client: VoxoraRedisClient;
  let store: RedisVoteResultsStore;
  const createdKeys = new Set<string>();

  function newPollId(): string {
    const id = `test-poll-${randomUUID()}`;
    createdKeys.add(buildPollResultsKey(id));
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
    store = new RedisVoteResultsStore(client);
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

  it('enforces contiguous watermarks, ignores already-applied sequences, and refuses increments on gaps', async () => {
    const pollId = newPollId();
    const optA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const optB = 'bbbbbbbbbbbbbbbbbbbbbbbb';

    // Publish baseline installed at watermark 1 with zero votes
    const seeded = await store.installRebuiltSnapshot({
      pollId,
      status: 'active',
      watermark: 1,
      totalVotes: 0,
      countsByOptionId: { [optA]: 0, [optB]: 0 },
    });
    expect(seeded.status).toBe('rebuilt');
    expect(seeded.snapshot.watermark).toBe(1);

    // Ensure no unbounded per-voter Set exists alongside the results Hash
    expect(await client.exists(`voxora:poll:{${pollId}}:applied`)).toBe(0);
    const activeTtl = await client.ttl(buildPollResultsKey(pollId));
    expect(activeTtl).toBeGreaterThan(ACTIVE_POLL_RESULTS_TTL_SECONDS - 10);

    // Contiguous sequences 2 and 3 succeed
    const vote2 = await store.applyVoteIfContiguous({ pollId, optionId: optA, eventSequence: 2 });
    expect(vote2.status).toBe('applied');
    if (vote2.status === 'applied') {
      expect(vote2.snapshot.watermark).toBe(2);
      expect(vote2.snapshot.totalVotes).toBe(1);
      expect(vote2.snapshot.countsByOptionId).toEqual({ [optA]: 1, [optB]: 0 });
    }

    const vote3 = await store.applyVoteIfContiguous({ pollId, optionId: optB, eventSequence: 3 });
    expect(vote3.status).toBe('applied');
    if (vote3.status === 'applied') {
      expect(vote3.snapshot.watermark).toBe(3);
      expect(vote3.snapshot.totalVotes).toBe(2);
    }

    // Duplicate / already-applied sequence 2 does NOT double-increment
    const dup2 = await store.applyVoteIfContiguous({ pollId, optionId: optA, eventSequence: 2 });
    expect(dup2.status).toBe('already_applied');
    if (dup2.status === 'already_applied') {
      expect(dup2.snapshot.totalVotes).toBe(2);
      expect(dup2.snapshot.countsByOptionId[optA]).toBe(1);
    }

    // Out-of-order gap sequence 5 returns GAP_DETECTED and leaves counters & watermark untouched
    const gap5 = await store.applyVoteIfContiguous({ pollId, optionId: optA, eventSequence: 5 });
    expect(gap5).toEqual({ status: 'gap_detected', watermark: 3 });
    const afterGap = await store.getResultsSnapshot(pollId);
    expect(afterGap?.watermark).toBe(3);
    expect(afterGap?.totalVotes).toBe(2);
  });

  it('rejects stale rebuild overwrites, handles close transitions with closed TTL, and validates missing/malformed state', async () => {
    const pollId = newPollId();
    const optA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const optB = 'bbbbbbbbbbbbbbbbbbbbbbbb';

    // Missing key triggers NEEDS_REBUILD
    expect(await store.applyVoteIfContiguous({ pollId, optionId: optA, eventSequence: 2 })).toEqual(
      { status: 'needs_rebuild' },
    );

    // Install rebuild at watermark 4 (3 votes)
    await store.installRebuiltSnapshot({
      pollId,
      status: 'active',
      watermark: 4,
      totalVotes: 3,
      countsByOptionId: { [optA]: 2, [optB]: 1 },
    });

    // Older concurrent rebuild (watermark 3) is rejected safely
    const staleRebuild = await store.installRebuiltSnapshot({
      pollId,
      status: 'active',
      watermark: 3,
      totalVotes: 2,
      countsByOptionId: { [optA]: 2, [optB]: 0 },
    });
    expect(staleRebuild.status).toBe('kept_newer');
    expect(staleRebuild.snapshot.watermark).toBe(4);
    expect(staleRebuild.snapshot.totalVotes).toBe(3);

    // Uninitialized option field fails defensively instead of inventing counts
    await expect(
      store.applyVoteIfContiguous({
        pollId,
        optionId: 'cccccccccccccccccccccccc',
        eventSequence: 5,
      }),
    ).rejects.toThrow(/missing_option/);

    // Out-of-order close (gap) does not alter active state
    expect(await store.applyCloseIfContiguous({ pollId, eventSequence: 6 })).toEqual({
      status: 'gap_detected',
      watermark: 4,
    });

    // Contiguous close (seq = 5) closes cleanly and applies 24h closed TTL
    const closeOutcome = await store.applyCloseIfContiguous({ pollId, eventSequence: 5 });
    expect(closeOutcome.status).toBe('applied');
    if (closeOutcome.status === 'applied') {
      expect(closeOutcome.snapshot.status).toBe('closed');
      expect(closeOutcome.snapshot.watermark).toBe(5);
      expect(closeOutcome.snapshot.totalVotes).toBe(3);
    }

    const closedTtl = await client.ttl(buildPollResultsKey(pollId));
    expect(closedTtl).toBeGreaterThan(CLOSED_POLL_RESULTS_TTL_SECONDS - 10);
    expect(closedTtl).toBeLessThanOrEqual(CLOSED_POLL_RESULTS_TTL_SECONDS);

    // Redis expiry triggers NEEDS_REBUILD safely
    const shortTtlPoll = newPollId();
    await store.installRebuiltSnapshot({
      pollId: shortTtlPoll,
      status: 'active',
      watermark: 1,
      totalVotes: 0,
      countsByOptionId: { [optA]: 0, [optB]: 0 },
      ttlSeconds: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(await store.getResultsSnapshot(shortTtlPoll)).toBeNull();
  });
});
