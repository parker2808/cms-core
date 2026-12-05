import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { AuthController, AuthService, OriginGuard, SessionGuard } from './auth.js';
import { Database } from './database.js';
import { PagesController, PagesService, PublicPagesController } from './pages.js';
import { RevalidateSenderService } from './revalidate/sender.service.js';

@Controller('health')
class HealthController {
  @Get() health() { return { status: 'ok' }; }
}

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])],
  controllers: [HealthController, AuthController, PagesController, PublicPagesController],
  providers: [Database, AuthService, SessionGuard, PagesService, RevalidateSenderService,
    { provide: APP_GUARD, useClass: OriginGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
