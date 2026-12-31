import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import {
  toRoomDetailResponseDto,
  toRoomSummaryResponseDto,
  type JoinRoomResponseDto,
  type LeaveRoomResponseDto,
  type ListMyRoomsResponseDto,
  type RoomDetailResponseDto,
} from '../rooms.dtos.js';
import {
  DuplicateRoomCodeError,
  type RoomRepository,
  type RoomWithMembershipEntity,
} from '../rooms.types.js';
import type {
  CreateRoomRequestDto,
  GetRoomParamsDto,
  JoinRoomRequestDto,
} from '../rooms.validators.js';
import { generateRoomCode } from './roomCode.service.js';

export const MAX_ROOM_CODE_GENERATION_ATTEMPTS = 5;

export interface RoomServiceDependencies {
  roomRepository: RoomRepository;
  logger: AppLogger;
  generateCodeFn?: () => string;
  nowFn?: () => Date;
  onMemberLeftRoom?: (roomId: string, userId: string) => Promise<void> | void;
}

export class RoomService {
  private readonly generateCodeFn: () => string;
  private readonly nowFn: () => Date;

  constructor(private readonly deps: RoomServiceDependencies) {
    this.generateCodeFn = deps.generateCodeFn ?? generateRoomCode;
    this.nowFn = deps.nowFn ?? (() => new Date());
  }

  public async createRoom(
    user: AuthenticatedUser,
    dto: CreateRoomRequestDto,
  ): Promise<RoomDetailResponseDto> {
    const now = this.nowFn();

    for (let attempt = 1; attempt <= MAX_ROOM_CODE_GENERATION_ATTEMPTS; attempt += 1) {
      const code = this.generateCodeFn();
      try {
        const created: RoomWithMembershipEntity =
          await this.deps.roomRepository.createRoomWithOwner({
            name: dto.name,
            description: dto.description,
            code,
            ownerId: user.userId,
            ownerDisplayName: user.displayName,
            now,
          });

        return toRoomDetailResponseDto(created);
      } catch (error) {
        if (error instanceof DuplicateRoomCodeError) {
          this.deps.logger.warn(
            { userId: user.userId, attempt },
            'Generated room code collided; retrying code generation',
          );
          continue;
        }
        throw error;
      }
    }

    this.deps.logger.error(
      { userId: user.userId, maxAttempts: MAX_ROOM_CODE_GENERATION_ATTEMPTS },
      'Exhausted room code generation retries due to unique constraint collisions',
    );
    throw new ServiceUnavailableError(
      'Unable to generate a unique room code right now. Please try again.',
      undefined,
      ERROR_CODES.ROOM_CODE_GENERATION_FAILED,
    );
  }

  public async listMyRooms(user: AuthenticatedUser): Promise<ListMyRoomsResponseDto> {
    const entries = await this.deps.roomRepository.listRoomsForUser(user.userId);
    return {
      rooms: entries.map((entry) => toRoomSummaryResponseDto(entry)),
    };
  }

  public async getRoomDetails(
    user: AuthenticatedUser,
    params: GetRoomParamsDto,
  ): Promise<RoomDetailResponseDto> {
    const details = await this.deps.roomRepository.findRoomDetailsForMember(
      params.roomId,
      user.userId,
    );
    if (!details) {
      throw new ForbiddenError(
        'You do not have access to this room',
        ERROR_CODES.ROOM_ACCESS_DENIED,
      );
    }

    return toRoomDetailResponseDto(details);
  }

  public async joinRoom(
    user: AuthenticatedUser,
    dto: JoinRoomRequestDto,
  ): Promise<JoinRoomResponseDto> {
    const outcome = await this.deps.roomRepository.joinRoomByCode({
      code: dto.code,
      userId: user.userId,
      now: this.nowFn(),
    });

    if (outcome.status === 'not_found') {
      throw new NotFoundError(
        'Room not found. Check the joining code and try again.',
        ERROR_CODES.ROOM_NOT_FOUND,
      );
    }

    return {
      room: toRoomDetailResponseDto(outcome.details),
      alreadyMember: outcome.status === 'already_member',
    };
  }

  public async leaveRoom(
    user: AuthenticatedUser,
    params: GetRoomParamsDto,
  ): Promise<LeaveRoomResponseDto> {
    const outcome = await this.deps.roomRepository.leaveRoom({
      roomId: params.roomId,
      userId: user.userId,
    });

    switch (outcome.status) {
      case 'not_member':
        throw new ForbiddenError(
          'You are not a member of this room',
          ERROR_CODES.ROOM_ACCESS_DENIED,
        );
      case 'owner_cannot_leave':
        throw new ConflictError(
          'Room owner cannot leave while other members remain in the room',
          ERROR_CODES.ROOM_OWNER_CANNOT_LEAVE,
        );
      case 'left':
        if (this.deps.onMemberLeftRoom) {
          try {
            await this.deps.onMemberLeftRoom(params.roomId, user.userId);
          } catch (error) {
            this.deps.logger.warn(
              { roomId: params.roomId, userId: user.userId, err: error },
              'Failed to execute member-left realtime cleanup hook',
            );
          }
        }
        return {
          roomId: params.roomId,
          left: true,
          deletedRoom: outcome.deletedRoom,
        };
    }
  }
}
