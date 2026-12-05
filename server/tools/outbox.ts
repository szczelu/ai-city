import { z } from 'zod';
import { env } from '../config.ts';
import { safeWriteFile } from '../security/pathGuard.ts';
import { registerTool } from './registry.ts';

const CHANNELS = ['email', 'shopify', 'instagram', 'facebook', 'tiktok', 'allegro', 'aliexpress', 'telegram', 'inne'] as const;

registerTool({
  name: 'request_send_message',
  risk: 'external',
  description: 'Zgłasza wiadomość do klienta/kontrahenta do wysłania. Wiadomość wyjdzie dopiero po zatwierdzeniu przez właściciela.',
  schema: z.strictObject({
    channel: z.enum(CHANNELS),
    to: z.string().min(3).describe('Adresat: e-mail, login na platformie itp.'),
    subject: z.string().default(''),
    body: z.string().min(1).describe('Pełna, ostateczna treść wiadomości'),
    reason: z.string().min(3).describe('Po co wysyłamy tę wiadomość (dla właściciela)'),
  }),
  describe: (i) => ({
    title: `Wiadomość (${i.channel}) do ${i.to}`,
    summary: `Kanał: ${i.channel}\nDo: ${i.to}\n${i.subject ? `Temat: ${i.subject}\n` : ''}Cel: ${i.reason}\n\n${i.body}`,
  }),
  // ETAP 1: brak podłączonych kanałów — zatwierdzona wiadomość trafia do outboxa (nic nie jest wysyłane).
  // W etapie 7 tu podłączymy Gmail API i komunikatory.
  execute: async (i, meta) => {
    const day = new Date().toISOString().slice(0, 10);
    const rel = `outbox/${day}_wniosek-${meta.approvalId}.md`;
    const md = `<!-- TRYB TESTOWY: wiadomość NIE została wysłana (kanały podłączymy w etapie 7) -->\n`
      + `# ${i.subject || '(bez tematu)'}\n\n- Kanał: ${i.channel}\n- Do: ${i.to}\n- Autor: ${meta.agentId}\n- Wniosek: #${meta.approvalId}\n\n---\n\n${i.body}\n`;
    safeWriteFile(env.workspaceDir, rel, md, 1_000_000);
    return `Zatwierdzona wiadomość zapisana w ${rel}. TRYB TESTOWY: kanał "${i.channel}" nie jest jeszcze podłączony, nic nie wysłano.`;
  },
});
