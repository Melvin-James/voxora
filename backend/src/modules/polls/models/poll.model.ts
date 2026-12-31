import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const pollOptionSchema = new Schema(
  {
    text: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
  },
  {
    _id: true,
  },
);

const pollSchema = new Schema(
  {
    roomId: {
      type: Schema.Types.ObjectId,
      ref: 'Room',
      required: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    question: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 200,
    },
    options: {
      type: [pollOptionSchema],
      required: true,
      validate: {
        validator: (value: unknown[]) =>
          Array.isArray(value) && value.length >= 2 && value.length <= 10,
        message: 'Poll must have between 2 and 10 options',
      },
    },
    status: {
      type: String,
      enum: ['draft', 'active', 'closed'],
      required: true,
      default: 'draft',
    },
    eventSequence: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'polls',
    timestamps: true,
  },
);

pollSchema.index({ roomId: 1, createdAt: -1, _id: -1 });
pollSchema.index({ roomId: 1, status: 1, createdAt: -1, _id: -1 });

export type PollOptionDocument = InferSchemaType<typeof pollOptionSchema> & {
  _id: mongoose.Types.ObjectId;
};

export type PollDocument = InferSchemaType<typeof pollSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const PollModel: Model<PollDocument> =
  (mongoose.models.Poll as Model<PollDocument> | undefined) ??
  mongoose.model<PollDocument>('Poll', pollSchema);
