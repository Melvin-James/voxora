import { randomUUID, timingSafeEqual } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { TooManyRequestsError } from '../../../common/errors/AppError.js';
import type {
  AssertResendEligibleInput,
  IssueInitialOtpInput,
  IssuedOtpResult,
  OtpChallengeSnapshot,
  OtpPurpose,
  OtpResendMetaSnapshot,
  OtpStore,
  ReplaceOtpForResendInput,
  ReplacedOtpResult,
  RestoreReplacedOtpInput,
  VerifyOtpChallengeInput,
  VerifyOtpChallengeResult,
} from '../auth.types.js';

export function buildOtpChallengeKey(userId: string, purpose: OtpPurpose = 'registration'): string {
  return purpose === 'registration'
    ? `voxora:auth:otp:${userId}`
    : `voxora:auth:otp:${purpose}:${userId}`;
}

export function buildOtpMetaKey(userId: string, purpose: OtpPurpose = 'registration'): string {
  return purpose === 'registration'
    ? `voxora:auth:otp:meta:${userId}`
    : `voxora:auth:otp:meta:${purpose}:${userId}`;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export class InMemoryOtpStore implements OtpStore {
  private readonly challenges = new Map<string, OtpChallengeSnapshot>();
  private readonly metas = new Map<string, OtpResendMetaSnapshot>();
  private readonly nowFn: () => number;

  constructor(options?: { nowFn?: () => number }) {
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  public clear(): void {
    this.challenges.clear();
    this.metas.clear();
  }

  public getChallengeSnapshot(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): OtpChallengeSnapshot | null {
    const entry = this.challenges.get(buildOtpChallengeKey(userId, purpose));
    return entry ? { ...entry } : null;
  }

  public getMetaSnapshot(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): OtpResendMetaSnapshot | null {
    const entry = this.metas.get(buildOtpMetaKey(userId, purpose));
    return entry ? { ...entry } : null;
  }

  public async issueInitialChallenge(input: IssueInitialOtpInput): Promise<IssuedOtpResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const ttlMs = input.ttlSeconds * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const challengeId = randomUUID();
    const metaNonce = randomUUID();

    this.metas.set(buildOtpMetaKey(input.userId, input.purpose), {
      purpose: input.purpose,
      lastSentAtMs: nowMs,
      resendCount: 0,
      maxResends: input.maxResends,
      expiresAtMs,
      metaNonce,
    });

    this.challenges.set(buildOtpChallengeKey(input.userId, input.purpose), {
      otpHash: input.otpHash,
      purpose: input.purpose,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      expiresAtMs,
      createdAtMs: nowMs,
      challengeId,
    });

    return { challengeId };
  }

  public async assertResendEligible(input: AssertResendEligibleInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);
    const meta = this.metas.get(metaKey);
    if (!meta || meta.purpose !== input.purpose || meta.expiresAtMs <= nowMs) {
      return;
    }

    if (meta.resendCount >= meta.maxResends) {
      const remainingSec = Math.max(1, Math.ceil((meta.expiresAtMs - nowMs) / 1000));
      throw new TooManyRequestsError(
        'Maximum verification code resends reached. Please wait before trying again.',
        remainingSec,
        ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED,
      );
    }

    const cooldownMs = input.cooldownSeconds * 1000;
    const elapsedMs = nowMs - meta.lastSentAtMs;
    if (elapsedMs < cooldownMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
      throw new TooManyRequestsError(
        `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
        retryAfterSeconds,
        ERROR_CODES.OTP_RESEND_COOLDOWN,
      );
    }
  }

  public async replaceChallengeForResend(
    input: ReplaceOtpForResendInput,
  ): Promise<ReplacedOtpResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const ttlMs = input.ttlSeconds * 1000;
    const cooldownMs = input.cooldownSeconds * 1000;
    const newExpiresAtMs = nowMs + ttlMs;
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);

    const existingMeta = this.metas.get(metaKey);
    let previousMeta: OtpResendMetaSnapshot | null = null;
    let nextResendCount = input.initialResendCount ?? 1;

    if (
      existingMeta &&
      existingMeta.purpose === input.purpose &&
      existingMeta.expiresAtMs > nowMs
    ) {
      if (existingMeta.resendCount >= existingMeta.maxResends) {
        const remainingSec = Math.max(1, Math.ceil((existingMeta.expiresAtMs - nowMs) / 1000));
        throw new TooManyRequestsError(
          'Maximum verification code resends reached. Please wait before trying again.',
          remainingSec,
          ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED,
        );
      }

      const elapsedMs = nowMs - existingMeta.lastSentAtMs;
      if (elapsedMs < cooldownMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
        throw new TooManyRequestsError(
          `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
          retryAfterSeconds,
          ERROR_CODES.OTP_RESEND_COOLDOWN,
        );
      }

      previousMeta = { ...existingMeta };
      nextResendCount = existingMeta.resendCount + 1;
    }

    const existingChallenge = this.challenges.get(challengeKey);
    const previousChallenge =
      existingChallenge &&
      existingChallenge.purpose === input.purpose &&
      existingChallenge.expiresAtMs > nowMs
        ? { ...existingChallenge }
        : null;

    const newMetaNonce = randomUUID();
    const newChallengeId = randomUUID();

    this.metas.set(metaKey, {
      purpose: input.purpose,
      lastSentAtMs: nowMs,
      resendCount: nextResendCount,
      maxResends: input.maxResends,
      expiresAtMs: newExpiresAtMs,
      metaNonce: newMetaNonce,
    });

    this.challenges.set(challengeKey, {
      otpHash: input.otpHash,
      purpose: input.purpose,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      expiresAtMs: newExpiresAtMs,
      createdAtMs: nowMs,
      challengeId: newChallengeId,
    });

    return {
      challengeId: newChallengeId,
      metaNonce: newMetaNonce,
      previousChallenge,
      previousMeta,
    };
  }

  public async restoreReplacedChallenge(input: RestoreReplacedOtpInput): Promise<void> {
    const nowMs = input.nowMs ?? this.nowFn();
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);
    const metaKey = buildOtpMetaKey(input.userId, input.purpose);

    const currentChallenge = this.challenges.get(challengeKey);
    if (currentChallenge && currentChallenge.challengeId === input.expectedChallengeId) {
      if (input.previousChallenge && input.previousChallenge.expiresAtMs > nowMs) {
        this.challenges.set(challengeKey, { ...input.previousChallenge });
      } else {
        this.challenges.delete(challengeKey);
      }
    }

    const currentMeta = this.metas.get(metaKey);
    if (currentMeta && currentMeta.metaNonce === input.expectedMetaNonce) {
      if (input.previousMeta && input.previousMeta.expiresAtMs > nowMs) {
        this.metas.set(metaKey, { ...input.previousMeta });
      } else {
        this.metas.delete(metaKey);
      }
    }
  }

  public async verifyAndConsume(input: VerifyOtpChallengeInput): Promise<VerifyOtpChallengeResult> {
    const nowMs = input.nowMs ?? this.nowFn();
    const challengeKey = buildOtpChallengeKey(input.userId, input.purpose);
    const challenge = this.challenges.get(challengeKey);

    if (!challenge || challenge.purpose !== input.purpose) {
      return { status: 'not_found' };
    }

    if (challenge.expiresAtMs <= nowMs) {
      this.challenges.delete(challengeKey);
      return {
        status: 'expired',
        attempts: challenge.attempts,
        maxAttempts: challenge.maxAttempts,
      };
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      this.challenges.delete(challengeKey);
      return {
        status: 'attempts_exceeded',
        attempts: challenge.attempts,
        maxAttempts: challenge.maxAttempts,
      };
    }

    if (constantTimeStringEqual(challenge.otpHash, input.candidateOtpHash)) {
      this.challenges.delete(challengeKey);
      return {
        status: 'verified',
        attempts: challenge.attempts,
        maxAttempts: challenge.maxAttempts,
      };
    }

    const nextAttempts = challenge.attempts + 1;
    if (nextAttempts >= challenge.maxAttempts) {
      this.challenges.delete(challengeKey);
      return {
        status: 'attempts_exceeded',
        attempts: nextAttempts,
        maxAttempts: challenge.maxAttempts,
      };
    }

    this.challenges.set(challengeKey, {
      ...challenge,
      attempts: nextAttempts,
    });

    return {
      status: 'invalid',
      attempts: nextAttempts,
      maxAttempts: challenge.maxAttempts,
      remainingAttempts: challenge.maxAttempts - nextAttempts,
    };
  }

  public async invalidateChallenge(
    userId: string,
    purpose: OtpPurpose,
    expectedChallengeId?: string,
  ): Promise<boolean> {
    const challengeKey = buildOtpChallengeKey(userId, purpose);
    const existing = this.challenges.get(challengeKey);
    if (!existing) {
      return false;
    }

    if (expectedChallengeId !== undefined && existing.challengeId !== expectedChallengeId) {
      return false;
    }

    return this.challenges.delete(challengeKey);
  }

  public async clearResendState(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): Promise<void> {
    this.metas.delete(buildOtpMetaKey(userId, purpose));
  }

  public async invalidateForUser(
    userId: string,
    purpose: OtpPurpose = 'registration',
  ): Promise<void> {
    this.challenges.delete(buildOtpChallengeKey(userId, purpose));
    this.metas.delete(buildOtpMetaKey(userId, purpose));
  }
}
