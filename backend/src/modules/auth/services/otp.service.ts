import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import type { OtpPurpose } from '../auth.types.js';

export class OtpService {
  constructor(private readonly hmacSecret: string) {}

  public generateNumericOtp(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  public hashOtp(normalizedEmail: string, purpose: OtpPurpose, otp: string): string {
    return createHmac('sha256', this.hmacSecret)
      .update(`${purpose}:${normalizedEmail}:${otp}`)
      .digest('hex');
  }

  public verifyOtpHash(expectedHash: string, candidateHash: string): boolean {
    const expectedBuffer = Buffer.from(expectedHash, 'hex');
    const candidateBuffer = Buffer.from(candidateHash, 'hex');
    if (expectedBuffer.length === 0 || expectedBuffer.length !== candidateBuffer.length) {
      return false;
    }
    return timingSafeEqual(expectedBuffer, candidateBuffer);
  }
}
