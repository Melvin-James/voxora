import mongoose, { type ClientSession, type PipelineStage } from 'mongoose';
import { runInMongoTransaction } from '../../../database/mongodb/mongooseClient.js';
import { UserModel } from '../../auth/models/user.model.js';
import { RoomModel, type RoomDocument } from '../models/room.model.js';
import { RoomMemberModel, type RoomMemberDocument } from '../models/roomMember.model.js';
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

interface RoomAggregationRow {
  _id: mongoose.Types.ObjectId;
  role: RoomRole;
  joinedAt: Date;
  room: {
    _id: mongoose.Types.ObjectId;
    name: string;
    description: string | null;
    code: string;
    ownerId: mongoose.Types.ObjectId;
    memberCount: number;
    createdAt: Date;
    updatedAt: Date;
  };
  owner?: {
    _id?: mongoose.Types.ObjectId;
    displayName?: string;
  };
}

class AbortedRoomDeletedError extends Error {
  constructor() {
    super('Room no longer exists');
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: number }).code === 11000,
  );
}

function isCodeDuplicateKeyError(error: unknown): boolean {
  if (!isDuplicateKeyError(error) || typeof error !== 'object' || error === null) {
    return false;
  }
  const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
  if (keyPattern && 'code' in keyPattern) {
    return true;
  }
  const message = 'message' in error ? String((error as { message?: unknown }).message) : '';
  return message.includes('code_1') || message.includes('index: code');
}

