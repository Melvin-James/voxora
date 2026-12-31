import mongoose from 'mongoose';
import {
  DuplicateRoomCodeError,
  type CreateRoomWithOwnerInput,
  type JoinRoomByCodeInput,
  type JoinRoomRepoOutcome,
  type LeaveRoomInput,
  type LeaveRoomRepoOutcome,
  type RoomEntity,
  type RoomMemberEntity,
  type RoomRepository,
  type RoomRole,
  type RoomWithMembershipEntity,
} from '../rooms.types.js';

export interface InMemoryRoomRepositoryOptions {
  resolveOwnerDisplayName?: (ownerId: string) => Promise<string | null>;
}

function cloneRoom(room: RoomEntity): RoomEntity {
  return { ...room };
}

function cloneMember(member: RoomMemberEntity): RoomMemberEntity {
  return { ...member };
}

function membershipMapKey(roomId: string, userId: string): string {
  return `${roomId}:${userId}`;
}

export class InMemoryRoomRepository implements RoomRepository {
  private readonly rooms = new Map<string, RoomEntity>();
  private readonly roomIdByCode = new Map<string, string>();
  private readonly memberships = new Map<string, RoomMemberEntity>();
  private readonly ownerDisplayNames = new Map<string, string>();
  private readonly resolveOwnerDisplayName?: (ownerId: string) => Promise<string | null>;

  // Test-only hooks for simulating transaction rollback and concurrent join races.
  public beforeInsertOwnerMembership?: (roomId: string) => Promise<void> | void;
  public beforeJoinInsertMembership?: (roomId: string, userId: string) => Promise<void> | void;

  constructor(options?: InMemoryRoomRepositoryOptions) {
    this.resolveOwnerDisplayName = options?.resolveOwnerDisplayName;
  }

  public clear(): void {
    this.rooms.clear();
    this.roomIdByCode.clear();
    this.memberships.clear();
    this.ownerDisplayNames.clear();
    this.beforeInsertOwnerMembership = undefined;
    this.beforeJoinInsertMembership = undefined;
  }

  public getRoomCount(): number {
    return this.rooms.size;
  }

  public getMemberCountForRoom(roomId: string): number {
    let count = 0;
    for (const member of this.memberships.values()) {
      if (member.roomId === roomId) {
        count += 1;
      }
    }
    return count;
  }

  private async resolveOwnerName(ownerId: string): Promise<string> {
    if (this.resolveOwnerDisplayName) {
      const resolved = await this.resolveOwnerDisplayName(ownerId);
      if (resolved) {
        this.ownerDisplayNames.set(ownerId, resolved);
        return resolved;
      }
    }
    return this.ownerDisplayNames.get(ownerId) ?? 'Room Owner';
  }

  public async createRoomWithOwner(
    input: CreateRoomWithOwnerInput,
  ): Promise<RoomWithMembershipEntity> {
    if (this.roomIdByCode.has(input.code)) {
      throw new DuplicateRoomCodeError(input.code);
    }

    const now = input.now ?? new Date();
    const roomId = new mongoose.Types.ObjectId().toString();
    const room: RoomEntity = {
      id: roomId,
      name: input.name,
      description: input.description,
      code: input.code,
      ownerId: input.ownerId,
      memberCount: 1,
      createdAt: now,
      updatedAt: now,
    };

    // Simulate transactional rollback when member insertion fails.
    this.rooms.set(roomId, room);
    this.roomIdByCode.set(input.code, roomId);
    this.ownerDisplayNames.set(input.ownerId, input.ownerDisplayName);

    try {
      if (this.beforeInsertOwnerMembership) {
        await this.beforeInsertOwnerMembership(roomId);
      }

      const memberKey = membershipMapKey(roomId, input.ownerId);
      if (this.memberships.has(memberKey)) {
        throw new Error('Duplicate owner membership');
      }

      const membership: RoomMemberEntity = {
        id: new mongoose.Types.ObjectId().toString(),
        roomId,
        userId: input.ownerId,
        role: 'owner',
        joinedAt: now,
      };
      this.memberships.set(memberKey, membership);

      return {
        room: cloneRoom(room),
        owner: {
          id: input.ownerId,
          displayName: input.ownerDisplayName,
        },
        membership: cloneMember(membership),
      };
    } catch (error) {
      this.rooms.delete(roomId);
      this.roomIdByCode.delete(input.code);
      throw error;
    }
  }

