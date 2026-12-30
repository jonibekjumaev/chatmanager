import { Module } from '@nestjs/common';
import { RolesGuard } from '../auth/roles';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';

@Module({ controllers: [TeamController], providers: [TeamService, RolesGuard] })
export class TeamModule {}
