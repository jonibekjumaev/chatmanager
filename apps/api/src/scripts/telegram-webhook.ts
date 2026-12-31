/**
 * Sets, shows or removes the Telegram webhook with the right parameters.
 *   pnpm --filter @chatmanager/api telegram:webhook set https://<public-host> [--drop-pending]
 *   pnpm --filter @chatmanager/api telegram:webhook delete
 * For `set` the path /webhooks/telegram is added when missing. Reads TELEGRAM_* from the environment.
 */
import { deleteWebhook, setWebhook } from '../channels/telegram/webhook-tools';

async function main() {
  const [action, arg] = process.argv.slice(2).filter((a) => a !== '--');
  if (action === 'set' && arg) {
    const url = await setWebhook(process.env, arg, fetch, process.argv.includes('--drop-pending'));
    console.log(`✅ Webhook o‘rnatildi: ${url}\nEndi tekshiring: pnpm --filter @chatmanager/api telegram:doctor`);
  } else if (action === 'delete') {
    await deleteWebhook(process.env);
    console.log('✅ Webhook o‘chirildi.');
  } else {
    console.log('Ishlatish: telegram:webhook set https://<public-host> [--drop-pending] | telegram:webhook delete');
    process.exit(1);
  }
}
main().catch((e) => {
  console.error(`❌ ${e.message}`);
  process.exit(1);
});
