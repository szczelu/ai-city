import { env } from './config.ts';
import { wireUp } from './bootstrap.ts';
import { logAction } from './core/audit.ts';
import { buildServer, isLoopback } from './http/api.ts';
import { telegramEnabled } from './notify/telegram.ts';

if (!isLoopback(env.host) && !env.panelPassword) {
  console.error('BŁĄD: HOST nie jest lokalny, a PANEL_PASSWORD jest pusty. Ustaw hasło w .env.');
  process.exit(1);
}

wireUp();
const app = await buildServer();
await app.listen({ host: env.host, port: env.port });
logAction({ type: 'system', summary: `AI City wystartowało (tryb LLM: ${env.llmMode}, Telegram: ${telegramEnabled() ? 'tak' : 'nie'})` });
console.log(`\n  🦅 AI City działa: http://${env.host === '0.0.0.0' ? 'localhost' : env.host}:${env.port}`);
console.log(`  Tryb LLM: ${env.llmMode === 'mock' ? 'DEMO (bez klucza API)' : 'prawdziwe Claude API'}`);
console.log(`  Workspace: ${env.workspaceDir}`);
console.log(`  Telegram: ${telegramEnabled() ? 'włączony' : 'wyłączony (uzupełnij TELEGRAM_* w .env)'}\n`);
