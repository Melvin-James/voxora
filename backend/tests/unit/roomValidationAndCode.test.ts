import mongoose from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import { RoomModel } from '../../src/modules/rooms/models/room.model.js';
import { RoomMemberModel } from '../../src/modules/rooms/models/roomMember.model.js';
import {
  toRoomDetailResponseDto,
  toRoomSummaryResponseDto,
} from '../../src/modules/rooms/rooms.dtos.js';
import {
  createRoomBodySchema,
  joinRoomBodySchema,
  normalizeRoomCode,
  roomIdParamsSchema,
} from '../../src/modules/rooms/rooms.validators.js';
import {
  generateRoomCode,
  ROOM_CODE_ALPHABET,
} from '../../src/modules/rooms/services/roomCode.service.js';

describe('Room Validation, Code Generation, DTO Mapping & Mongoose Schemas', () => {
  it('validates and normalizes CreateRoomRequestDto, JoinRoomRequestDto, and GetRoomParamsDto strictly', () => {
    const validCreate = createRoomBodySchema.safeParse({
      name: '  Product Townhall  ',
      description: '  Weekly Q&A and live polls  ',
    });
    expect(validCreate).toMatchObject({
      success: true,
      data: {
        name: 'Product Townhall',
        description: 'Weekly Q&A and live polls',
      },
    });

    const emptyDesc = createRoomBodySchema.safeParse({
      name: 'Sprint Retro',
      description: '   ',
    });
    expect(emptyDesc).toMatchObject({
      success: true,
      data: {
        name: 'Sprint Retro',
        description: null,
      },
    });

    expect(createRoomBodySchema.safeParse({ name: 'A' }).success).toBe(false);
    expect(createRoomBodySchema.safeParse({ name: 'A'.repeat(81) }).success).toBe(false);
    expect(
      createRoomBodySchema.safeParse({
        name: 'Valid Name',
        description: 'A'.repeat(401),
      }).success,
    ).toBe(false);
    expect(
      createRoomBodySchema.safeParse({
        name: 'Valid Name',
        ownerId: 'spoofed',
      }).success,
    ).toBe(false);

    // Room code normalization
    expect(normalizeRoomCode('  vx-7k9p2m ')).toBe('VX-7K9P2M');
    expect(normalizeRoomCode('vx7k9p2m')).toBe('VX-7K9P2M');
    expect(normalizeRoomCode('vx 7k9p2m')).toBe('VX-7K9P2M');

    expect(joinRoomBodySchema.safeParse({ code: '  vx7k9p2m  ' })).toMatchObject({
      success: true,
      data: { code: 'VX-7K9P2M' },
    });

    for (const invalidCode of ['', '7K9P2M', 'VX-123', 'VX-1234567', 'VX-12$456']) {
      expect(joinRoomBodySchema.safeParse({ code: invalidCode }).success).toBe(false);
    }

    const validId = new mongoose.Types.ObjectId().toString();
    expect(roomIdParamsSchema.safeParse({ roomId: ` ${validId} ` })).toMatchObject({
      success: true,
      data: { roomId: validId },
    });
    expect(roomIdParamsSchema.safeParse({ roomId: 'not-an-object-id' }).success).toBe(false);
  });

  it('generates cryptographically random codes using unambiguous alphabet without Math.random', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random');
    const generated = new Set<string>();

    for (let i = 0; i < 300; i += 1) {
      const code = generateRoomCode();
      expect(code).toMatch(/^VX-[A-Z0-9]{6}$/);
      const suffix = code.slice(3);
      for (const char of suffix) {
        expect(ROOM_CODE_ALPHABET).toContain(char);
        expect('01ILO').not.toContain(char);
      }
      generated.add(code);
    }

    expect(generated.size).toBeGreaterThanOrEqual(298);
    expect(mathRandomSpy).not.toHaveBeenCalled();
    mathRandomSpy.mockRestore();
  });

  it('defines expected Room and RoomMember Mongoose indexes without overlapping redundancy and safe DTO mapping', () => {
    const roomIndexes = RoomModel.schema.indexes();
    expect(roomIndexes.find(([fields]) => fields.code === 1)?.[1]?.unique).toBe(true);
    expect(roomIndexes.find(([fields]) => fields.ownerId === 1)).toBeDefined();

    const memberIndexes = RoomMemberModel.schema.indexes();
    const uniquePair = memberIndexes.find(([fields]) => fields.roomId === 1 && fields.userId === 1);
    expect(uniquePair?.[1]?.unique).toBe(true);

    const listingIndex = memberIndexes.find(
      ([fields]) => fields.userId === 1 && fields.joinedAt === -1,
    );
    expect(listingIndex).toBeDefined();
    expect(memberIndexes).toHaveLength(2);

    const now = new Date('2026-12-31T10:00:00.000Z');
    const entry = {
      room: {
        id: 'room-1',
        name: 'Team Sync',
        description: null,
        code: 'VX-7K9P2M',
        ownerId: 'owner-1',
        memberCount: 3,
        createdAt: now,
        updatedAt: now,
      },
      owner: {
        id: 'owner-1',
        displayName: 'Alex',
      },
      membership: {
        id: 'member-1',
        roomId: 'room-1',
        userId: 'user-2',
        role: 'member' as const,
        joinedAt: now,
      },
    };

    const summaryDto = toRoomSummaryResponseDto(entry);
    const detailDto = toRoomDetailResponseDto(entry);

    expect(summaryDto).toEqual({
      id: 'room-1',
      name: 'Team Sync',
      description: null,
      code: 'VX-7K9P2M',
      owner: { id: 'owner-1', displayName: 'Alex' },
      role: 'member',
      memberCount: 3,
      joinedAt: '2026-12-31T10:00:00.000Z',
      createdAt: '2026-12-31T10:00:00.000Z',
    });
    expect(detailDto.updatedAt).toBe('2026-12-31T10:00:00.000Z');
    expect('_id' in summaryDto).toBe(false);
    expect('__v' in summaryDto).toBe(false);
  });
});