function mapRoomDoc(doc: RoomDocument): RoomEntity {
  return {
    id: doc._id.toString(),
    name: doc.name,
    description: doc.description ?? null,
    code: doc.code,
    ownerId: doc.ownerId.toString(),
    memberCount: doc.memberCount,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapRoomMemberDoc(doc: RoomMemberDocument): RoomMemberEntity {
  return {
    id: doc._id.toString(),
    roomId: doc.roomId.toString(),
    userId: doc.userId.toString(),
    role: doc.role as RoomRole,
    joinedAt: doc.joinedAt,
  };
}

function mapAggregationRow(row: RoomAggregationRow): RoomWithMembershipEntity {
  const roomId = row.room._id.toString();
  const ownerId = row.room.ownerId.toString();
  return {
    room: {
      id: roomId,
      name: row.room.name,
      description: row.room.description ?? null,
      code: row.room.code,
      ownerId,
      memberCount: row.room.memberCount,
      createdAt: row.room.createdAt,
      updatedAt: row.room.updatedAt,
    },
    owner: {
      id: ownerId,
      displayName: row.owner?.displayName ?? 'Room Owner',
    },
    membership: {
      id: row._id.toString(),
      roomId,
      userId: '',
      role: row.role,
      joinedAt: row.joinedAt,
    },
  };
}

function buildRoomMembershipPipeline(
  matchStage: Record<string, unknown>,
  options?: { sortByJoinedDesc?: boolean; limit?: number },
): PipelineStage[] {
  const pipeline: PipelineStage[] = [{ $match: matchStage }];

  if (options?.sortByJoinedDesc) {
    // Matches the { userId: 1, joinedAt: -1 } index order so MongoDB avoids an in-memory sort.
    pipeline.push({ $sort: { joinedAt: -1 } });
  }

  if (options?.limit !== undefined) {
    pipeline.push({ $limit: options.limit });
  }

  pipeline.push(
    {
      $lookup: {
        from: 'rooms',
        localField: 'roomId',
        foreignField: '_id',
        as: 'room',
      },
    },
    { $unwind: '$room' },
    {
      $lookup: {
        from: 'users',
        localField: 'room.ownerId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, displayName: 1 } }],
        as: 'owner',
      },
    },
    {
      $unwind: {
        path: '$owner',
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $project: {
        _id: 1,
        role: 1,
        joinedAt: 1,
        room: {
          _id: '$room._id',
          name: '$room.name',
          description: '$room.description',
          code: '$room.code',
          ownerId: '$room.ownerId',
          memberCount: '$room.memberCount',
          createdAt: '$room.createdAt',
          updatedAt: '$room.updatedAt',
        },
        owner: {
          _id: '$owner._id',
          displayName: '$owner.displayName',
        },
      },
    },
  );

  return pipeline;
}

export type MongoTransactionRunner = <T>(
  work: (session: ClientSession) => Promise<T>,
) => Promise<T>;

export class MongooseRoomRepository implements RoomRepository {
  constructor(private readonly runTransaction: MongoTransactionRunner = runInMongoTransaction) {}

  private async getOwnerDisplayName(
    ownerId: mongoose.Types.ObjectId,
    session?: ClientSession,
  ): Promise<string> {
    const query = UserModel.findById(ownerId).select('displayName').lean();
    if (session) {
      query.session(session);
    }
    const owner = await query.exec();
    return owner?.displayName ?? 'Room Owner';
  }

  public async createRoomWithOwner(
    input: CreateRoomWithOwnerInput,
  ): Promise<RoomWithMembershipEntity> {
    const ownerObjectId = new mongoose.Types.ObjectId(input.ownerId);
    const joinedAt = input.now ?? new Date();

    try {
      return await this.runTransaction(async (session) => {
        const roomId = new mongoose.Types.ObjectId();
        const [createdRoom] = await RoomModel.create(
          [
            {
              _id: roomId,
              name: input.name,
              description: input.description,
              code: input.code,
              ownerId: ownerObjectId,
              memberCount: 1,
            },
          ],
          { session },
        );

        const [createdMember] = await RoomMemberModel.create(
          [
            {
              roomId,
              userId: ownerObjectId,
              role: 'owner',
              joinedAt,
            },
          ],
          { session },
        );

        if (!createdRoom || !createdMember) {
          throw new Error('Failed to create room and owner membership');
        }

        return {
          room: mapRoomDoc(createdRoom),
          owner: {
            id: input.ownerId,
            displayName: input.ownerDisplayName,
          },
          membership: mapRoomMemberDoc(createdMember),
        };
      });
    } catch (error) {
      if (isCodeDuplicateKeyError(error)) {
        throw new DuplicateRoomCodeError(input.code);
      }
      throw error;
    }
  }

  public async listRoomsForUser(userId: string): Promise<RoomWithMembershipEntity[]> {
    if (!mongoose.isValidObjectId(userId)) {
      return [];
    }

    const rows = await RoomMemberModel.aggregate<RoomAggregationRow>(
      buildRoomMembershipPipeline(
        { userId: new mongoose.Types.ObjectId(userId) },
        { sortByJoinedDesc: true },
      ),
    ).exec();

    return rows.map((row) => {
      const mapped = mapAggregationRow(row);
      mapped.membership.userId = userId;
      return mapped;
    });
  }

  public async findRoomDetailsForMember(
    roomId: string,
    userId: string,
  ): Promise<RoomWithMembershipEntity | null> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(userId)) {
      return null;
    }

    const rows = await RoomMemberModel.aggregate<RoomAggregationRow>(
      buildRoomMembershipPipeline(
        {
          roomId: new mongoose.Types.ObjectId(roomId),
          userId: new mongoose.Types.ObjectId(userId),
        },
        { limit: 1 },
      ),
    ).exec();

    const row = rows[0];
    if (!row) {
      return null;
    }

    const mapped = mapAggregationRow(row);
    mapped.membership.userId = userId;
    return mapped;
  }

  public async findMembershipRole(roomId: string, userId: string): Promise<RoomRole | null> {
    if (!mongoose.isValidObjectId(roomId) || !mongoose.isValidObjectId(userId)) {
      return null;
    }

    const membership = await RoomMemberModel.findOne({
      roomId: new mongoose.Types.ObjectId(roomId),
      userId: new mongoose.Types.ObjectId(userId),
    })
      .select('role')
      .lean()
      .exec();

    if (!membership || (membership.role !== 'owner' && membership.role !== 'member')) {
      return null;
    }

    return membership.role;
  }

  public async joinRoomByCode(input: JoinRoomByCodeInput): Promise<JoinRoomRepoOutcome> {
    if (!mongoose.isValidObjectId(input.userId)) {
      return { status: 'not_found' };
    }

    const userObjectId = new mongoose.Types.ObjectId(input.userId);
    const joinedAt = input.now ?? new Date();

    try {
      return await this.runTransaction(async (session) => {
        const room = await RoomModel.findOne({ code: input.code }, null, { session }).exec();
        if (!room) {
          return { status: 'not_found' };
        }

        const existingMember = await RoomMemberModel.findOne(
          { roomId: room._id, userId: userObjectId },
          null,
          { session },
        ).exec();

        const ownerDisplayName = await this.getOwnerDisplayName(room.ownerId, session);

        if (existingMember) {
          return {
            status: 'already_member',
            details: {
              room: mapRoomDoc(room),
              owner: {
                id: room.ownerId.toString(),
                displayName: ownerDisplayName,
              },
              membership: mapRoomMemberDoc(existingMember),
            },
          };
        }

        const [createdMember] = await RoomMemberModel.create(
          [
            {
              roomId: room._id,
              userId: userObjectId,
              role: 'member',
              joinedAt,
            },
          ],
          { session },
        );

        const updatedRoom = await RoomModel.findOneAndUpdate(
          { _id: room._id },
          { $inc: { memberCount: 1 } },
          { returnDocument: 'after', session },
        ).exec();

        if (!updatedRoom || !createdMember) {
          throw new AbortedRoomDeletedError();
        }

        return {
          status: 'joined',
          details: {
            room: mapRoomDoc(updatedRoom),
            owner: {
              id: updatedRoom.ownerId.toString(),
              displayName: ownerDisplayName,
            },
            membership: mapRoomMemberDoc(createdMember),
          },
        };
      });
    } catch (error) {
      if (error instanceof AbortedRoomDeletedError) {
        return { status: 'not_found' };
      }

      if (isDuplicateKeyError(error)) {
        const roomDoc = await RoomModel.findOne({ code: input.code }).select('_id').lean().exec();
        if (!roomDoc) {
          return { status: 'not_found' };
        }
        const existing = await this.findRoomDetailsForMember(roomDoc._id.toString(), input.userId);
        if (existing) {
          return { status: 'already_member', details: existing };
        }
        return { status: 'not_found' };
      }

      throw error;
    }
  }

  public async leaveRoom(input: LeaveRoomInput): Promise<LeaveRoomRepoOutcome> {
    if (!mongoose.isValidObjectId(input.roomId) || !mongoose.isValidObjectId(input.userId)) {
      return { status: 'not_member' };
    }

    const roomObjectId = new mongoose.Types.ObjectId(input.roomId);
    const userObjectId = new mongoose.Types.ObjectId(input.userId);

    return this.runTransaction(async (session) => {
      const membership = await RoomMemberModel.findOne(
        { roomId: roomObjectId, userId: userObjectId },
        null,
        { session },
      ).exec();

      if (!membership) {
        return { status: 'not_member' };
      }

      if (membership.role === 'member') {
        const deletedMember = await RoomMemberModel.findOneAndDelete(
          { _id: membership._id, role: 'member' },
          { session },
        ).exec();

        if (!deletedMember) {
          return { status: 'not_member' };
        }

        await RoomModel.updateOne(
          { _id: roomObjectId, memberCount: { $gt: 0 } },
          { $inc: { memberCount: -1 } },
          { session },
        ).exec();

        return { status: 'left', deletedRoom: false };
      }

      const otherMembersCount = await RoomMemberModel.countDocuments({
        roomId: roomObjectId,
        userId: { $ne: userObjectId },
      })
        .session(session)
        .exec();

      if (otherMembersCount > 0) {
        return { status: 'owner_cannot_leave' };
      }

      const deletedRoom = await RoomModel.findOneAndDelete(
        { _id: roomObjectId, ownerId: userObjectId, memberCount: 1 },
        { session },
      ).exec();

      if (!deletedRoom) {
        return { status: 'owner_cannot_leave' };
      }

      await RoomMemberModel.deleteOne({ _id: membership._id }, { session }).exec();
      return { status: 'left', deletedRoom: true };
    });
  }
}
