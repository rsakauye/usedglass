// Rate-limit /api/* before the event form or any later lookup endpoint runs.
// Checks happen before Turnstile and before any KV read or write.
import { limitOrContinue } from '../_lib/rate-limit.js';

export const onRequest = [limitOrContinue];
