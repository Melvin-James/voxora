import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const voteSchema = new Schema(
  {
    pollId: {
      type: Schema.Types.ObjectId,
      ref: 'Poll',
      required: true,
    },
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
    optionId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    eventSequence: {
      type: Number,
      required: true,
      min: 1,
    },
  },
  {
    collection: 'votes',
    timestamps: {
      createdAt: true,
      updatedAt: false,
    },
  },
);

voteSchema.index({ pollId: 1, userId: 1 }, { unique: true });
voteSchema.index({ pollId: 1, eventSequence: 1, optionId: 1 });

export type VoteDocument = InferSchemaType<typeof voteSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const VoteModel: Model<VoteDocument> =
  (mongoose.models.Vote as Model<VoteDocument> | undefined) ??
  mongoose.model<VoteDocument>('Vote', voteSchema);
