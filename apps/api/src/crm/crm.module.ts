import { Module } from '@nestjs/common';
import { CampaignsController, CrmController } from './crm.controller';
import { CampaignsService } from './campaigns.service';
import { CrmService } from './crm.service';
import { CustomerOptInService } from './optin.service';

/** Services only: the worker uses them too (opt-in links, campaign delivery) and has no HTTP/auth. */
@Module({
  providers: [CrmService, CampaignsService, CustomerOptInService],
  exports: [CrmService, CampaignsService, CustomerOptInService],
})
export class CrmModule {}

/** The REST API for the dashboard. */
@Module({ imports: [CrmModule], controllers: [CrmController, CampaignsController] })
export class CrmApiModule {}
