import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { QuietDaysService } from './quiet-days.service';

// Notifications « journée calme » pour l'admin (voir QuietDaysService).
@Module({
  imports: [PushModule],
  providers: [QuietDaysService],
})
export class QuietDaysModule {}
