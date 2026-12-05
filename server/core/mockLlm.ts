import type Anthropic from '@anthropic-ai/sdk';
import type { LlmRequest } from './llm.ts';

/**
 * Tryb DEMO (LLM_MODE=mock): deterministyczny scenariusz bez klucza API.
 * Zwraca odpowiedzi w dokładnie tym samym kształcie co Claude API, więc pętla agentowa,
 * narzędzia, kolejka zatwierdzeń, koszty i logi działają identycznie jak w trybie prawdziwym.
 */
let seq = 0;

function firstUserText(req: LlmRequest): string {
  const m = req.messages[0];
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((b: any) => (b.type === 'text' ? b.text : '')).join('');
}

function taskSection(text: string): string {
  const i = text.indexOf('# Zadanie');
  return (i >= 0 ? text.slice(i + 9) : text).trim();
}

function lastToolResult(req: LlmRequest): string {
  const m = req.messages.at(-1);
  if (!m || typeof m.content === 'string') return '';
  const tr = (m.content ?? []).find((b: any) => b.type === 'tool_result') as any;
  return typeof tr?.content === 'string' ? tr.content : '';
}

function slug(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'tekst';
}

function msg(req: LlmRequest, content: any[], stop: 'tool_use' | 'end_turn'): Anthropic.Beta.BetaMessage {
  const inputTokens = 900 + JSON.stringify(req.messages).length / 4;
  return {
    id: `msg_mock_${++seq}`, type: 'message', role: 'assistant', model: req.model,
    content, stop_reason: stop, stop_sequence: null,
    usage: {
      input_tokens: Math.round(inputTokens), output_tokens: 180 + JSON.stringify(content).length / 4 | 0,
      cache_creation_input_tokens: seq === 1 ? 1200 : 0, cache_read_input_tokens: seq === 1 ? 0 : 1200,
    },
  } as unknown as Anthropic.Beta.BetaMessage;
}

const tool = (name: string, input: unknown) => ({ type: 'tool_use', id: `toolu_mock_${++seq}`, name, input });
const text = (t: string) => ({ type: 'text', text: t });

