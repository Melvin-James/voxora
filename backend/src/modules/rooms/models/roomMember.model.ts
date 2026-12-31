import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const roomMemberSchema = new Schema(
  {
    roomId: {
      type: Schema.Types.ObjectId,
      ref: 'Room',
      required: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    role: {
      type: String,
      enum: ['owner', 'member'],
      required: true,
    },
    joinedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    collection: 'room_members',
    timestamps: false,
  },
);

roomMemberSchema.index({ roomId: 1, userId: 1 }, { unique: true });
roomMemberSchema.index({ userId: 1, joinedAt: -1 });

export type RoomMemberDocument = InferSchemaType<typeof roomMemberSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const RoomMemberModel: Model<RoomMemberDocument> =
  (mongoose.models.RoomMember as Model<RoomMemberDocument> | undefined) ??
  mongoose.model<RoomMemberDocument>('RoomMember', roomMemberSchema);
