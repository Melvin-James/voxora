import mongoose from 'mongoose';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ConflictError } from '../../../common/errors/AppError.js';
import type {
  CreatePendingUserInput,
  CreateRefreshSessionInput,
  EmailOtpChallengeEntity,
  EmailOtpRepository,
  IssueOtpChallengeInput,
  OtpPurpose,
  RefreshSessionEntity,
  RefreshSessionRepository,
  UpdatePendingUserInput,
  UserAccountStatus,
  UserEntity,
  UserRepository,
} from '../auth.types.js';
import { EmailOtpModel, type EmailOtpDocument } from '../models/emailOtp.model.js';
import {
  RefreshSessionModel,
  type RefreshSessionDocument,
} from '../models/refreshSession.model.js';
import { UserModel, type UserDocument } from '../models/user.model.js';

function mapUserDoc(doc: UserDocument): UserEntity {
  return {
    id: doc._id.toString(),
    email: doc.email,
    normalizedEmail: doc.normalizedEmail,
    displayName: doc.displayName,
    passwordHash: doc.passwordHash,
    emailVerified: doc.emailVerified,
    emailVerifiedAt: doc.emailVerifiedAt ?? null,
    status: doc.status as UserAccountStatus,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapOtpDoc(doc: EmailOtpDocument): EmailOtpChallengeEntity {
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    normalizedEmail: doc.normalizedEmail,
    purpose: doc.purpose as OtpPurpose,
    otpHash: doc.otpHash,
    expiresAt: doc.expiresAt,
    attempts: doc.attempts,
    maxAttempts: doc.maxAttempts,
    resendCount: doc.resendCount,
    maxResends: doc.maxResends,
    lastSentAt: doc.lastSentAt,
    consumedAt: doc.consumedAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function mapSessionDoc(doc: RefreshSessionDocument): RefreshSessionEntity {
  return {
    id: doc._id.toString(),
    userId: doc.userId.toString(),
    familyId: doc.familyId,
    tokenHash: doc.tokenHash,
    expiresAt: doc.expiresAt,
    lastUsedAt: doc.lastUsedAt,
    revokedAt: doc.revokedAt ?? null,
    revokedReason: doc.revokedReason ?? null,
    replacedBySessionId: doc.replacedBySessionId ? doc.replacedBySessionId.toString() : null,
    userAgent: doc.userAgent ?? null,
    ipAddress: doc.ipAddress ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: number }).code === 11000,
  );
}

export class MongooseUserRepository implements UserRepository {
  public async findByNormalizedEmail(normalizedEmail: string): Promise<UserEntity | null> {
    const doc = await UserModel.findOne({ normalizedEmail }).select('+passwordHash').exec();
    return doc ? mapUserDoc(doc) : null;
  }

  public async findById(userId: string): Promise<UserEntity | null> {
    if (!mongoose.isValidObjectId(userId)) {
      return null;
    }
    const doc = await UserModel.findById(userId).select('+passwordHash').exec();
    return doc ? mapUserDoc(doc) : null;
  }

  public async createPendingUser(input: CreatePendingUserInput): Promise<UserEntity> {
    try {
      const doc = await UserModel.create({
        email: input.email,
        normalizedEmail: input.normalizedEmail,
        displayName: input.displayName,
        passwordHash: input.passwordHash,
        emailVerified: false,
        emailVerifiedAt: null,
        status: 'pending_verification',
      });
      return mapUserDoc(doc);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError(
          'An account with this email already exists',
          ERROR_CODES.EMAIL_ALREADY_REGISTERED,
        );
      }
      throw error;
    }
  }

  public async updatePendingUser(input: UpdatePendingUserInput): Promise<UserEntity | null> {
    if (!mongoose.isValidObjectId(input.userId)) {
      return null;
    }
    const doc = await UserModel.findOneAndUpdate(
      { _id: input.userId, emailVerified: false },
      {
        $set: {
          email: input.email,
          displayName: input.displayName,
          passwordHash: input.passwordHash,
        },
      },
      { new: true },
    )
      .select('+passwordHash')
      .exec();

    return doc ? mapUserDoc(doc) : null;
  }

  public async markEmailVerified(userId: string, verifiedAt: Date): Promise<UserEntity | null> {
    if (!mongoose.isValidObjectId(userId)) {
      return null;
    }
    const doc = await UserModel.findOneAndUpdate(
      { _id: userId, status: { $ne: 'suspended' } },
      {
        $set: {
          emailVerified: true,
          emailVerifiedAt: verifiedAt,
          status: 'active',
        },
      },
      { new: true },
    )
      .select('+passwordHash')
      .exec();

    return doc ? mapUserDoc(doc) : null;
  }

  public async deletePendingUserById(userId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(userId)) {
      return false;
    }
    const result = await UserModel.deleteOne({ _id: userId, emailVerified: false }).exec();
    return result.deletedCount > 0;
  }
}

export class MongooseEmailOtpRepository implements EmailOtpRepository {
  public async findActiveByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null> {
    const doc = await EmailOtpModel.findOne({
      normalizedEmail,
      purpose,
      consumedAt: null,
    }).exec();
    return doc ? mapOtpDoc(doc) : null;
  }

