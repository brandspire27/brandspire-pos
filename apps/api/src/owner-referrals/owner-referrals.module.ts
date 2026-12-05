import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { OwnerAuthGuard } from '../owner/owner-auth.guard';
import { AdminOwnerReferralsController, OwnerReferralsController } from './owner-referrals.controller';
import { OwnerReferralService } from './owner-referrals.service';

@Module({
  controllers: [OwnerReferralsController, AdminOwnerReferralsController],
  providers: [OwnerReferralService, OwnerAuthGuard, AdminAuthGuard]
})
export class OwnerReferralsModule {}
