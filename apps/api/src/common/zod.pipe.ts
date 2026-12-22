import { BadRequestException, PipeTransform } from '@nestjs/common';
import { ZodType } from 'zod';

/** Validate and coerce request data with a zod schema; 400 with field errors on failure. */
export class ZodPipe<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T, any, any>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (!r.success) {
      throw new BadRequestException({ message: 'Validation failed', errors: r.error.flatten() });
    }
    return r.data;
  }
}
