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
      score, matches_prompt: score >= 8, text_correct: score >= 8,
      defects: score >= 8 ? [] : ['(DEMO) produkt zbyt mały w kadrze', '(DEMO) za ciemne tło'],
      improved_prompt: `${firstUserText(req).match(/PROMPT:\n([\s\S]*?)\n\n/)?.[1] ?? 'obraz'} — produkt na pierwszym planie, jasne tło, miękkie światło (poprawka ${attempt})`,
      verdict: score >= 8 ? 'Bardzo dobry (DEMO)' : 'Do poprawy (DEMO)',
    };
    return msg(req, [text(JSON.stringify(verdict))], 'end_turn');
  }
  if (!req.tools.length) {
    // streszczanie pamięci
    return msg(req, [text('Streszczenie (demo): agent wykonał serię zadań copywriterskich i organizacyjnych.')], 'end_turn');
  }
  const step = req.messages.filter((m) => m.role === 'assistant').length;
  const task = taskSection(firstUserText(req));

  if (req.agentId === 'dyrektor') {
    const ownerTask = (/Polecenie #\d+[^:]*:\s*(.+)/.exec(task)?.[1] ?? task).slice(0, 300);
    const visual = /grafik|obraz|zdjęci|wykres|baner|miniatur/i.test(ownerTask);
    if (step === 0) {
      return msg(req, [
        text(visual ? 'Przyjąłem polecenie. To zadanie dla Grafika.' : 'Przyjąłem polecenie. Przekazuję je Copywriterowi.'),
        visual
          ? tool('delegate_task', { agent_id: 'grafik', task: `Na podstawie polecenia właściciela: „${ownerTask}” przygotuj grafikę sprzedażową oraz wykres. Zapisz w workspace.` })
          : tool('delegate_task', { agent_id: 'copywriter', task: `Na podstawie polecenia właściciela: „${ownerTask}” przygotuj krótki tekst i projekt wiadomości do klienta. Tekst zapisz w folderze teksty/.` }),
      ], 'tool_use');
    }
    if (step === 1) {
      const res = lastToolResult(req);
      const who = visual ? 'Grafik' : 'Copywriter';
      return msg(req, [tool('report_to_owner', { summary: `Tura (DEMO). ${who} wykonał zadanie: ${res.slice(0, 600)}\nNastępny krok: ${visual ? 'obejrzyj wyniki w Galerii.' : 'Twoja decyzja w kolejce zatwierdzeń.'}` })], 'tool_use');
    }
    return msg(req, [text('Raport wysłany. Kończę turę.')], 'end_turn');
  }

  if (req.agentId === 'copywriter') {
    const name = `teksty/${slug(task.replace(/^Na podstawie polecenia właściciela:\s*/, ''))}.md`;
    if (step === 0) {
      return msg(req, [
        text('Piszę szkic.'),
        tool('files_write', {
          path: name,
          content: `# Szkic (DEMO)\n\nByć albo nie być — oto jest pytanie, które zadaje sobie każdy, kto jeszcze nie ma naszego produktu.\n\nZadanie: ${task}\n`,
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
    return msg(req, [text(`Szkic zapisany w ${name}. ${res.slice(0, 120)}`)], 'end_turn');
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
