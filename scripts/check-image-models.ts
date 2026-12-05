// Sprawdza, czy modele z config/images.yaml istnieją u dostawców (wymaga kluczy w .env).
// Użycie: npm run images:check
import { env, imagesConfig } from '../server/config.ts';

const cfg = imagesConfig();
const wanted = new Map<string, Set<string>>([['openai', new Set()], ['gemini', new Set()]]);
for (const q of Object.values(cfg.routes)) for (const r of Object.values(q)) wanted.get(r.provider)!.add(r.model);
for (const r of Object.values(cfg.fallback)) wanted.get(r.provider)!.add(r.model);

async function list(provider: 'openai' | 'gemini'): Promise<string[] | string> {
  try {
    if (provider === 'openai') {
      if (!env.openaiKey) return 'brak OPENAI_API_KEY';
      const r = await fetch(`${env.openaiBase}/models`, { headers: { authorization: `Bearer ${env.openaiKey}` } });
      const j: any = await r.json();
      if (!r.ok) return `błąd ${r.status}: ${j?.error?.message ?? ''}`;
      return j.data.map((m: any) => m.id);
    }
    if (!env.geminiKey) return 'brak GEMINI_API_KEY';
    const ids: string[] = [];
    let token = '';
    do {
      const r = await fetch(`${env.geminiBase}/models?pageSize=1000${token ? `&pageToken=${token}` : ''}`, { headers: { 'x-goog-api-key': env.geminiKey } });
      const j: any = await r.json();
      if (!r.ok) return `błąd ${r.status}: ${j?.error?.message ?? ''}`;
      ids.push(...(j.models ?? []).map((m: any) => String(m.name).replace(/^models\//, '')));
      token = j.nextPageToken ?? '';
    } while (token);
    return ids;
  } catch (e: any) { return `błąd połączenia: ${e.message}`; }
}

let bad = 0;
for (const [provider, models] of wanted) {
  const available = await list(provider as 'openai' | 'gemini');
  console.log(`\n== ${provider.toUpperCase()} ==`);
  if (typeof available === 'string') { console.log(`  ⚠ ${available}`); bad++; continue; }
  for (const m of models) {
    const ok = available.includes(m);
    if (!ok) bad++;
    console.log(`  ${ok ? '✔' : '✖'} ${m}${ok ? '' : '  ← brak u dostawcy; dostępne modele obrazkowe: ' + available.filter((x) => /image/i.test(x)).join(', ')}`);
  }
}
console.log(bad ? `\nDo poprawy w config/images.yaml: ${bad}` : '\nWszystkie modele z config/images.yaml są dostępne.');
process.exit(bad ? 1 : 0);
