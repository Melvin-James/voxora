import argon2 from 'argon2';

// Pre-computed Argon2id dummy hash used to equalize login latency for unknown emails.
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$YWFhYWFhYWFhYWFhYWFhYQ$0N6X1L6f8B0w8V1X9sE0p9uS3m6p7fW3n0v9m7N2d1E';

export class PasswordService {
  public async hashPassword(plaintext: string): Promise<string> {
    return argon2.hash(plaintext, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  public async verifyPassword(hash: string, plaintext: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plaintext);
    } catch {
      return false;
    }
  }

  public async verifyDummyPassword(plaintext: string): Promise<void> {
    await this.verifyPassword(DUMMY_ARGON2_HASH, plaintext);
  }
}
