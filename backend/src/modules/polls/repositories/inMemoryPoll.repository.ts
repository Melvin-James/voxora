import mongoose from 'mongoose';
import {
  type ClosePollOutcome,
  type CreateDraftPollInput,
  type ListRoomPollsInput,
  type ListRoomPollsResult,
  type PollEntity,
  type PollRepository,
  type PublishPollOutcome,
  type UpdateDraftPollInput,
  type UpdateDraftPollOutcome,
} from '../polls.types.js';
import { encodePollCursor } from '../polls.validators.js';

function clonePoll(poll: PollEntity): PollEntity {
  return {
    ...poll,
    createdBy: { ...poll.createdBy },
    options: poll.options.map((opt) => ({ ...opt })),
    publishedAt: poll.publishedAt ? new Date(poll.publishedAt.getTime()) : null,
    closedAt: poll.closedAt ? new Date(poll.closedAt.getTime()) : null,
    createdAt: new Date(poll.createdAt.getTime()),
    updatedAt: new Date(poll.updatedAt.getTime()),
  };
}

export class InMemoryPollRepository implements PollRepository {
  private readonly polls = new Map<string, PollEntity>();
  private readonly pollLocks = new Map<string, Promise<void>>();

  // Test-only hooks for simulating concurrent lifecycle transitions.
  public beforeUpdateDraft?: (pollId: string) => Promise<void> | void;
  public beforePublish?: (pollId: string) => Promise<void> | void;
  public beforeClose?: (pollId: string) => Promise<void> | void;

  public clear(): void {
    this.polls.clear();
    this.pollLocks.clear();
    this.beforeUpdateDraft = undefined;
    this.beforePublish = undefined;
    this.beforeClose = undefined;
  }

  public getPollCount(): number {
    return this.polls.size;
  }

