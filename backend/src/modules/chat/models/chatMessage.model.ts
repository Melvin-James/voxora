import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const chatMessageSchema = new Schema(
  {
    roomId: {
      type: Schema.Types.ObjectId,
      ref: 'Room',
      required: true,
    },
    senderId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    content: {
      type: String,
      default: '',
      trim: true,
      maxlength: 2000,
      validate: {
        validator(this: { deletedAt?: Date | null }, value: unknown): boolean {
          if (this.deletedAt !== null && this.deletedAt !== undefined) {
            return typeof value === 'string';
          }
          return typeof value === 'string' && value.trim().length >= 1 && value.length <= 2000;
        },
        message: 'Active chat message content must be between 1 and 2000 characters',
      },
    },
    clientMessageId: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'messages',
    timestamps: true,
  },
);

chatMessageSchema.index({ roomId: 1, createdAt: -1, _id: -1 });
chatMessageSchema.index({ roomId: 1, senderId: 1, clientMessageId: 1 }, { unique: true });

export type ChatMessageDocument = InferSchemaType<typeof chatMessageSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const ChatMessageModel: Model<ChatMessageDocument> =
  (mongoose.models.ChatMessage as Model<ChatMessageDocument> | undefined) ??
  mongoose.model<ChatMessageDocument>('ChatMessage', chatMessageSchema);
