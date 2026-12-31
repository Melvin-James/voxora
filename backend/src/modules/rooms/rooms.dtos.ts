import type { RoomRole, RoomWithMembershipEntity } from './rooms.types.js';

export interface RoomOwnerDto {
  id: string;
  displayName: string;
}

export interface RoomSummaryResponseDto {
  id: string;
  name: string;
  description: string | null;
  code: string;
  owner: RoomOwnerDto;
  role: RoomRole;
  memberCount: number;
  joinedAt: string;
  createdAt: string;
}

export interface RoomDetailResponseDto extends RoomSummaryResponseDto {
  updatedAt: string;
}

export interface ListMyRoomsResponseDto {
  rooms: RoomSummaryResponseDto[];
}

export interface JoinRoomResponseDto {
  room: RoomDetailResponseDto;
  alreadyMember: boolean;
}

export interface LeaveRoomResponseDto {
  roomId: string;
  left: boolean;
  deletedRoom: boolean;
}

export function toRoomSummaryResponseDto(entry: RoomWithMembershipEntity): RoomSummaryResponseDto {
  return {
    id: entry.room.id,
    name: entry.room.name,
    description: entry.room.description,
    code: entry.room.code,
    owner: {
      id: entry.owner.id,
      displayName: entry.owner.displayName,
    },
    role: entry.membership.role,
    memberCount: entry.room.memberCount,
    joinedAt: entry.membership.joinedAt.toISOString(),
    createdAt: entry.room.createdAt.toISOString(),
  };
}

export function toRoomDetailResponseDto(entry: RoomWithMembershipEntity): RoomDetailResponseDto {
  return {
    ...toRoomSummaryResponseDto(entry),
    updatedAt: entry.room.updatedAt.toISOString(),
  };
}