  public async findLatestByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null> {
    const doc = await EmailOtpModel.findOne({
      normalizedEmail,
      purpose,
    })
      .sort({ createdAt: -1 })
      .exec();
    return doc ? mapOtpDoc(doc) : null;
  }

  public async issueChallengeReplacingExisting(
    input: IssueOtpChallengeInput,
  ): Promise<EmailOtpChallengeEntity> {
    const doc = await EmailOtpModel.findOneAndUpdate(
      {
        normalizedEmail: input.normalizedEmail,
        purpose: input.purpose,
        consumedAt: null,
      },
      {
        $set: {
          userId: new mongoose.Types.ObjectId(input.userId),
          otpHash: input.otpHash,
          expiresAt: input.expiresAt,
          attempts: 0,
          maxAttempts: input.maxAttempts,
          resendCount: input.resendCount,
          maxResends: input.maxResends,
          lastSentAt: input.lastSentAt,
        },
        $setOnInsert: {
          normalizedEmail: input.normalizedEmail,
          purpose: input.purpose,
          consumedAt: null,
        },
      },
      {
        upsert: true,
        new: true,
      },
    ).exec();

    return mapOtpDoc(doc);
  }

  public async incrementAttemptsIfBelowMax(
    challengeId: string,
  ): Promise<EmailOtpChallengeEntity | null> {
    if (!mongoose.isValidObjectId(challengeId)) {
      return null;
    }

    const doc = await EmailOtpModel.findOneAndUpdate(
      {
        _id: challengeId,
        consumedAt: null,
        $expr: { $lt: ['$attempts', '$maxAttempts'] },
      },
      {
        $inc: { attempts: 1 },
      },
      { new: true },
    ).exec();

    return doc ? mapOtpDoc(doc) : null;
  }

  public async consumeActiveChallenge(params: {
    challengeId: string;
    otpHash: string;
    now: Date;
  }): Promise<EmailOtpChallengeEntity | null> {
    if (!mongoose.isValidObjectId(params.challengeId)) {
      return null;
    }

    const doc = await EmailOtpModel.findOneAndUpdate(
      {
        _id: params.challengeId,
        otpHash: params.otpHash,
        consumedAt: null,
        expiresAt: { $gt: params.now },
        $expr: { $lt: ['$attempts', '$maxAttempts'] },
      },
      {
        $set: { consumedAt: params.now },
      },
      { new: true },
    ).exec();

    return doc ? mapOtpDoc(doc) : null;
  }

  public async deleteById(challengeId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(challengeId)) {
      return false;
    }
    const result = await EmailOtpModel.deleteOne({ _id: challengeId }).exec();
    return result.deletedCount > 0;
  }
}

export class MongooseRefreshSessionRepository implements RefreshSessionRepository {
  public allocateSessionId(): string {
    return new mongoose.Types.ObjectId().toString();
  }

  public async create(input: CreateRefreshSessionInput): Promise<RefreshSessionEntity> {
    const id = input.id ? new mongoose.Types.ObjectId(input.id) : new mongoose.Types.ObjectId();
    const doc = await RefreshSessionModel.create({
      _id: id,
      userId: new mongoose.Types.ObjectId(input.userId),
      familyId: input.familyId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      lastUsedAt: new Date(),
      revokedAt: null,
      revokedReason: null,
      replacedBySessionId: null,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
    });
    return mapSessionDoc(doc);
  }

  public async findByTokenHash(tokenHash: string): Promise<RefreshSessionEntity | null> {
    const doc = await RefreshSessionModel.findOne({ tokenHash }).exec();
    return doc ? mapSessionDoc(doc) : null;
  }

  public async rotateSessionAtomically(params: {
    sessionId: string;
    now: Date;
    replacedBySessionId: string;
  }): Promise<RefreshSessionEntity | null> {
    if (!mongoose.isValidObjectId(params.sessionId)) {
      return null;
    }

    const doc = await RefreshSessionModel.findOneAndUpdate(
      {
        _id: params.sessionId,
        revokedAt: null,
        expiresAt: { $gt: params.now },
      },
      {
        $set: {
          revokedAt: params.now,
          revokedReason: 'rotated',
          lastUsedAt: params.now,
          replacedBySessionId: new mongoose.Types.ObjectId(params.replacedBySessionId),
        },
      },
      { new: true },
    ).exec();

    return doc ? mapSessionDoc(doc) : null;
  }

  public async revokeByTokenHash(tokenHash: string, reason: string, now: Date): Promise<boolean> {
    const result = await RefreshSessionModel.updateOne(
      { tokenHash, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: reason } },
    ).exec();
    return result.modifiedCount > 0;
  }

  public async revokeFamily(familyId: string, reason: string, now: Date): Promise<number> {
    const result = await RefreshSessionModel.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: now, revokedReason: reason } },
    ).exec();
    return result.modifiedCount;
  }

  public async revokeAllForUser(userId: string, reason: string, now: Date): Promise<number> {
    if (!mongoose.isValidObjectId(userId)) {
      return 0;
    }
    const result = await RefreshSessionModel.updateMany(
      { userId: new mongoose.Types.ObjectId(userId), revokedAt: null },
      { $set: { revokedAt: now, revokedReason: reason } },
    ).exec();
    return result.modifiedCount;
  }
}
