import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { FirebaseAuthGuard, type FirebaseRequest } from '../common/firebase-auth.guard';
import { SalesService } from './sales.service';

@Controller('sales')
@UseGuards(FirebaseAuthGuard)
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Post('application')
  async apply(@Req() request: FirebaseRequest, @Body() input: unknown) {
    return { success: true, data: await this.sales.apply(request, input) };
  }

  @Get('me')
  async me(@Req() request: FirebaseRequest) {
    return { success: true, data: await this.sales.me(request) };
  }

  @Get('dashboard')
  async dashboard(@Req() request: FirebaseRequest) {
    return { success: true, data: await this.sales.dashboard(request) };
  }
}

@Controller('admin/sales')
@UseGuards(AdminAuthGuard)
export class AdminSalesController {
  constructor(private readonly sales: SalesService) {}

  @Get('partners')
  async partners(@Query('search') search?: string) {
    return { success: true, data: await this.sales.listPartners(search) };
  }

  @Patch('partners/:id')
  async review(@Req() request: { adminUserId: string }, @Param('id') id: string, @Body() input: unknown) {
    return { success: true, data: await this.sales.reviewPartner(request.adminUserId, id, input) };
  }

  @Get('organizations')
  async organizations(@Query('search') search?: string) {
    return { success: true, data: await this.sales.listOrganizations(search) };
  }

  @Get('installations')
  async installations(@Query('search') search?: string) {
    return { success: true, data: await this.sales.listInstallations(search) };
  }

  @Post('installations')
  async addInstallation(@Req() request: { adminUserId: string }, @Body() input: unknown) {
    return { success: true, data: await this.sales.addInstallation(request.adminUserId, input) };
  }
}
