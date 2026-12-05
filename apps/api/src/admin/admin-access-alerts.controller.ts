import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { TursoService } from '../database/turso.service';
import { AdminAuthGuard } from './admin-auth.guard';

@Controller('admin/access-alerts')
@UseGuards(AdminAuthGuard)
export class AdminAccessAlertsController {
  constructor(private readonly database: TursoService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list() {
    const result = await this.database.execute(`
      WITH pending AS (
        SELECT 'OWNER' AS kind, id, business_name AS label, created_at
        FROM owner_applications WHERE status = 'PENDING'
        UNION ALL
        SELECT 'SALES' AS kind, id, name AS label, created_at
        FROM sales_partners WHERE status = 'PENDING'
      ), recent AS (
        SELECT kind, id, label, created_at, COUNT(*) OVER () AS pending_count
        FROM pending
        ORDER BY created_at DESC, kind ASC, id DESC
        LIMIT 50
      )
      SELECT recent.*, snapshot.checked_at
      FROM (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS checked_at) snapshot
      LEFT JOIN recent ON 1 = 1
      ORDER BY created_at DESC, kind ASC, id DESC
    `);
    const first = result.rows[0];
    return {
      success: true,
      data: {
        checkedAt: String(first.checked_at),
        pendingCount: Number(first.pending_count ?? 0),
        items: result.rows.filter(row => row.id !== null).map(row => ({
          key: `${row.kind}:${row.id}`,
          kind: row.kind === 'SALES' ? 'SALES' : 'OWNER',
          label: String(row.label),
          createdAt: String(row.created_at)
        }))
      }
    };
  }
}
