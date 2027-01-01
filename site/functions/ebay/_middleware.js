// Rate-limit /ebay/* at a generous level. The account-deletion webhook is never
// challenged here; signature verification stays in account-deletion.js.
import { limitOrContinue } from '../_lib/rate-limit.js';

export const onRequest = [limitOrContinue];
