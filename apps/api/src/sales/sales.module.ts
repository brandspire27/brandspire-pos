import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { FirebaseAuthGuard } from '../common/firebase-auth.guard';
import { StorageModule } from '../storage/storage.module';
import { AdminSalesController, SalesController } from './sales.controller';
import { SalesService } from './sales.service';
import { SalesPayoutAdminController, SalesPayoutController, SalesPayoutService } from './sales-payout';
import { SalesTrainingAdminController, SalesTrainingController, SalesTrainingService } from './sales-training';

@Module({
  imports: [StorageModule],
  controllers: [
    SalesController, AdminSalesController,
    SalesPayoutController, SalesPayoutAdminController,
    SalesTrainingController, SalesTrainingAdminController
  ],
  providers: [FirebaseAuthGuard, AdminAuthGuard, SalesService, SalesPayoutService, SalesTrainingService],
  exports: [SalesService]
})
export class SalesModule {}
