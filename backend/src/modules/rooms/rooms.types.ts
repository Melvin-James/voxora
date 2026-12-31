export type RoomRole = 'owner' | 'member';

export interface RoomEntity {
  id: string;
  name: string;
  description: string | null;
  code: string;
  ownerId: string;
  memberCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface RoomMemberEntity {
  id: string;
  roomId: string;
  userId: string;
  role: RoomRole;
  joinedAt: Date;
}

export interface RoomOwnerEntity {
  id: string;
  displayName: string;
}

export interface RoomWithMembershipEntity {
  room: RoomEntity;
  owner: RoomOwnerEntity;
  membership: RoomMemberEntity;
}

export interface CreateRoomWithOwnerInput {
  name: string;
  description: string | null;
  code: string;
  ownerId: string;
  ownerDisplayName: string;
  now?: Date;
}

export interface JoinRoomByCodeInput {
  code: string;
  userId: string;
  now?: Date;
}

export type JoinRoomRepoOutcome =
  | { status: 'not_found' }
  | { status: 'joined'; details: RoomWithMembershipEntity }
  | { status: 'already_member'; details: RoomWithMembershipEntity };

export interface LeaveRoomInput {
  roomId: string;
  userId: string;
}

export type LeaveRoomRepoOutcome =
  | { status: 'not_member' }
  | { status: 'owner_cannot_leave' }
  | { status: 'left'; deletedRoom: boolean };

/**
 * Thrown by RoomRepository when the generated room code hits MongoDB unique key constraint.
 */
export class DuplicateRoomCodeError extends Error {
  constructor(code: string) {
    super(`Room code already exists: ${code}`);
    this.name = 'DuplicateRoomCodeError';
  }
}

export interface RoomMembershipReader {
  findMembershipRole(roomId: string, userId: string): Promise<RoomRole | null>;
}

export interface RoomRepository extends RoomMembershipReader {
  createRoomWithOwner(input: CreateRoomWithOwnerInput): Promise<RoomWithMembershipEntity>;
  listRoomsForUser(userId: string): Promise<RoomWithMembershipEntity[]>;
  findRoomDetailsForMember(
    roomId: string,
    userId: string,
  ): Promise<RoomWithMembershipEntity | null>;
  joinRoomByCode(input: JoinRoomByCodeInput): Promise<JoinRoomRepoOutcome>;
  leaveRoom(input: LeaveRoomInput): Promise<LeaveRoomRepoOutcome>;
}
