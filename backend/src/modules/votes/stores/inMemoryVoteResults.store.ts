import type { PollStatus } from '../../polls/polls.types.js';
import type {
  ApplyCloseLuaOutcome,
  ApplyVoteLuaOutcome,
  InstallRebuiltOutcome,
  RedisCachedPollSnapshot,
  VoteResultsStore,
} from '../votes.types.js';
import {
  ACTIVE_POLL_RESULTS_TTL_SECONDS,
  CLOSED_POLL_RESULTS_TTL_SECONDS,
} from './redisVoteResults.store.js';

interface StoredEntry {
  status: PollStatus;
  watermark: number;
  totalVotes: number;
  countsByOptionId: Record<string, number>;
  expiresAtMs: number;
}

export class InMemoryVoteResultsStore implements VoteResultsStore {
  private readonly store = new Map<string, StoredEntry>();
  private readonly nowMsFn: () => number;

  // Test-only hooks for exercising outage/race behavior cleanly in unit/HTTP tests.
  public beforeApplyVote?: (pollId: string) => Promise<void> | void;
  public beforeInstallRebuild?: (pollId: string) => Promise<void> | void;
  public beforeRead?: (pollId: string) => Promise<void> | void;

  constructor(options?: { nowMsFn?: () => number }) {
    this.nowMsFn = options?.nowMsFn ?? (() => Date.now());
  }

  public clear(): void {
    this.store.clear();
    this.beforeApplyVote = undefined;
    this.beforeInstallRebuild = undefined;
    this.beforeRead = undefined;
  }

  public deletePoll(pollId: string): void {
    this.store.delete(pollId);
  }

  public getTtlSecondsRemaining(pollId: string): number | null {
    const entry = this.getValidEntry(pollId);
    if (!entry) {
      return null;
    }
    return Math.max(0, Math.ceil((entry.expiresAtMs - this.nowMsFn()) / 1000));
  }

  private getValidEntry(pollId: string): StoredEntry | null {
    const entry = this.store.get(pollId);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= this.nowMsFn()) {
      this.store.delete(pollId);
      return null;
    }
    return entry;
  }

  private cloneSnapshot(pollId: string, entry: StoredEntry): RedisCachedPollSnapshot {
    return {
      pollId,
      status: entry.status,
      watermark: entry.watermark,
      totalVotes: entry.totalVotes,
      countsByOptionId: { ...entry.countsByOptionId },
    };
  }

  public async getResultsSnapshot(pollId: string): Promise<RedisCachedPollSnapshot | null> {
    if (this.beforeRead) {
      await this.beforeRead(pollId);
    }

    const entry = this.getValidEntry(pollId);
    if (!entry) {
      return null;
    }
    return this.cloneSnapshot(pollId, entry);
  }

  public async applyVoteIfContiguous(input: {
    pollId: string;
    optionId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyVoteLuaOutcome> {
    if (this.beforeApplyVote) {
      await this.beforeApplyVote(input.pollId);
    }

    const entry = this.getValidEntry(input.pollId);
    if (!entry) {
      return { status: 'needs_rebuild' };
    }

    if (!(input.optionId in entry.countsByOptionId)) {
      throw new Error('Malformed cached poll options: missing option field');
    }

    if (input.eventSequence <= entry.watermark) {
      return {
        status: 'already_applied',
        snapshot: this.cloneSnapshot(input.pollId, entry),
      };
    }

    if (input.eventSequence > entry.watermark + 1) {
      return {
        status: 'gap_detected',
        watermark: entry.watermark,
      };
    }

    const ttlSeconds = input.ttlSeconds ?? ACTIVE_POLL_RESULTS_TTL_SECONDS;
    const nextEntry: StoredEntry = {
      status: entry.status,
      watermark: input.eventSequence,
      totalVotes: entry.totalVotes + 1,
      countsByOptionId: {
        ...entry.countsByOptionId,
        [input.optionId]: (entry.countsByOptionId[input.optionId] ?? 0) + 1,
      },
      expiresAtMs: this.nowMsFn() + ttlSeconds * 1000,
    };

    this.store.set(input.pollId, nextEntry);
    return {
      status: 'applied',
      snapshot: this.cloneSnapshot(input.pollId, nextEntry),
    };
  }

  public async applyCloseIfContiguous(input: {
    pollId: string;
    eventSequence: number;
    ttlSeconds?: number;
  }): Promise<ApplyCloseLuaOutcome> {
    const entry = this.getValidEntry(input.pollId);
    if (!entry) {
      return { status: 'needs_rebuild' };
    }

    if (input.eventSequence <= entry.watermark) {
      return {
        status: 'already_applied',
        snapshot: this.cloneSnapshot(input.pollId, entry),
      };
    }

    if (input.eventSequence > entry.watermark + 1) {
      return {
        status: 'gap_detected',
        watermark: entry.watermark,
      };
    }

    const ttlSeconds = input.ttlSeconds ?? CLOSED_POLL_RESULTS_TTL_SECONDS;
    const nextEntry: StoredEntry = {
      ...entry,
      status: 'closed',
      watermark: input.eventSequence,
      countsByOptionId: { ...entry.countsByOptionId },
      expiresAtMs: this.nowMsFn() + ttlSeconds * 1000,
    };

    this.store.set(input.pollId, nextEntry);
    return {
      status: 'applied',
      snapshot: this.cloneSnapshot(input.pollId, nextEntry),
    };
  }

  public async installRebuiltSnapshot(input: {
    pollId: string;
    status: PollStatus;
    watermark: number;
    totalVotes: number;
    countsByOptionId: Record<string, number>;
    ttlSeconds?: number;
  }): Promise<InstallRebuiltOutcome> {
    if (this.beforeInstallRebuild) {
      await this.beforeInstallRebuild(input.pollId);
    }

    const existing = this.getValidEntry(input.pollId);
    if (existing && existing.watermark >= input.watermark) {
      return {
        status: 'kept_newer',
        snapshot: this.cloneSnapshot(input.pollId, existing),
      };
    }

    const ttlSeconds =
      input.ttlSeconds ??
      (input.status === 'closed'
        ? CLOSED_POLL_RESULTS_TTL_SECONDS
        : ACTIVE_POLL_RESULTS_TTL_SECONDS);

    const nextEntry: StoredEntry = {
      status: input.status,
      watermark: input.watermark,
      totalVotes: input.totalVotes,
      countsByOptionId: { ...input.countsByOptionId },
      expiresAtMs: this.nowMsFn() + ttlSeconds * 1000,
    };

    this.store.set(input.pollId, nextEntry);
    return {
      status: 'rebuilt',
      snapshot: this.cloneSnapshot(input.pollId, nextEntry),
    };
  }
}
