import { Module } from '@nestjs/common';
import { NotificationsModule } from './notifications.module';
import { NotifySettingsController } from './notify-settings.controller';

@Module({ imports: [NotificationsModule], controllers: [NotifySettingsController] })
export class NotifySettingsModule {}
