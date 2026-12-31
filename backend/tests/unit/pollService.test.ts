import mongoose from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { UserModel } from '../../src/modules/auth/models/user.model.js';
import type { AuthenticatedUser } from '../../src/modules/auth/auth.types.js';
import { PollModel } from '../../src/modules/polls/models/poll.model.js';
import { InMemoryPollRepository } from '../../src/modules/polls/repositories/inMemoryPoll.repository.js';
import { MongoosePollRepository } from '../../src/modules/polls/repositories/mongoosePoll.repository.js';
import { PollService } from '../../src/modules/polls/services/poll.service.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';

function makeAuthUser(id: string, displayName: string): AuthenticatedUser {
  return {
    userId: id,
    email: `${displayName.toLowerCase().replace(/\s+/g, '.')}@example.com`,
    displayName,
    authVersion: 0,
    jti: `jti-${id}`,
    iat: 1_750_000_000,
    exp: 1_750_000_900,
  };
}

describe('PollService & Repository Unit Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function setupFixture() {
    const logger = createLogger({ appName: 'voxora-poll-unit', level: 'silent' });
    const roomRepository = new InMemoryRoomRepository();
    const pollRepository = new InMemoryPollRepository();
    let clockMs = 1_750_000_000_000;
    const pollService = new PollService({
      pollRepository,
      roomMembershipReader: roomRepository,
      logger,
      nowFn: () => new Date((clockMs += 1000)),
    });

    const owner = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Alice Owner');
    const member = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Bob Member');
    const outsider = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Eve Outsider');

    const createdRoom = await roomRepository.createRoomWithOwner({
      name: 'Engineering Poll Room',
      description: null,
      code: 'VX-POLL11',
      ownerId: owner.userId,
      ownerDisplayName: owner.displayName,
    });
    await roomRepository.joinRoomByCode({
      code: 'VX-POLL11',
      userId: member.userId,
    });

    return {
      roomId: createdRoom.room.id,
      owner,
      member,
      outsider,
      roomRepository,
      pollRepository,
      pollService,
    };
  }

  it('enforces draft creation, option ID preservation during draft edits, and valid lifecycle transitions', async () => {
    const { roomId, owner, pollService } = await setupFixture();

    const draft = await pollService.createPoll(owner, roomId, {
      question: 'Favorite runtime?',
      options: ['Node.js', 'Deno', 'Bun'],
    });

    expect(draft.status).toBe('draft');
    expect(draft.publishedAt).toBeNull();
    expect(draft.closedAt).toBeNull();
    expect(draft.createdBy).toEqual({ id: owner.userId, displayName: owner.displayName });
    expect(draft.options).toHaveLength(3);
    const [nodeOpt, , bunOpt] = draft.options;
    expect(nodeOpt).toBeDefined();
    expect(bunOpt).toBeDefined();

    // Update draft preserving Node.js and Bun option IDs, removing Deno, and adding Cloudflare Workers
    const edited = await pollService.updateDraftPoll(owner, roomId, draft.id, {
      question: 'Preferred JS runtime for edge & APIs?',
      options: [
        { id: nodeOpt!.id, text: 'Node 22 LTS' },
        { id: bunOpt!.id, text: 'Bun' },
        { text: 'Cloudflare Workers' },
      ],
    });

    expect(edited.question).toBe('Preferred JS runtime for edge & APIs?');
    expect(edited.options[0]).toEqual({ id: nodeOpt!.id, text: 'Node 22 LTS' });
    expect(edited.options[1]).toEqual({ id: bunOpt!.id, text: 'Bun' });
    expect(edited.options[2]?.id).not.toBe(draft.options[1]?.id);
    expect(edited.options[2]?.text).toBe('Cloudflare Workers');

    // Reject unknown option ID on draft edit
    await expect(
      pollService.updateDraftPoll(owner, roomId, draft.id, {
        options: [
          { id: new mongoose.Types.ObjectId().toString(), text: 'Forged' },
          { text: 'Valid new' },
        ],
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    // Cannot close before publishing
    await expect(pollService.closePoll(owner, roomId, draft.id)).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_INVALID_TRANSITION,
    });

    // Publish draft -> active
    const published = await pollService.publishPoll(owner, roomId, draft.id);
    expect(published.status).toBe('active');
    expect(published.publishedAt).toBeTruthy();
    expect(published.closedAt).toBeNull();

    // Cannot edit or republish active poll
    await expect(
      pollService.updateDraftPoll(owner, roomId, draft.id, { question: 'Mutate active?' }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_NOT_EDITABLE,
    });
    await expect(pollService.publishPoll(owner, roomId, draft.id)).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_INVALID_TRANSITION,
    });

    // Close active -> closed
    const closed = await pollService.closePoll(owner, roomId, draft.id);
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toBeTruthy();

    // Closed poll cannot be edited, published/reopened, or closed again
    await expect(
      pollService.updateDraftPoll(owner, roomId, draft.id, { question: 'Mutate closed?' }),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.POLL_NOT_EDITABLE });
    await expect(pollService.publishPoll(owner, roomId, draft.id)).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_INVALID_TRANSITION,
    });
    await expect(pollService.closePoll(owner, roomId, draft.id)).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_INVALID_TRANSITION,
    });
  });

  it('enforces room membership, owner-only permissions, and cross-room poll isolation', async () => {
    const { roomId, owner, member, outsider, roomRepository, pollService } = await setupFixture();

    const otherRoom = await roomRepository.createRoomWithOwner({
      name: 'Second Room',
      description: null,
      code: 'VX-OTHR22',
      ownerId: owner.userId,
      ownerDisplayName: owner.displayName,
    });

    const poll = await pollService.createPoll(owner, roomId, {
      question: 'Weekly release day?',
      options: ['Tuesday', 'Thursday'],
    });

    // Member can list and view, but cannot mutate
    const listResult = await pollService.listRoomPolls(member, roomId, { limit: 20 });
    expect(listResult.polls).toHaveLength(1);
    const detail = await pollService.getPollDetails(member, roomId, poll.id);
    expect(detail.id).toBe(poll.id);

    await expect(
      pollService.createPoll(member, roomId, { question: 'Nope?', options: ['A', 'B'] }),
    ).rejects.toMatchObject({ statusCode: 403, code: ERROR_CODES.FORBIDDEN });
    await expect(
      pollService.updateDraftPoll(member, roomId, poll.id, { question: 'Nope?' }),
    ).rejects.toMatchObject({ statusCode: 403, code: ERROR_CODES.FORBIDDEN });
    await expect(pollService.publishPoll(member, roomId, poll.id)).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });
    await expect(pollService.closePoll(member, roomId, poll.id)).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.FORBIDDEN,
    });

    // Non-member cannot read or write
    await expect(pollService.listRoomPolls(outsider, roomId, { limit: 20 })).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });
    await expect(pollService.getPollDetails(outsider, roomId, poll.id)).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });
    await expect(
      pollService.createPoll(outsider, roomId, { question: 'Hack?', options: ['A', 'B'] }),
    ).rejects.toMatchObject({ statusCode: 403, code: ERROR_CODES.ROOM_ACCESS_DENIED });

    // Cross-room poll access is denied with 404 even when the user owns both rooms
    await expect(
      pollService.getPollDetails(owner, otherRoom.room.id, poll.id),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.POLL_NOT_FOUND });
  });

  it('prevents concurrent lifecycle races (double publish, publish vs edit, double close)', async () => {
    const { roomId, owner, pollRepository, pollService } = await setupFixture();
    const poll = await pollService.createPoll(owner, roomId, {
      question: 'Concurrent test?',
      options: ['Option A', 'Option B'],
    });

    // Concurrent publish requests: only one wins; the other fails with POLL_INVALID_TRANSITION
    let firstPaused = false;
    pollRepository.beforePublish = async () => {
      if (!firstPaused) {
        firstPaused = true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    const [pub1, pub2] = await Promise.allSettled([
      pollService.publishPoll(owner, roomId, poll.id),
      pollService.publishPoll(owner, roomId, poll.id),
    ]);
    pollRepository.beforePublish = undefined;

    const fulfilledPubs = [pub1, pub2].filter((r) => r.status === 'fulfilled');
    const rejectedPubs = [pub1, pub2].filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilledPubs).toHaveLength(1);
    expect(rejectedPubs).toHaveLength(1);
    expect(rejectedPubs[0]?.reason).toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_INVALID_TRANSITION,
    });

    // Edit racing with publish on a fresh draft
    const draft2 = await pollService.createPoll(owner, roomId, {
      question: 'Race edit vs publish?',
      options: ['Yes', 'No'],
    });
    pollRepository.beforeUpdateDraft = async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    };

    const [editResult, publishResult] = await Promise.allSettled([
      pollService.updateDraftPoll(owner, roomId, draft2.id, { question: 'Stale draft edit' }),
      pollService.publishPoll(owner, roomId, draft2.id),
    ]);
    pollRepository.beforeUpdateDraft = undefined;

    expect(publishResult.status).toBe('fulfilled');
    expect(editResult.status).toBe('rejected');
    expect((editResult as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.POLL_NOT_EDITABLE,
    });
  });

  it('MongoosePollRepository issues atomic conditional updates and batched creator lookups', async () => {
    const repo = new MongoosePollRepository();
    const roomId = new mongoose.Types.ObjectId();
    const pollId = new mongoose.Types.ObjectId();
    const creatorId = new mongoose.Types.ObjectId();
    const optId1 = new mongoose.Types.ObjectId();
    const optId2 = new mongoose.Types.ObjectId();
    const now = new Date('2026-12-31T12:00:00.000Z');

    const findOneAndUpdateSpy = vi.spyOn(PollModel, 'findOneAndUpdate').mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => null,
        }),
      }),
    } as never);

    const findOneSpy = vi.spyOn(PollModel, 'findOne').mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => ({
            status: 'active',
            options: [{ _id: optId1 }, { _id: optId2 }],
          }),
        }),
      }),
    } as never);

    const outcome = await repo.updateDraftPoll({
      roomId: roomId.toString(),
      pollId: pollId.toString(),
      options: [{ id: optId1.toString(), text: 'Keep 1' }, { text: 'Add 2' }],
    });

    expect(findOneAndUpdateSpy).toHaveBeenCalledTimes(1);
    const filterArg = findOneAndUpdateSpy.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(filterArg).toMatchObject({
      _id: pollId,
      roomId,
      status: 'draft',
    });
    expect(filterArg['options._id']).toBeDefined();
    expect(findOneSpy).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ status: 'not_draft', currentStatus: 'active' });

    // Batch creator display name resolution on listRoomPolls (1 UserModel.find instead of N queries)
    vi.spyOn(PollModel, 'find').mockReturnValue({
      sort: () => ({
        limit: () => ({
          select: () => ({
            lean: () => ({
              exec: async () => [
                {
                  _id: pollId,
                  roomId,
                  createdBy: creatorId,
                  question: 'Batch lookup poll',
                  options: [
                    { _id: optId1, text: 'One' },
                    { _id: optId2, text: 'Two' },
                  ],
                  status: 'active',
                  publishedAt: now,
                  closedAt: null,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          }),
        }),
      }),
    } as never);

    const userFindSpy = vi.spyOn(UserModel, 'find').mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => [{ _id: creatorId, displayName: 'Jordan Host' }],
        }),
      }),
    } as never);

    const listed = await repo.listRoomPolls({ roomId: roomId.toString(), limit: 20 });
    expect(userFindSpy).toHaveBeenCalledTimes(1);
    expect(listed.polls[0]?.createdBy).toEqual({
      id: creatorId.toString(),
      displayName: 'Jordan Host',
    });
  });
});
