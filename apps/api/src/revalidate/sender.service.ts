import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { Database } from '../database.js';
import { readRevalidateSenderConfig } from './config.js';
import { REVALIDATE_POLL_MS, runRevalidateSenderTick } from './sender.js';

@Injectable()
export class RevalidateSenderService implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(@Inject(Database) private readonly database: Database) {}

  onModuleInit() {
    const config = readRevalidateSenderConfig();
    if (!config) return;
    const fetchImpl = fetch;
    const now = () => Math.floor(Date.now() / 1000);
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void runRevalidateSenderTick(this.database, config, { now, fetchImpl })
        .finally(() => { this.running = false; });
    }, REVALIDATE_POLL_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}