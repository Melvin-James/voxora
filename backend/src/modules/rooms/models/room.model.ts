import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const roomSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 400,
      default: null,
    },
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      unique: true,
    },
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    memberCount: {
      type: Number,
      required: true,
      default: 1,
      min: 0,
    },
  },
  {
    collection: 'rooms',
    timestamps: true,
  },
);

export type RoomDocument = InferSchemaType<typeof roomSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const RoomModel: Model<RoomDocument> =
  (mongoose.models.Room as Model<RoomDocument> | undefined) ??
  mongoose.model<RoomDocument>('Room', roomSchema);