  public async listRoomsForUser(userId: string): Promise<RoomWithMembershipEntity[]> {
    const userMemberships = Array.from(this.memberships.values())
      .filter((member) => member.userId === userId)
      .sort((a, b) => b.joinedAt.getTime() - a.joinedAt.getTime());

    const results: RoomWithMembershipEntity[] = [];
    for (const membership of userMemberships) {
      const room = this.rooms.get(membership.roomId);
      if (!room) {
        continue;
      }
      const ownerDisplayName = await this.resolveOwnerName(room.ownerId);
      results.push({
        room: cloneRoom(room),
        owner: {
          id: room.ownerId,
          displayName: ownerDisplayName,
        },
        membership: cloneMember(membership),
      });
    }

    return results;
  }

  public async findRoomDetailsForMember(
    roomId: string,
    userId: string,
  ): Promise<RoomWithMembershipEntity | null> {
    const membership = this.memberships.get(membershipMapKey(roomId, userId));
    if (!membership) {
      return null;
    }

    const room = this.rooms.get(roomId);
    if (!room) {
      return null;
    }

    const ownerDisplayName = await this.resolveOwnerName(room.ownerId);
    return {
      room: cloneRoom(room),
      owner: {
        id: room.ownerId,
        displayName: ownerDisplayName,
      },
      membership: cloneMember(membership),
    };
  }

  public async findMembershipRole(roomId: string, userId: string): Promise<RoomRole | null> {
    const membership = this.memberships.get(membershipMapKey(roomId, userId));
    return membership?.role ?? null;
  }

  public async joinRoomByCode(input: JoinRoomByCodeInput): Promise<JoinRoomRepoOutcome> {
    const roomId = this.roomIdByCode.get(input.code);
    if (!roomId) {
      return { status: 'not_found' };
    }

    const room = this.rooms.get(roomId);
    if (!room) {
      return { status: 'not_found' };
    }

    const key = membershipMapKey(room.id, input.userId);
    const existing = this.memberships.get(key);
    const ownerDisplayName = await this.resolveOwnerName(room.ownerId);

    if (existing) {
      return {
        status: 'already_member',
        details: {
          room: cloneRoom(room),
          owner: {
            id: room.ownerId,
            displayName: ownerDisplayName,
          },
          membership: cloneMember(existing),
        },
      };
    }

    if (this.beforeJoinInsertMembership) {
      await this.beforeJoinInsertMembership(room.id, input.userId);
    }

    // Re-check room existence and unique membership inside atomic critical section after awaits
    // to mirror MongoDB unique (roomId, userId) constraint and transaction conflict safety.
    const latestRoom = this.rooms.get(room.id);
    if (!latestRoom) {
      return { status: 'not_found' };
    }

    const racedExisting = this.memberships.get(key);
    if (racedExisting) {
      return {
        status: 'already_member',
        details: {
          room: cloneRoom(latestRoom),
          owner: {
            id: latestRoom.ownerId,
            displayName: ownerDisplayName,
          },
          membership: cloneMember(racedExisting),
        },
      };
    }

    const now = input.now ?? new Date();
    const createdMember: RoomMemberEntity = {
      id: new mongoose.Types.ObjectId().toString(),
      roomId: latestRoom.id,
      userId: input.userId,
      role: 'member',
      joinedAt: now,
    };

    const updatedRoom: RoomEntity = {
      ...latestRoom,
      memberCount: latestRoom.memberCount + 1,
      updatedAt: now,
    };

    this.memberships.set(key, createdMember);
    this.rooms.set(latestRoom.id, updatedRoom);

    return {
      status: 'joined',
      details: {
        room: cloneRoom(updatedRoom),
        owner: {
          id: updatedRoom.ownerId,
          displayName: ownerDisplayName,
        },
        membership: cloneMember(createdMember),
      },
    };
  }

  public async leaveRoom(input: LeaveRoomInput): Promise<LeaveRoomRepoOutcome> {
    const key = membershipMapKey(input.roomId, input.userId);
    const membership = this.memberships.get(key);
    if (!membership) {
      return { status: 'not_member' };
    }

    const room = this.rooms.get(input.roomId);
    if (!room) {
      return { status: 'not_member' };
    }

    if (membership.role === 'member') {
      this.memberships.delete(key);
      this.rooms.set(room.id, {
        ...room,
        memberCount: Math.max(0, room.memberCount - 1),
        updatedAt: new Date(),
      });
      return { status: 'left', deletedRoom: false };
    }

    const otherMembersExist = Array.from(this.memberships.values()).some(
      (entry) => entry.roomId === room.id && entry.userId !== input.userId,
    );
    if (otherMembersExist || room.memberCount > 1) {
      return { status: 'owner_cannot_leave' };
    }

    this.rooms.delete(room.id);
    this.roomIdByCode.delete(room.code);
    this.memberships.delete(key);

    return { status: 'left', deletedRoom: true };
  }
}
