import { describe, expect, it } from 'vitest';
import { OtpService } from '../../src/modules/auth/services/otp.service.js';
import { PasswordService } from '../../src/modules/auth/services/password.service.js';

describe('PasswordService and OtpService', () => {
  it('hashes passwords with Argon2id, verifies valid/invalid passwords, and runs dummy verification', async () => {
    const passwordService = new PasswordService();
    const hash = await passwordService.hashPassword('StrongPass!123');

    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).not.toContain('StrongPass!123');
    await expect(passwordService.verifyPassword(hash, 'StrongPass!123')).resolves.toBe(true);
    await expect(passwordService.verifyPassword(hash, 'WrongPass!123')).resolves.toBe(false);
    await expect(passwordService.verifyPassword('malformed-hash', 'anything')).resolves.toBe(false);
    await expect(passwordService.verifyDummyPassword('anything')).resolves.toBeUndefined();
  });

  it('generates 6-digit numeric OTPs and verifies HMAC hashes bound to email and purpose', () => {
    const otpService = new OtpService('test-otp-hmac-secret-at-least-32-chars-long');

    for (let i = 0; i < 20; i += 1) {
      const code = otpService.generateNumericOtp();
      expect(code).toMatch(/^\d{6}$/);
    }

    const hashA = otpService.hashOtp('alice@example.com', 'registration', '042918');
    const hashSame = otpService.hashOtp('alice@example.com', 'registration', '042918');
    const hashOtherEmail = otpService.hashOtp('bob@example.com', 'registration', '042918');
    const hashOtherCode = otpService.hashOtp('alice@example.com', 'registration', '999999');
    const hashResetPurpose = otpService.hashOtp('alice@example.com', 'password_reset', '042918');

    expect(hashA).not.toContain('042918');
    expect(otpService.verifyOtpHash(hashA, hashSame)).toBe(true);
    expect(otpService.verifyOtpHash(hashA, hashOtherEmail)).toBe(false);
    expect(otpService.verifyOtpHash(hashA, hashOtherCode)).toBe(false);
    expect(otpService.verifyOtpHash(hashA, hashResetPurpose)).toBe(false);
    expect(otpService.verifyOtpHash(hashA, 'invalid-length')).toBe(false);
  });
});
