import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, Patch, Post, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AdminAuthGuard } from '../admin/admin-auth.guard';
import { FirebaseAuthGuard, type FirebaseRequest } from '../common/firebase-auth.guard';
import { TursoService } from '../database/turso.service';
import { R2Service, SALES_VIDEO_MAX_BYTES } from '../storage/r2.service';
import { SalesService } from './sales.service';

const watchSessionMs = 40 * 60_000;
const uploadFields = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(1000).optional().default(''),
  required: z.enum(['true', 'false']),
  durationSeconds: z.coerce.number().int().min(5).max(1800)
}).strict();
const publishFields = z.object({ published: z.boolean() }).strict();
const playbackFields = z.object({ sessionId: z.string().uuid() }).strict();
type AdminRequest = { adminUserId: string };
type VideoUpload = { buffer: Buffer; mimetype: string };

function trainingId(id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new BadRequestException('Invalid training video.');
  return id;
}

@Injectable()
export class SalesTrainingService {
  constructor(private readonly database: TursoService, private readonly storage: R2Service, private readonly sales: SalesService) {}

  async ownList(request: FirebaseRequest) {
    const partner = await this.sales.assertApproved(request);
    const result = await this.database.execute(
      `SELECT t.id, t.title, t.description, t.required, t.duration_seconds AS durationSeconds, c.completed_at AS completedAt
       FROM sales_training t LEFT JOIN sales_training_completion c ON c.training_id = t.id AND c.partner_id = ?
       WHERE t.published = 1 ORDER BY t.required DESC, t.created_at DESC`, [partner.id]);
    return { items: result.rows.map(row => ({ ...row, required: row.required === 1 })) };
  }

  async adminList() {
    const result = await this.database.execute(
      `SELECT t.id, t.title, t.description, t.required, t.published, t.duration_seconds AS durationSeconds,
         (SELECT COUNT(*) FROM sales_training_completion c WHERE c.training_id = t.id) AS completedCount
       FROM sales_training t ORDER BY t.created_at DESC`);
    return { items: result.rows.map(row => ({ ...row, required: row.required === 1, published: row.published === 1 })) };
  }

