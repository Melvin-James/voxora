import { randomInt } from 'node:crypto';
import { ROOM_VALIDATION_RULES } from '../rooms.validators.js';

// Unambiguous uppercase alphanumeric set omitting 0/O and 1/I/L for human sharing.
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generateRoomCode(): string {
  let suffix = '';
  for (let i = 0; i < ROOM_VALIDATION_RULES.CODE_RANDOM_LENGTH; i += 1) {
    suffix += ROOM_CODE_ALPHABET[randomInt(0, ROOM_CODE_ALPHABET.length)];
  }
  return `${ROOM_VALIDATION_RULES.CODE_PREFIX}${suffix}`;
}
