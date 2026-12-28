import { BadRequestException } from '@nestjs/common';

/** Opaque cursors: base64url(JSON). Clients must not parse them. */
export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor<T>(cursor: string, guard: (v: unknown) => v is T): T {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (guard(v)) return v;
  } catch {
    /* fall through */
  }
  throw new BadRequestException('Invalid cursor');
}
