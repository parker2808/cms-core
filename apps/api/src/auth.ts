import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import {
  Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get,
  Inject, Injectable, Post, Req, Res, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { verify } from 'argon2';
import type { Request, Response } from 'express';
import { z } from 'zod';

import { apiConfig } from './config.js';
import { Database } from './database.js';

const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
const csrfForSession = (token: string) => createHmac('sha256', token)
  .update('cms-csrf-v1').digest('base64url');
const sessionToken = (request: Request) => request.header('cookie')?.split(';').map((part) => part.trim())
  .find((part) => part.startsWith('__Host-cms_session='))?.slice('__Host-cms_session='.length);
const loginSchema = z.strictObject({ email: z.email().max(254), password: z.string().min(1) });
export type AuthenticatedRequest = Request & { cmsUser?: { id: string }; cmsSession?: string };

@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
    if (request.header('origin') !== apiConfig().adminOrigin) {
      throw new ForbiddenException('Untrusted origin');
    }
    return true;
  }
}

@Injectable()
export class AuthService {
  constructor(@Inject(Database) private readonly database: Database) {}

  async login(body: unknown) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new UnauthorizedException();
    const user = await this.database.adminUser.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
    });
    if (!user || !(await verify(user.passwordHash, parsed.data.password))) {
      throw new UnauthorizedException();
    }
    const token = randomBytes(32).toString('base64url');
    const csrfToken = csrfForSession(token);
    const session = await this.database.adminSession.create({ data: {
      userId: user.id, tokenHash: tokenHash(token), csrfHash: tokenHash(csrfToken),
      expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000),
    } });
    return { token, csrfToken, sessionId: session.id };
  }

  async authenticate(request: AuthenticatedRequest) {
    const token = sessionToken(request);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new UnauthorizedException();
    const session = await this.database.adminSession.findUnique({
      where: { tokenHash: tokenHash(token) },
    });
    if (!session || session.expiresAt <= new Date()) throw new UnauthorizedException();
    request.cmsUser = { id: session.userId };
    request.cmsSession = session.id;
    if (!['GET', 'HEAD'].includes(request.method)) {
      const supplied = request.header('x-cms-csrf');
      if (!supplied || !/^[A-Za-z0-9_-]{43}$/.test(supplied) ||
          !timingSafeEqual(Buffer.from(tokenHash(supplied)), Buffer.from(session.csrfHash))) {
        throw new ForbiddenException('Invalid CSRF token');
      }
    }
  }

  async logout(request: AuthenticatedRequest) {
    if (request.cmsSession) await this.database.adminSession.delete({
      where: { id: request.cmsSession },
    });
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}
  async canActivate(context: ExecutionContext) {
    await this.auth.authenticate(context.switchToHttp().getRequest<AuthenticatedRequest>());
    return true;
  }
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async login(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const session = await this.auth.login(body);
    response.cookie('__Host-cms_session', session.token, {
      secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 8 * 60 * 60 * 1000,
    });
    return { csrfToken: session.csrfToken };
  }

  @Get('session')
  @UseGuards(SessionGuard)
  session(@Req() request: AuthenticatedRequest) {
    return { userId: request.cmsUser!.id, csrfToken: csrfForSession(sessionToken(request)!) };
  }

  @Post('logout')
  @UseGuards(SessionGuard)
  async logout(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request);
    response.clearCookie('__Host-cms_session', { secure: true, httpOnly: true, sameSite: 'lax', path: '/' });
    return { ok: true };
  }
}
