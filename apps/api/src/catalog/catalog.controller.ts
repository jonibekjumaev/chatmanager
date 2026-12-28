import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put,
  Query, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { basename } from 'node:path';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { ImportService } from './import.service';
import { LIMITS, parsePrice } from './normalize';
import { MAX_FILE_BYTES } from './parse';
import { ProductInput, ProductsService } from './products.service';

const owner = (a: AuthContext) => {
  if (a.role !== 'owner') throw new ForbiddenException('Only the owner can change the catalog');
};

// ---------- import ----------
const MappingBody = z.object({ mapping: z.record(z.string(), z.number().int().nullable()) });
const CommitBody = z
  .object({ skipInvalid: z.boolean().default(false), missing: z.enum(['keep', 'unavailable']).default('keep') })
  .default({});

@UseGuards(AuthGuard)
@Throttle({ default: { limit: 30, ttl: 60_000 } })
@Controller('products/import')
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  /** Upload an Excel (.xlsx) or CSV file. Returns a preview; nothing is saved to the catalog yet. */
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0 } }))
  create(@Auth() a: AuthContext, @UploadedFile() file?: Express.Multer.File) {
    owner(a);
    if (!file) throw new BadRequestException('Send the file in the "file" field');
    // The browser controls the file name: keep only a harmless display name.
    const filename = basename(file.originalname).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 200) || 'catalog';
    return this.imports.create(a.tenantId, a.userId, filename, file.buffer);
  }

  @Get(':id')
  get(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    return this.imports.get(a.tenantId, id);
  }

  @Put(':id/mapping')
  mapping(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MappingBody)) body: z.infer<typeof MappingBody>) {
    owner(a);
    return this.imports.setMapping(a.tenantId, id, body.mapping);
  }

  @Post(':id/commit')
  @HttpCode(200)
  commit(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CommitBody)) body: z.infer<typeof CommitBody>) {
    owner(a);
    return this.imports.commit(a.tenantId, id, body);
  }
}

// ---------- products ----------
const text = (max: number) => z.string().trim().min(1).max(max);
const list = (lower = false) =>
  z
    .array(text(LIMITS.listItemLength).transform((v) => (lower ? v.toLowerCase() : v)))
    .max(LIMITS.listItems);
const Price = z
  .union([z.string(), z.number()])
  .transform((v, ctx) => {
    const p = parsePrice(String(v));
    if (p === null) ctx.addIssue({ code: 'custom', message: 'Not a valid price' });
    return p as string;
  });
const ProductBody = z.object({
  name: text(LIMITS.name),
  sku: text(LIMITS.sku).nullish(),
  category: text(LIMITS.category).nullish(),
  price: Price.nullish(),
  description: text(LIMITS.description).nullish(),
  sizes: list().nullish(),
  ingredients: list(true).nullish(),
  /** null = unknown. An empty list means "the shop states there are none". */
  allergens: list(true).nullish(),
  tags: list(true).nullish(),
  images: z.array(z.string().url().max(LIMITS.url).regex(/^https?:\/\//i)).max(LIMITS.listItems).nullish(),
  isAvailable: z.boolean().optional(),
}).strict(); // unknown fields are a client bug: say so
const PatchBody = ProductBody.partial();
const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(300).optional(),
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(100).optional(),
  available: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

@UseGuards(AuthGuard)
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService, private readonly imports: ImportService) {}

  @Get()
  list(@Auth() a: AuthContext, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.products.list(a.tenantId, q);
  }

  /** Re-embed everything that is out of date (after switching the embeddings model, or if a job was lost). */
  @Post('reindex')
  @HttpCode(202)
  async reindex(@Auth() a: AuthContext) {
    owner(a);
    return { queued: await this.imports.queueEmbedding(a.tenantId) };
  }

  @Get(':id')
  get(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(a.tenantId, id);
  }

  @Post()
  create(@Auth() a: AuthContext, @Body(new ZodPipe(ProductBody)) body: z.infer<typeof ProductBody>) {
    owner(a);
    return this.products.create(a.tenantId, body as ProductInput);
  }

  /** Staff (role "agent") may only switch availability; everything else is the owner's. */
  @Patch(':id')
  update(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PatchBody)) body: z.infer<typeof PatchBody>) {
    const onlyAvailability = Object.keys(body).every((k) => k === 'isAvailable');
    if (!onlyAvailability) owner(a);
    return this.products.update(a.tenantId, id, body as Partial<ProductInput>);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    await this.products.remove(a.tenantId, id);
  }
}
