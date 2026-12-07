import { Body, Controller, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { OwnerAuthGuard } from '../owner/owner-auth.guard';
import { OwnerReferralService } from './owner-referrals.service';

@Controller('owner/referrals')
@UseGuards(OwnerAuthGuard)
export class OwnerReferralsController {
  constructor(private readonly referrals: OwnerReferralService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: { ownerUserId: string; organizationId: string }) {
    return { success: true, data: await this.referrals.owner(request.organizationId, request.ownerUserId) };
  }
}

@Controller('admin/owner-referrals')
@UseGuards(AdminAuthGuard)
export class AdminOwnerReferralsController {
  constructor(private readonly referrals: OwnerReferralService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Query('page') page?: string, @Query('search') search?: string, @Query('status') status?: string) {
    return { success: true, data: await this.referrals.admin(page, search, status) };
  }

  @Post(':id/complete')
  @Header('Cache-Control', 'private, no-store')
  async complete(@Param('id') id: string, @Req() request: { adminUserId: string }, @Body() body: unknown) {
    return { success: true, data: await this.referrals.complete(id, request.adminUserId, body) };
  }
}