  /**
   * Serializes state-mutating operations per pollId so in-memory tests mirror
   * MongoDB per-document transaction locking during close/vote/snapshot races.
   */
  public async runWithPollLock<T>(pollId: string, work: () => Promise<T> | T): Promise<T> {
    const previous = this.pollLocks.get(pollId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.pollLocks.set(pollId, chained);

    await previous;
    try {
      return await work();
    } finally {
      release();
      if (this.pollLocks.get(pollId) === chained) {
        this.pollLocks.delete(pollId);
      }
    }
  }

  public getPollSnapshotSync(roomId: string, pollId: string): PollEntity | null {
    const poll = this.polls.get(pollId);
    if (!poll || poll.roomId !== roomId) {
      return null;
    }
    return clonePoll(poll);
  }

  public updatePollInLockSync(poll: PollEntity): void {
    this.polls.set(poll.id, clonePoll(poll));
  }

  public async createDraftPoll(input: CreateDraftPollInput): Promise<PollEntity> {
    const now = input.now ?? new Date();
    const poll: PollEntity = {
      id: new mongoose.Types.ObjectId().toString(),
      roomId: input.roomId,
      createdBy: {
        id: input.createdById,
        displayName: input.createdByDisplayName,
      },
      question: input.question,
      options: input.optionTexts.map((text) => ({
        id: new mongoose.Types.ObjectId().toString(),
        text,
      })),
      status: 'draft',
      eventSequence: 0,
      publishedAt: null,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    this.polls.set(poll.id, poll);
    return clonePoll(poll);
  }

  public async findPollById(roomId: string, pollId: string): Promise<PollEntity | null> {
    const poll = this.polls.get(pollId);
    if (!poll || poll.roomId !== roomId) {
      return null;
    }
    return clonePoll(poll);
  }

  public async listRoomPolls(input: ListRoomPollsInput): Promise<ListRoomPollsResult> {
    const matching = Array.from(this.polls.values())
      .filter((poll) => {
        if (poll.roomId !== input.roomId) {
          return false;
        }
        if (input.status && poll.status !== input.status) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        if (diff !== 0) {
          return diff;
        }
        return b.id.localeCompare(a.id);
      });

    const filteredByCursor = input.cursor
      ? matching.filter((poll) => {
          const pollTime = poll.createdAt.getTime();
          if (pollTime < input.cursor!.createdAtMs) {
            return true;
          }
          if (pollTime === input.cursor!.createdAtMs) {
            return poll.id < input.cursor!.id;
          }
          return false;
        })
      : matching;

    const hasMore = filteredByCursor.length > input.limit;
    const page = (hasMore ? filteredByCursor.slice(0, input.limit) : filteredByCursor).map(
      clonePoll,
    );
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last
        ? encodePollCursor({
            createdAtMs: last.createdAt.getTime(),
            id: last.id,
          })
        : null;

    return {
      polls: page,
      nextCursor,
      hasMore,
    };
  }

  public async updateDraftPoll(input: UpdateDraftPollInput): Promise<UpdateDraftPollOutcome> {
    if (this.beforeUpdateDraft) {
      await this.beforeUpdateDraft(input.pollId);
    }

    const existing = this.polls.get(input.pollId);
    if (!existing || existing.roomId !== input.roomId) {
      return { status: 'not_found' };
    }

    if (existing.status !== 'draft') {
      return { status: 'not_draft', currentStatus: existing.status };
    }

    let nextOptions = existing.options;
    if (input.options !== undefined) {
      const existingOptionIds = new Set(existing.options.map((opt) => opt.id));
      const invalidOptionIds = input.options
        .map((opt) => opt.id)
        .filter((id): id is string => Boolean(id && !existingOptionIds.has(id)));

      if (invalidOptionIds.length > 0) {
        return { status: 'invalid_option_ids', invalidOptionIds };
      }

      nextOptions = input.options.map((opt) => ({
        id: opt.id ?? new mongoose.Types.ObjectId().toString(),
        text: opt.text,
      }));
    }

    const updated: PollEntity = {
      ...existing,
      question: input.question ?? existing.question,
      options: nextOptions,
      updatedAt: input.now ?? new Date(),
    };

    this.polls.set(existing.id, updated);
    return { status: 'updated', poll: clonePoll(updated) };
  }

  public async publishPoll(
    roomId: string,
    pollId: string,
    now: Date = new Date(),
  ): Promise<PublishPollOutcome> {
    if (this.beforePublish) {
      await this.beforePublish(pollId);
    }

    return this.runWithPollLock(pollId, () => {
      const existing = this.polls.get(pollId);
      if (!existing || existing.roomId !== roomId) {
        return { status: 'not_found' };
      }

      if (existing.status !== 'draft') {
        return { status: 'invalid_transition', currentStatus: existing.status };
      }

      if (existing.options.length < 2) {
        return { status: 'insufficient_options' };
      }

      const updated: PollEntity = {
        ...existing,
        status: 'active',
        eventSequence: existing.eventSequence + 1,
        publishedAt: now,
        updatedAt: now,
      };

      this.polls.set(existing.id, updated);
      return { status: 'updated', poll: clonePoll(updated) };
    });
  }

  public async closePoll(
    roomId: string,
    pollId: string,
    now: Date = new Date(),
  ): Promise<ClosePollOutcome> {
    if (this.beforeClose) {
      await this.beforeClose(pollId);
    }

    return this.runWithPollLock(pollId, () => {
      const existing = this.polls.get(pollId);
      if (!existing || existing.roomId !== roomId) {
        return { status: 'not_found' };
      }

      if (existing.status !== 'active') {
        return { status: 'invalid_transition', currentStatus: existing.status };
      }

      const updated: PollEntity = {
        ...existing,
        status: 'closed',
        eventSequence: existing.eventSequence + 1,
        closedAt: now,
        updatedAt: now,
      };

      this.polls.set(existing.id, updated);
      return { status: 'updated', poll: clonePoll(updated) };
    });
  }
}
