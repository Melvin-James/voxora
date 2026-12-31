import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

const emailOtpSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    normalizedEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    purpose: {
      type: String,
      enum: ['registration'],
      required: true,
      default: 'registration',
    },
    otpHash: {
      type: String,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    attempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
    },
    resendCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    maxResends: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
    },
    lastSentAt: {
      type: Date,
      required: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'email_otps',
    timestamps: true,
  },
);

emailOtpSchema.index(
  { normalizedEmail: 1, purpose: 1 },
  {
    unique: true,
    partialFilterExpression: { consumedAt: null },
  },
);
emailOtpSchema.index({ normalizedEmail: 1, purpose: 1, createdAt: -1 });
emailOtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type EmailOtpDocument = InferSchemaType<typeof emailOtpSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const EmailOtpModel: Model<EmailOtpDocument> =
  (mongoose.models.EmailOtp as Model<EmailOtpDocument> | undefined) ??
  mongoose.model<EmailOtpDocument>('EmailOtp', emailOtpSchema);
