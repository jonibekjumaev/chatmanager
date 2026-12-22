import { Module } from '@nestjs/common';
import { CatalogSearchModule } from './catalog-search.module';
import { ImportController, ProductsController } from './catalog.controller';
import { ImportService } from './import.service';
import { ProductsService } from './products.service';

@Module({
  imports: [CatalogSearchModule],
  // ImportController first: "/products/import" must not be read as "/products/:id".
  controllers: [ImportController, ProductsController],
  providers: [ImportService, ProductsService],
})
export class CatalogModule {}
