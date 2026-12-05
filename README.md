# 🦅 AI City — zespół agentów „Willas”

Panel w przeglądarce, w którym autonomiczni agenci Claude pracują dla Twojej firmy
(sklep Shopify, marketplace'y, social media; rynek: Europa). Ty wydajesz polecenia i zatwierdzasz ważne akcje — także z telefonu (Telegram).

**Stan:** zespół sześciu Willas z `config/agents.yaml` (edytowalny z panelu), wspólna tablica zadań, kolejka zatwierdzeń,
Telegram (tylko zgody, budżet, awarie, alarmy, raporty 08:00/20:00), budżet 15 USD/dzień z pytaniem „zwiększ limit / zostaw”,
wyszukiwanie w sieci, kalkulator marży, router obrazów z pętlą jakości, awaryjne zatrzymanie, pełny log.

## Instalacja na serwerze (VPS)
Zobacz [deploy/INSTALACJA-SERWER.md](deploy/INSTALACJA-SERWER.md): jedna komenda `sudo bash deploy/install.sh`.

## Start lokalnie (jedna komenda)

Wymagany Node.js 20+.

```bash
npm install
cp .env.example .env    # uzupełnij klucze (bez nich działa tryb DEMO)
npm start               # → http://127.0.0.1:8787
```

Testy: `npm test` · kontrola typów: `npm run typecheck`

### Klucz Claude API
console.anthropic.com → API Keys → wpisz do `.env` jako `ANTHROPIC_API_KEY`. Bez klucza aplikacja działa
w **trybie DEMO** (`LLM_MODE=mock`): agenci odgrywają gotowy scenariusz, a reszta (narzędzia, zatwierdzenia, koszty, logi) działa naprawdę.

### Telegram (zatwierdzanie z telefonu)
1. W Telegramie napisz do **@BotFather** → `/newbot` → skopiuj token do `TELEGRAM_BOT_TOKEN`.
2. Uruchom AI City, napisz do swojego bota `/start` — odpowie Twoim `chat_id`. Wpisz go jako `TELEGRAM_CHAT_ID` i zrestartuj.
3. Komendy: `/tura`, `/status`, `/stop` (awaryjne zatrzymanie), `/wznow`. Każda inna wiadomość = polecenie dla Szefa (Orła).
   Wnioski przychodzą z przyciskami ✅ Zatwierdź / ❌ Odrzuć. Bot reaguje wyłącznie na Twój czat.
4. Na telefon trafiają **tylko**: wnioski do zatwierdzenia, przekroczenie budżetu (przyciski ➕ Zwiększ limit / ✋ Zostaw),
   awarie, alarmy bezpieczeństwa (np. obcy czat pisze do bota, agent próbuje wyjść poza folder roboczy) oraz raporty Szefa
   o 08:00 i 20:00. Przydziały zadań między agentami zostają w panelu.

Bot używa long pollingu — nie potrzeba publicznego adresu ani otwierania portów.

## Jak to działa

1. Wpisujesz polecenie (panel lub Telegram), wybierasz priorytet i klikasz **Następna tura**.
2. **Szef — Orzeł** (Claude Opus 5.5) czyta **tablicę zadań** (Twoje polecenia + zgłoszenia zespołu, wg priorytetu)
   i Twoje decyzje, deleguje pracę (`delegate_task`), sprawdza jakość, kończy raportem (`report_to_owner`, widoczny w panelu).
3. Wykonawcy (Claude Sonnet 5.5) używają narzędzi; prośby do innych zgłaszają na tablicę (`board_post`). Akcje ze skutkiem na
   zewnątrz **nie wykonują się** — trafiają do **kolejki zatwierdzeń** (panel + telefon).
4. Po Twoim „Zatwierdź” akcję wykonuje kod (nie model), dokładnie w treści, którą widziałeś (suma kontrolna SHA-256).
5. W następnej turze Szef dowiaduje się o Twoich decyzjach. O 08:00 i 20:00 (Europe/Warsaw) Szef wysyła raport na Telegram
   (liczby liczy kod; gdy budżet jest wyczerpany albo agenci zatrzymani, raport składa sam kod — bez kosztów).

## Zespół: `config/agents.yaml`

Jeden plik z **zasadami globalnymi** (rynek, nisza, ton marki, limity, co wymaga zgody, co idzie na Telegram) i **agentami**.
Edytujesz go w panelu (zakładka **Agenci**): przy zapisie jest sprawdzany (składnia, wymagany Szef, istniejące narzędzia),
a poprzednia wersja trafia do `data/agent-history/`. Zasady globalne są wklejane do promptu każdego agenta.

| Agent | Rola | Model | Narzędzia (uprawnienia) |
|---|---|---|---|
| 🦅 Orzeł | Szef: tablica zadań, priorytety, jakość, raporty 08:00/20:00 | Opus 5.5 | delegate_task, update_task, report_to_owner, costs_status, pliki (odczyt) |
| 🎨 Neon | Grafik: grafiki, banery, logo, wykresy | Sonnet 5.5 | generate_image, create_chart, board_post |
| 🛠️ Patch | Programista | Sonnet 5.5 | **wyłączony** do czasu bezpiecznego środowiska (gałęzie, testy, wdrożenie po zgodzie) |
| 📡 Radar | Analityk: rynek, trendy, marża, cła/VAT/GPSR | Sonnet 5.5 | web_search, web_fetch, calculate_margin, pliki |
| 📣 Megafon | Marketingowiec: oferty, posty, wiadomości do klientów | Sonnet 5.5 | pliki, request_send_message (zgoda), board_post |
| 🧮 Liczydło | Księgowy: koszty, zyski, oszczędności (analiza, bez bankowości) | Sonnet 5.5 | costs_status, calculate_margin, pliki, board_post |

**Marża** (`calculate_margin`): liczona od przychodu netto po **wszystkich** kosztach — zakup, transport, cło, nieodliczalny VAT
importowy, wysyłka, prowizje platform, opłaty płatności, zwroty, inne; **bez reklam** (liczone osobno). Poniżej 20% → `ODRZUĆ`,
poniżej 30% → `NISKA MARŻA`, cel 60%; cena powyżej 500 zł → poza zasadami. Narzędzie podaje też cenę potrzebną do marży
minimalnej i docelowej.

**Budżet dzienny: 15 USD** (Claude + obrazy + wyszukiwanie $0.01/zapytanie; reklamy osobno). Przy 80% — ostrzeżenie w panelu.
Po przekroczeniu agenci stają (zadania wracają na tablicę), a Ty dostajesz pytanie z przyciskami **➕ Zwiększ limit** (+5 USD,
tylko na dziś) / **✋ Zostaw** — na Telegramie i w panelu.

## Obrazy i wykresy (Grafik)

Jedno narzędzie `generate_image(prompt, cel, jakość)` wybiera model według **config/images.yaml** (zmieniasz modele tam, nie w kodzie):

| Cel | Model domyślny |
|---|---|
| `sketch`: szkice i testy | najtańszy: GPT Image, jakość low |
| `sales`: grafiki sprzedażowe, zdjęcia produktowe | Nano Banana (Gemini API); jakość draft / standard / high = 2.5 Flash / 3.1 Flash / 3 Pro |
| `text_heavy`: dużo tekstu na grafice | GPT Image (OpenAI API) |
| wykresy i dane | **nie** model obrazkowy, tylko `create_chart` (Vega-Lite → PNG + SVG, dokładne liczby, źródło danych na wykresie) |

- **Pętla jakości:** wygeneruj → Claude z wizją ocenia (1–10, wymagany tekst znak po znaku) → poprawiony prompt → kolejna próba;
  maks. `max_attempts` (domyślnie 4), próg `pass_score` (8). Wszystkie próby zostają w galerii, najlepsza oznaczona ★.
- **Limity:** osobny dzienny limit na obrazy (`daily_budget_usd`, domyślnie 5 USD), wliczany też do budżetu dziennego 15 USD.
- **Ocena** odrzuca cudze logo, znaki towarowe, kopie cudzych zdjęć oraz neon/motywy patriotyczne (te są tylko w panelu).
- **Dysk:** poniżej `disk.min_free_gb` (policy.yaml) Grafik nie tworzy nowych plików.
- **Log:** model, prompt, ocena i koszt każdej próby (tabela `images` + feed). Koszty obrazów są **szacunkami** z cennika w YAML.
- **Klucze:** `GEMINI_API_KEY`, `OPENAI_API_KEY` w `.env`. Brak jednego → automatycznie model zastępczy drugiego dostawcy.
- **Sprawdzenie modeli** (na serwerze, z kluczami): `npm run images:check`. Pokazuje, które modele z YAML istnieją u dostawców.

## Bezpieczeństwo

| Zabezpieczenie | Gdzie |
|---|---|
| Kolejka zatwierdzeń dla akcji `external` (wysyłka, usuwanie, …) | `server/tools/registry.ts`, `server/approvals/queue.ts` |
| Piaskownica plików: blokada `..`, ścieżek absolutnych, dowiązań symbolicznych i twardych, `O_NOFOLLOW` | `server/security/pathGuard.ts` |
| Treści z zewnątrz jako dane (`<untrusted_data>`) + reguły w prompcie | `server/security/untrusted.ts` |
| Budżet dzienny 15 USD: ostrzeżenie 80%, twardy stop + pytanie „zwiększ / zostaw” (północ Europe/Warsaw) | `config/agents.yaml`, `server/core/costs.ts` |
| Alarmy bezpieczeństwa na telefon (obcy czat, wyjście poza workspace, narzędzie bez uprawnień, zmieniona treść wniosku) | `server/notify/alerts.ts` |
| Wyszukiwanie: zablokowane domeny banków, płatności i giełd; wyniki traktowane jako dane | `config/policy.yaml`, `server/tools/web.ts` |
| Limity kroków: na agenta (`agents.yaml`) i na turę (`policy.yaml`) | `server/core/agentLoop.ts` |
| Awaryjne zatrzymanie: przerywa też zapytania w toku; blokuje zatwierdzanie | `server/core/killSwitch.ts` |
| Log akcji tylko do dopisywania (SQLite + pliki `data/logs/*.jsonl`) | `server/core/audit.ts` |
| Panel tylko na 127.0.0.1; hasło wymagane przy innym HOST; ochrona CSRF | `server/http/api.ts` |
| Nadpisane/usunięte pliki → kopia w `data/file-backups` (poza zasięgiem agentów) | `server/tools/files.ts` |
| Brak narzędzi do bankowości, płatności i handlu giełdowego | z założenia |

## Struktura

```
config/        agents.yaml (zespół + zasady globalne, edytowalny z panelu), policy.yaml (limity kroków, web, dysk),
               pricing.yaml (cennik API), images.yaml (router obrazów)
server/        backend (Fastify + SQLite + Claude API)
  core/        pętla agentowa, tury, tablica zadań, harmonogram raportów, pamięć, koszty, kill switch, log
  tools/       narzędzia agentów (files, outbox, team, images, finance, web)
  approvals/   kolejka zatwierdzeń
  notify/      Telegram + polityka alarmów
  security/    piaskownica ścieżek, ochrona przed prompt injection
web/           panel (czysty HTML/CSS/JS, bez budowania — edytuj wprost)
tests/         testy (piaskownica, zatwierdzenia, budżet USD, zespół i marża, obrazy, pełne tury z Telegramem)
data/          baza, logi, kopie (nie trafia do git)
workspace/     folder roboczy agentów (WORKSPACE_DIR)
```

## Dodawanie agenta
W zakładce **Agenci** dopisz nowy wpis pod `agenci:` (skopiuj istniejącego), nadaj identyfikator (małe litery),
`uprawnienia` wybierz z listy **Dostępne narzędzia** i zapisz.

## Plan dalszych etapów
Integracja Shopify (edycje sklepu przez kolejkę zgód) · publikacja w social media przez oficjalne API (Megafon) ·
filmy i ffmpeg (Neon) · bezpieczne środowisko Programisty (gałęzie git, testy, wdrożenie po zgodzie) ·
przeglądarka Playwright z osobnym profilem · Gmail API · tryb automatyczny tur · mapa dzielnicy.
