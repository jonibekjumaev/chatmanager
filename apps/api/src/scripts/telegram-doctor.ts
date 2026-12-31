/**
 * Checks the Telegram side of the setup and says what to fix.
 *   pnpm --filter @chatmanager/api telegram:doctor
 * Reads TELEGRAM_* from the environment (export apps/api/.env first). Never prints the token.
 */
import { diagnose, ICON } from '../channels/telegram/webhook-tools';

diagnose(process.env)
  .then((checks) => {
    for (const c of checks) console.log(`${ICON[c.level]} ${c.text}`);
    process.exit(checks.some((c) => c.level === 'fail') ? 1 : 0);
  })
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
