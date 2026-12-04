# AI City na wynajętym serwerze (VPS): krok po kroku

## 1. Wynajmij serwer
- System: **Ubuntu 24.04** (lub 22.04)
- Minimum: **2 vCPU, 4 GB RAM**, 40 GB dysku (przeglądarka agentów w etapie 6 potrzebuje pamięci)
- Dostawcy: np. Hetzner, OVH, Mikrus. Lokalizacja w UE (np. Niemcy, Polska, Finlandia).
- Przy zakupie dodaj **klucz SSH** zamiast hasła, jeśli panel dostawcy to oferuje.

## 2. Zaloguj się i pobierz AI City
```bash
ssh root@ADRES_SERWERA
apt-get update && apt-get install -y git
git clone https://github.com/TWOJ_LOGIN/ai-city.git /opt/ai-city
cd /opt/ai-city
sudo bash deploy/install.sh
```

## 3. Uzupełnij klucze
```bash
nano /opt/ai-city/.env
```
- `ANTHROPIC_API_KEY`: console.anthropic.com → API Keys (konto trzeba doładować)
- `TELEGRAM_BOT_TOKEN`: od @BotFather w Telegramie (`/newbot`)
- `PANEL_PASSWORD`: długie hasło do panelu

Zapisz (Ctrl+O, Enter, Ctrl+X) i zrestartuj: `systemctl restart ai-city`.
Napisz do swojego bota `/start`: odpowie Twoim `chat_id`. Wpisz go jako `TELEGRAM_CHAT_ID` w `.env` i zrestartuj jeszcze raz.

## 4. Dostęp do panelu z laptopa i telefonu (bez wystawiania go do internetu)
Panel domyślnie słucha tylko na serwerze (127.0.0.1). Najprościej dostać się do niego przez **Tailscale**
(darmowa prywatna sieć między Twoimi urządzeniami):
```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up            # zaloguj się linkiem, który się wyświetli
tailscale ip -4         # np. 100.101.102.103
```
W `.env` ustaw `HOST=100.101.102.103` (Twój adres Tailscale) i `PANEL_PASSWORD`, potem `systemctl restart ai-city`.
Zainstaluj aplikację Tailscale na laptopie/telefonie, zaloguj tym samym kontem i otwórz `http://100.101.102.103:8787`.

## 5. Codzienna obsługa
- Logi na żywo: `journalctl -u ai-city -f`
- Restart: `systemctl restart ai-city`
- Aktualizacja do nowej wersji: `cd /opt/ai-city && sudo -u aicity git pull && sudo -u aicity npm install && systemctl restart ai-city`
- Kopia danych: katalog `/opt/ai-city/data` (baza, logi) i `/opt/ai-city/workspace` (pliki agentów)
