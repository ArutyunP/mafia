import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** ULID: 10 символов времени + 16 случайных символов (монотонность не требуется). */
export function ulid(now: number = Date.now()): string {
  const timeChars: string[] = [];
  let time = now;
  for (let index = 0; index < 10; index += 1) {
    timeChars.unshift(CROCKFORD[time % 32]!);
    time = Math.floor(time / 32);
  }
  const bytes = randomBytes(16);
  const randomChars: string[] = [];
  for (const byte of bytes) {
    randomChars.push(CROCKFORD[byte % 32]!);
  }
  return timeChars.join('') + randomChars.join('');
}
