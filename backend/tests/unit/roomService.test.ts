import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../src/modules/auth/auth.types.js';
import { RoomMemberModel } from '../../src/modules/rooms/models/roomMember.model.js';
import { RoomModel } from '../../src/modules/rooms/models/room.model.js';
import { InMemoryRoomRepository } from '../../src/modules/rooms/repositories/inMemoryRoom.repository.js';
import { MongooseRoomRepository } from '../../src/modules/rooms/repositories/mongooseRoom.repository.js';
import {
  MAX_ROOM_CODE_GENERATION_ATTEMPTS,
  RoomService,
} from '../../src/modules/rooms/services/room.service.js';

function makeAuthUser(id: string, displayName: string): AuthenticatedUser {
  return {
    userId: id,
    email: `${displayName.toLowerCase().replace(/\s+/g, '.')}@example.com`,
    displayName,
    authVersion: 0,
    jti: `jti-${id}`,
    iat: 1_700_000_000,
    exp: 1_700_000_900,
  };
}

describe('RoomService Unit Tests', () => {
  it('creates rooms with owner membership and retries bounded room code collisions', async () => {
    const logger = createLogger({ appName: 'voxora-room-unit', level: 'silent' });
    const roomRepository = new InMemoryRoomRepository();
    const userA = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Alex Rivera');
    const userB = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Jordan Lee');

    const codes = ['VX-AAAAAA', 'VX-AAAAAA', 'VX-BBBBBB', 'VX-CCCCCC'];
    let idx = 0;
    const roomService = new RoomService({
      roomRepository,
      logger,
      generateCodeFn: () => codes[idx++] ?? 'VX-ZZZZZZ',
    });

    const firstRoom = await roomService.createRoom(userA, {
      name: 'First Room',
      description: 'First room notes',
    });
    expect(firstRoom.code).toBe('VX-AAAAAA');
    expect(firstRoom.role).toBe('owner');
    expect(firstRoom.memberCount).toBe(1);
    expect(firstRoom.owner).toEqual({ id: userA.userId, displayName: 'Alex Rivera' });

    // Second creation collides on VX-AAAAAA once, retries automatically, and succeeds with VX-BBBBBB
    const secondRoom = await roomService.createRoom(userB, {
      name: 'Second Room',
      description: null,
    });
    expect(secondRoom.code).toBe('VX-BBBBBB');

    // Exhausting MAX_ROOM_CODE_GENERATION_ATTEMPTS throws 503 ROOM_CODE_GENERATION_FAILED
    const alwaysCollidingService = new RoomService({
      roomRepository,
      logger,
      generateCodeFn: () => 'VX-AAAAAA',
    });

    await expect(
      alwaysCollidingService.createRoom(userB, { name: 'Impossible Room', description: null }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.ROOM_CODE_GENERATION_FAILED,
    });
    expect(MAX_ROOM_CODE_GENERATION_ATTEMPTS).toBe(5);
  });

  it('rolls back room creation if owner membership insertion fails', async () => {
    const logger = createLogger({ appName: 'voxora-room-unit', level: 'silent' });
    const roomRepository = new InMemoryRoomRepository();
    const roomService = new RoomService({
      roomRepository,
      logger,
      generateCodeFn: () => 'VX-ROLLBK',
    });

    roomRepository.beforeInsertOwnerMembership = async () => {
      throw new Error('Simulated transaction failure during RoomMember insert');
    };

    const userA = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Alex');
    await expect(
      roomService.createRoom(userA, { name: 'Aborted Room', description: null }),
    ).rejects.toThrow('Simulated transaction failure');

    expect(roomRepository.getRoomCount()).toBe(0);
    roomRepository.beforeInsertOwnerMembership = undefined;

    // Code VX-ROLLBK was cleanly released and can still be created
    const recovered = await roomService.createRoom(userA, {
      name: 'Recovered Room',
      description: null,
    });
    expect(recovered.code).toBe('VX-ROLLBK');
  });

  it('enforces duplicate membership idempotency, non-member access denial, and owner leave rules', async () => {
    const logger = createLogger({ appName: 'voxora-room-unit', level: 'silent' });
    const roomRepository = new InMemoryRoomRepository();
    const roomService = new RoomService({ roomRepository, logger });

    const owner = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Owner');
    const member = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Member');
    const outsider = makeAuthUser(new mongoose.Types.ObjectId().toString(), 'Outsider');

    const created = await roomService.createRoom(owner, {
      name: 'Architecture Review',
      description: 'Specs and tradeoffs',
    });

    // Outsider cannot read room details or leave
    await expect(
      roomService.getRoomDetails(outsider, { roomId: created.id }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });
    await expect(roomService.leaveRoom(outsider, { roomId: created.id })).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });

    // Invalid code returns 404 ROOM_NOT_FOUND
    await expect(roomService.joinRoom(member, { code: 'VX-NOTFND' })).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.ROOM_NOT_FOUND,
    });

    // Member joins -> role 'member', memberCount = 2
    const joined = await roomService.joinRoom(member, { code: created.code });
    expect(joined.alreadyMember).toBe(false);
    expect(joined.room.role).toBe('member');
    expect(joined.room.memberCount).toBe(2);

    // Joining same room again returns alreadyMember: true without duplicating membership
    const rejoined = await roomService.joinRoom(member, { code: created.code });
    expect(rejoined.alreadyMember).toBe(true);
    expect(rejoined.room.memberCount).toBe(2);
    expect(roomRepository.getMemberCountForRoom(created.id)).toBe(2);

    // Owner cannot leave while member remains
    await expect(roomService.leaveRoom(owner, { roomId: created.id })).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.ROOM_OWNER_CANNOT_LEAVE,
    });

    // Member leaves cleanly
    const memberLeave = await roomService.leaveRoom(member, { roomId: created.id });
    expect(memberLeave).toEqual({
      roomId: created.id,
      left: true,
      deletedRoom: false,
    });

    // Repeated member leave returns 403 ROOM_ACCESS_DENIED
    await expect(roomService.leaveRoom(member, { roomId: created.id })).rejects.toMatchObject({
      statusCode: 403,
      code: ERROR_CODES.ROOM_ACCESS_DENIED,
    });

    // Sole remaining owner leaves -> deletes room atomically
    const ownerLeave = await roomService.leaveRoom(owner, { roomId: created.id });
    expect(ownerLeave).toEqual({
      roomId: created.id,
      left: true,
      deletedRoom: true,
    });
    expect(roomRepository.getRoomCount()).toBe(0);
  });

  it('recovers from Mongoose duplicate-key collisions on room creation and concurrent join', async () => {
    const ownerId = new mongoose.Types.ObjectId().toString();
    const userId = new mongoose.Types.ObjectId().toString();
    const roomId = new mongoose.Types.ObjectId();

    // 1. Code duplicate key (11000) maps to DuplicateRoomCodeError cleanly
    const dupCodeRepo = new MongooseRoomRepository(async () => {
      throw Object.assign(new Error('E11000 duplicate key error index: code_1'), {
        code: 11000,
        keyPattern: { code: 1 },
      });
    });

    await expect(
      dupCodeRepo.createRoomWithOwner({
        name: 'Collided',
        description: null,
        code: 'VX-DUPKEY',
        ownerId,
        ownerDisplayName: 'Alex',
      }),
    ).rejects.toThrow(/Room code already exists/);

    // 2. Concurrent join duplicate key (11000) on (roomId, userId) resolves idempotently to already_member
    const repoWithConcurrentDup = new MongooseRoomRepository(async () => {
      throw Object.assign(new Error('E11000 duplicate key error index: roomId_1_userId_1'), {
        code: 11000,
        keyPattern: { roomId: 1, userId: 1 },
      });
    });

    const roomFindOneSpy = vi.spyOn(RoomModel, 'findOne').mockReturnValueOnce({
      select: () => ({
        lean: () => ({
          exec: async () => ({ _id: roomId }),
        }),
      }),
    } as never);

    const aggSpy = vi.spyOn(RoomMemberModel, 'aggregate').mockReturnValueOnce({
      exec: async () => [
        {
          _id: new mongoose.Types.ObjectId(),
          role: 'member',
          joinedAt: new Date('2026-12-31T10:00:00.000Z'),
          room: {
            _id: roomId,
            name: 'Concurrent Room',
            description: null,
            code: 'VX-CONCUR',
            ownerId: new mongoose.Types.ObjectId(ownerId),
            memberCount: 2,
            createdAt: new Date('2026-12-31T09:55:00.000Z'),
            updatedAt: new Date('2026-12-31T10:00:00.000Z'),
          },
          owner: {
            _id: new mongoose.Types.ObjectId(ownerId),
            displayName: 'Owner Name',
          },
        },
      ],
    } as never);

    const joinRes = await repoWithConcurrentDup.joinRoomByCode({
      code: 'VX-CONCUR',
      userId,
    });
    expect(joinRes.status).toBe('already_member');
    if (joinRes.status === 'already_member') {
      expect(joinRes.details.room.memberCount).toBe(2);
    }

    roomFindOneSpy.mockRestore();
    aggSpy.mockRestore();
  });
});
