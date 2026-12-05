import type { Env } from '../config/env';

/**
 * Per-route limits (requests per minute, per IP). Route decorators are
 * evaluated at import time, before config exists, so they read these values
 * lazily; AppModule fills them in from the validated environment.
 */
export const rateLimits = { chat: 20, upload: 30 };

export function applyRateLimits(env: Env): void {
  rateLimits.chat = env.RATE_LIMIT_CHAT_PER_MIN;
  rateLimits.upload = env.RATE_LIMIT_UPLOAD_PER_MIN;
}
