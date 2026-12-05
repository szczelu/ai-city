# 🦅 AI City — zespół agentów „Willas”

Panel w przeglądarce, w którym autonomiczni agenci Claude pracują dla Twojej firmy
(sprzedaż na Allegro, AliExpress itp.). Ty wydajesz polecenia i zatwierdzasz ważne akcje — także z telefonu (Telegram).

**Stan:** etap 1 (Dyrektor + Copywriter, pliki, kolejka zatwierdzeń, Telegram, tury ręczne, budżet, awaryjne
zatrzymanie, pełny log) + **router obrazów** (Grafik, pętla jakości, wykresy kodem, galeria).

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
3. Komendy: `/tura`, `/status`, `/stop` (awaryjne zatrzymanie), `/wznow`. Każda inna wiadomość = polecenie dla Dyrektora.
   Wnioski przychodzą z przyciskami ✅ Zatwierdź / ❌ Odrzuć. Bot reaguje wyłącznie na Twój czat.

Bot używa long pollingu — nie potrzeba publicznego adresu ani otwierania portów.

## Jak to działa

1. Wpisujesz polecenie (panel lub Telegram) i klikasz **Następna tura**.
2. **Dyrektor** (Claude Opus 5.5) czyta polecenia i Twoje decyzje, deleguje pracę (`delegate_task`), raportuje (`report_to_owner`).
3. Wykonawcy (np. **Copywriter**, Claude Sonnet 5.5) używają narzędzi. Akcje ze skutkiem na zewnątrz **nie wykonują się** —
   trafiają do **kolejki zatwierdzeń** (panel + telefon).
4. Po Twoim „Zatwierdź” akcję wykonuje kod (nie model), dokładnie w treści, którą widziałeś (suma kontrolna SHA-256).
5. W następnej turze Dyrektor dowiaduje się o Twoich decyzjach.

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
- **Limity:** osobny dzienny budżet na obrazy (`daily_budget_pln`, domyślnie 5 zł), wliczany też do ogólnego limitu 20 zł.
- **Log:** model, prompt, ocena i koszt każdej próby (tabela `images` + feed). Koszty obrazów są **szacunkami** z cennika w YAML.
- **Klucze:** `GEMINI_API_KEY`, `OPENAI_API_KEY` w `.env`. Brak jednego → automatycznie model zastępczy drugiego dostawcy.
- **Sprawdzenie modeli** (na serwerze, z kluczami): `npm run images:check`. Pokazuje, które modele z YAML istnieją u dostawców.

## Bezpieczeństwo

| Zabezpieczenie | Gdzie |
|---|---|
| Kolejka zatwierdzeń dla akcji `external` (wysyłka, usuwanie, …) | `server/tools/registry.ts`, `server/approvals/queue.ts` |
| Piaskownica plików: blokada `..`, ścieżek absolutnych, dowiązań symbolicznych i twardych, `O_NOFOLLOW` | `server/security/pathGuard.ts` |
| Treści z zewnątrz jako dane (`<untrusted_data>`) + reguły w prompcie | `server/security/untrusted.ts` |
| Dzienny budżet w zł: ostrzeżenie 10 zł, twardy stop 20 zł (północ Europe/Warsaw) | `config/policy.yaml`, `server/core/costs.ts` |
| Limity kroków: na agenta (YAML) i na turę (`policy.yaml`) | `server/core/agentLoop.ts` |
| Awaryjne zatrzymanie: przerywa też zapytania w toku; blokuje zatwierdzanie | `server/core/killSwitch.ts` |
| Log akcji tylko do dopisywania (SQLite + pliki `data/logs/*.jsonl`) | `server/core/audit.ts` |
| Panel tylko na 127.0.0.1; hasło wymagane przy innym HOST; ochrona CSRF | `server/http/api.ts` |
| Nadpisane/usunięte pliki → kopia w `data/file-backups` (poza zasięgiem agentów) | `server/tools/files.ts` |
| Brak narzędzi do bankowości, płatności i handlu giełdowego | z założenia |

## Struktura

```
agents/        agenci (YAML, edytowalni z panelu; poprzednie wersje w data/agent-history)
config/        policy.yaml (limity, budżet), pricing.yaml (cennik API)
server/        backend (Fastify + SQLite + Claude API)
  core/        pętla agentowa, tury, pamięć, koszty, kill switch, log
  tools/       narzędzia agentów (files, outbox, team)
  approvals/   kolejka zatwierdzeń
  notify/      Telegram
  security/    piaskownica ścieżek, ochrona przed prompt injection
web/           panel (czysty HTML/CSS/JS, bez budowania — edytuj wprost)
tests/         testy (piaskownica, zatwierdzenia, budżet, pełna tura z Telegramem)
data/          baza, logi, kopie (nie trafia do git)
workspace/     folder roboczy agentów (WORKSPACE_DIR)
```

## Dodawanie agenta
Skopiuj plik z `agents/`, zmień `id` (= nazwa pliku), `tools` wybierz z zakładki **Agenci → Dostępne narzędzia**.

## Plan dalszych etapów
2. Wyszukiwanie w sieci (Analityk) · 3. Obrazy z pętlą jakości (Grafik, OpenAI Images, maks. 4 próby) ·
4. Pętla tekstów: szkic → krytyka Stratega → poprawka · 5. Sprzedawca · 6. Przeglądarka Playwright (osobny profil) ·
7. Gmail API i komunikatory · 8. Harmonogram dnia i tryb automatyczny · 9. Mapa dzielnicy i docelowy wygląd.