  async upload(adminId: string, fields: unknown, video?: VideoUpload) {
    const parsed = uploadFields.safeParse(fields);
    if (!parsed.success) throw new BadRequestException('Enter a title and choose an MP4 video between 5 seconds and 30 minutes.');
    if (!video || video.mimetype !== 'video/mp4') throw new BadRequestException('Choose an MP4 video.');
    const { title, description, required, durationSeconds } = parsed.data;
    const id = randomUUID();
    const key = await this.storage.uploadSalesTrainingVideo(id, video.buffer);
    try {
      await this.database.transaction(async tx => {
        await tx.execute({
          sql: `INSERT INTO sales_training(id, title, description, object_key, duration_seconds, required, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [id, title, description, key, durationSeconds, required === 'true' ? 1 : 0, adminId]
        });
        await tx.execute({
          sql: `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id)
                VALUES (?, ?, 'ADMIN', 'SALES_TRAINING_UPLOADED', 'sales_training', ?)`, args: [randomUUID(), adminId, id]
        });
      });
    } catch (error) {
      // A failed database write owns only this newly generated object. Keep it
      // if the write committed but the response was lost.
      try {
        const existing = await this.database.execute('SELECT 1 FROM sales_training WHERE id = ?', [id]);
        if (!existing.rows.length) await this.storage.removeSalesTrainingObject(key);
        else return { id };
      } catch { /* A storage or database outage can leave a private orphan. */ }
      throw error;
    }
    return { id };
  }

  async publish(adminId: string, id: string, fields: unknown) {
    const parsed = publishFields.safeParse(fields);
    if (!parsed.success) throw new BadRequestException('Choose whether to publish the training video.');
    const published = parsed.data.published;
    await this.database.transaction(async tx => {
      const result = await tx.execute({ sql: 'UPDATE sales_training SET published = ? WHERE id = ?', args: [Number(published), trainingId(id)] });
      if (!result.rowsAffected) throw new NotFoundException('Training video unavailable.');
      if (!published) await tx.execute({ sql: 'DELETE FROM sales_training_playback WHERE training_id = ?', args: [id] });
      await tx.execute({
        sql: `INSERT INTO audit_logs(id, actor_user_id, actor_role, action, entity_type, entity_id, summary)
              VALUES (?, ?, 'ADMIN', 'SALES_TRAINING_VISIBILITY_CHANGED', 'sales_training', ?, ?)`,
        args: [randomUUID(), adminId, id, JSON.stringify({ published })]
      });
    });
    return { id, published };
  }

  async play(request: FirebaseRequest, id: string) {
    const partner = await this.sales.assertApproved(request);
    const result = await this.database.execute('SELECT object_key FROM sales_training WHERE id = ? AND published = 1', [trainingId(id)]);
    if (!result.rows.length) throw new NotFoundException('Training video unavailable.');
    const url = await this.storage.createSalesTrainingUrl(String(result.rows[0].object_key));
    const sessionId = randomUUID();
    const openedAt = new Date().toISOString();
    const saved = await this.database.execute(
      `INSERT INTO sales_training_playback(partner_id, training_id, id, opened_at)
       SELECT p.id, t.id, ?, ? FROM sales_partners p, sales_training t
       WHERE p.id = ? AND p.status = 'APPROVED' AND t.id = ? AND t.published = 1
       ON CONFLICT(partner_id, training_id) DO UPDATE SET id = excluded.id, opened_at = excluded.opened_at`,
      [sessionId, openedAt, partner.id, id]);
    if (!saved.rowsAffected) throw new NotFoundException('Training video unavailable.');
    return { url, sessionId };
  }

  async complete(request: FirebaseRequest, id: string, input: unknown) {
    const partner = await this.sales.assertApproved(request);
    const parsed = playbackFields.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Open and watch the training before completing it.');
    const lessonId = trainingId(id);
    return this.database.transaction(async tx => {
      const previous = await tx.execute({ sql: 'SELECT completed_at FROM sales_training_completion WHERE partner_id = ? AND training_id = ?', args: [partner.id, lessonId] });
      if (previous.rows[0]) return { completedAt: previous.rows[0].completed_at };
      const result = await tx.execute({
        sql: `SELECT p.opened_at, t.duration_seconds FROM sales_training_playback p
              JOIN sales_training t ON t.id = p.training_id AND t.published = 1
              JOIN sales_partners s ON s.id = p.partner_id AND s.status = 'APPROVED'
              WHERE p.partner_id = ? AND p.training_id = ? AND p.id = ?`, args: [partner.id, lessonId, parsed.data.sessionId]
      });
      const playback = result.rows[0];
      const elapsed = Date.now() - Date.parse(String(playback?.opened_at));
      const minimum = Math.max(0, Number(playback?.duration_seconds) * 1000 - 1000);
      if (!playback || !Number.isFinite(elapsed) || elapsed < minimum || elapsed > watchSessionMs) {
        throw new ConflictException('Watch the training to the end. Reopen the video if the session has expired.');
      }
      const completedAt = new Date().toISOString();
      await tx.execute({ sql: 'INSERT INTO sales_training_completion(partner_id, training_id, completed_at) VALUES (?, ?, ?)', args: [partner.id, lessonId, completedAt] });
      await tx.execute({ sql: 'DELETE FROM sales_training_playback WHERE partner_id = ? AND training_id = ?', args: [partner.id, lessonId] });
      return { completedAt };
    });
  }
}

@Controller('sales/training')
@UseGuards(FirebaseAuthGuard)
export class SalesTrainingController {
  constructor(private readonly training: SalesTrainingService) {}
  @Get() async list(@Req() request: FirebaseRequest) { return { success: true, data: await this.training.ownList(request) }; }
  @Post(':id/play') async play(@Req() request: FirebaseRequest, @Param('id') id: string) {
    return { success: true, data: await this.training.play(request, id) };
  }
  @Post(':id/complete') async complete(@Req() request: FirebaseRequest, @Param('id') id: string, @Body() input: unknown) {
    return { success: true, data: await this.training.complete(request, id, input) };
  }
}

@Controller('admin/sales/training')
@UseGuards(AdminAuthGuard)
export class SalesTrainingAdminController {
  constructor(private readonly training: SalesTrainingService) {}
  @Get() async list() { return { success: true, data: await this.training.adminList() }; }
  @Post()
  @UseInterceptors(FileInterceptor('video', { limits: { fileSize: SALES_VIDEO_MAX_BYTES, files: 1, fields: 4, parts: 6, fieldSize: 8192 } }))
  async upload(@Req() request: AdminRequest, @Body() fields: unknown, @UploadedFile() video?: VideoUpload) {
    return { success: true, data: await this.training.upload(request.adminUserId, fields, video) };
  }
  @Patch(':id') async publish(@Req() request: AdminRequest, @Param('id') id: string, @Body() fields: unknown) {
    return { success: true, data: await this.training.publish(request.adminUserId, id, fields) };
  }
}