export async function mockCreateMessage(req: LlmRequest, signal: AbortSignal): Promise<Anthropic.Beta.BetaMessage> {
  await new Promise((r, j) => {
    const t = setTimeout(r, 250);
    signal.addEventListener('abort', () => { clearTimeout(t); j(signal.reason); }, { once: true });
  });
  if (req.jsonSchema) {
    // Ocena obrazu (Claude z wizją) w trybie demo: pierwsza próba słaba, następne dobre.
    // MOCK_JUDGE_SCORES="5,5,9" pozwala testom ustawić własne oceny kolejnych prób.
    const attempt = Number(/Próba nr (\d+)/.exec(firstUserText(req))?.[1] ?? 1);
    const scripted = process.env.MOCK_JUDGE_SCORES?.split(',').map(Number);
    const score = scripted ? scripted[Math.min(attempt, scripted.length) - 1] : attempt === 1 ? 6 : 9;
    const verdict = {
      score, matches_prompt: score >= 8, text_correct: score >= 8, brand_ok: true,
      defects: score >= 8 ? [] : ['(DEMO) produkt zbyt mały w kadrze', '(DEMO) za ciemne tło'],
      improved_prompt: `${firstUserText(req).match(/PROMPT:\n([\s\S]*?)\n\n/)?.[1] ?? 'obraz'} — produkt na pierwszym planie, jasne tło, miękkie światło (poprawka ${attempt})`,
      verdict: score >= 8 ? 'Bardzo dobry (DEMO)' : 'Do poprawy (DEMO)',
    };
    return msg(req, [text(JSON.stringify(verdict))], 'end_turn');
  }
  if (!req.tools.length) {
    // streszczanie pamięci
    return msg(req, [text('Streszczenie (demo): agent wykonał serię zadań dla zespołu.')], 'end_turn');
  }
  const step = req.messages.filter((m) => m.role === 'assistant').length;
  const task = taskSection(firstUserText(req));

  if (req.agentId === 'szef') {
    const scheduled = /RAPORT ZAPLANOWANY/.test(task);
    const ownerTask = (/#\d+ \[[^\]]+\] \([^)]*\): (.+)/.exec(task)?.[1] ?? '').slice(0, 300);
    if (scheduled && !ownerTask) {
      if (step === 0) {
        const facts = /Fakty policzone przez system[^\n]*\n([\s\S]*)$/.exec(task)?.[1] ?? '';
        return msg(req, [tool('report_to_owner', { summary: `Raport (DEMO).\n${facts.trim()}\nPlan: kontynuujemy zadania z tablicy.` })], 'tool_use');
      }
      return msg(req, [text('Raport gotowy.')], 'end_turn');
    }
    const route = /grafik|obraz|zdjęci|wykres|baner|miniatur|logo/i.test(ownerTask) ? ['grafik', 'Neon (Grafik)']
      : /analiz|rynek|rynk|trend|opłaca|sprzedawać|marż|zbadaj|konkurenc/i.test(ownerTask) ? ['analityk', 'Radar (Analityk)']
      : /koszt|budżet|zysk|oszczęd|finans|wydatk/i.test(ownerTask) ? ['ksiegowy', 'Liczydło (Księgowy)']
      : ['marketingowiec', 'Megafon (Marketingowiec)'];
    if (step === 0) {
      return msg(req, [
        text(`Przyjąłem. Zadanie dla: ${route[1]}.`),
        tool('delegate_task', { agent_id: route[0], task: `Na podstawie polecenia właściciela: „${ownerTask}” — wykonaj zadanie, pliki zapisz w workspace, wynik opisz krótko.` }),
      ], 'tool_use');
    }
    if (step === 1) {
      const res = lastToolResult(req);
      return msg(req, [tool('report_to_owner', { summary: `Tura (DEMO). ${route[1]} wykonał zadanie: ${res.slice(0, 600)}` })], 'tool_use');
    }
    return msg(req, [text('Raport zapisany. Kończę turę.')], 'end_turn');
  }

  if (req.agentId === 'marketingowiec') {
    const name = `teksty/${slug(task.replace(/^Na podstawie polecenia właściciela:\s*/, ''))}.md`;
    if (step === 0) {
      return msg(req, [
        text('Piszę tekst.'),
        tool('files_write', {
          path: name,
          content: `# Szkic (DEMO)\n\nNie każdy poranek zasługuje na zwykły kubek. Ten zatrzymuje ciepło dłużej niż rozmowa przy kawie — matowa czerń, stal, 500 ml spokoju.\n\nZadanie: ${task}\n`,
        }),
      ], 'tool_use');
    }
    if (step === 1) {
      return msg(req, [tool('request_send_message', {
        channel: 'email', to: 'klient@example.com', subject: 'Dziękujemy za zainteresowanie',
        body: 'Dzień dobry,\n\ndziękujemy za wiadomość. Z przyjemnością przygotujemy ofertę.\n\nPozdrawiamy,\nZespół',
        reason: 'Odpowiedź na zapytanie klienta (DEMO)',
      })], 'tool_use');
    }
    const res = lastToolResult(req);
    return msg(req, [text(`Tekst zapisany w ${name}. ${res.slice(0, 120)}`)], 'end_turn');
  }

  if (req.agentId === 'analityk') {
    if (step === 0) {
      const sq = { type: 'server_tool_use', id: `srvtoolu_mock_${++seq}`, name: 'web_search', input: { query: 'kubek termiczny 500 ml ceny hurtowe Europa 2026' } };
      const res = { type: 'web_search_tool_result', tool_use_id: sq.id, content: [
        { type: 'web_search_result', url: 'https://example.com/hurt/kubki-termiczne', title: '(DEMO) Kubki termiczne — hurt', encrypted_content: 'demo', page_age: '2026-11-20' },
      ] };
      const m = msg(req, [sq, res, text('Mam orientacyjne ceny (DEMO). Liczę marżę po wszystkich kosztach.'), tool('calculate_margin', {
        product: 'Kubek termiczny 500 ml (DEMO)', sale_price_gross: 129, vat_rate_percent: 23, purchase_cost: 24, inbound_shipping: 4,
        customs_duty_percent: 6.5, outbound_shipping: 12, platform_commission_percent: 9, payment_fee_percent: 1.5, payment_fixed_fee: 1,
        return_rate_percent: 6, return_cost_per_return: 25, other_costs: 3,
      })], 'tool_use');
      (m.usage as any).server_tool_use = { web_search_requests: 1, web_fetch_requests: 0 };
      return m;
    }
    if (step === 1) {
      const res = lastToolResult(req);
      return msg(req, [tool('files_write', { path: 'raporty/kubek-termiczny-marza.md', content: `# Kubek termiczny 500 ml — marża (DEMO)\n\nŹródło cen: https://example.com/hurt/kubki-termiczne (DEMO, 2026-11-20)\n\n\`\`\`json\n${res}\n\`\`\`\n` })], 'tool_use');
    }
    return msg(req, [text('Raport zapisany w raporty/kubek-termiczny-marza.md (DEMO: dane przykładowe).')], 'end_turn');
  }

  if (req.agentId === 'ksiegowy') {
    if (step === 0) return msg(req, [tool('costs_status', {})], 'tool_use');
    if (step === 1) {
      const res = lastToolResult(req);
      return msg(req, [tool('files_write', { path: 'finanse/koszty-dzis.md', content: `# Koszty API (DEMO)\n\n${res}\n` })], 'tool_use');
    }
    if (step === 2) {
      return msg(req, [tool('board_post', { text: 'Propozycja oszczędności (DEMO): szkice obrazów robić w jakości draft, finał dopiero po akceptacji.', priority: 'niski' })], 'tool_use');
    }
    return msg(req, [text('Zestawienie w finanse/koszty-dzis.md, propozycja oszczędności na tablicy.')], 'end_turn');
  }

  if (req.agentId === 'grafik') {
    if (step === 0) {
      return msg(req, [text('Najpierw zdjęcie produktowe.'), tool('generate_image', {
        prompt: 'Professional product photo of a matte black 500 ml stainless steel thermal mug on a light oak table, soft morning window light, shallow depth of field, clean minimal background, 50mm lens, high detail',
        brief: 'Główne zdjęcie oferty na Allegro: produkt dobrze widoczny, realistyczny, jasne i czyste tło.',
        purpose: 'sales', quality: 'standard', aspect: '1:1', name: 'kubek-termiczny-glowne',
      })], 'tool_use');
    }
    if (step === 1) {
      return msg(req, [text('Teraz wykres.'), tool('create_chart', {
        name: 'sprzedaz-demo', title: 'Sprzedaż kubków (DANE PRZYKŁADOWE)', chart_type: 'bar',
        data: [{ label: 'wrz', value: 120 }, { label: 'paź', value: 185 }, { label: 'lis', value: 240 }, { label: 'gru', value: 310 }],
        x_label: 'Miesiąc', y_label: 'Sprzedaż', unit: 'szt.', source: 'dane demonstracyjne (tryb DEMO)',
      })], 'tool_use');
    }
    const res = lastToolResult(req);
    return msg(req, [text(`Gotowe. ${res}`)], 'end_turn');
  }
  return msg(req, [text(`(DEMO) Agent ${req.agentId} nie ma scenariusza testowego.`)], 'end_turn');
}
