import { Module } from '@nestjs/common';
import { AdminAuthGuard } from './admin-auth.guard';
import { AdminAccessAlertsController } from './admin-access-alerts.controller';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [PaymentsModule],
  controllers: [AdminController, AdminAccessAlertsController],
  providers: [AdminAuthGuard, AdminService]
})
export class AdminModule {}
