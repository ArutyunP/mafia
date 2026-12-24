# Запуск «Мафии» на VPS

## 1. Подготовьте сервер

Нужен Linux VPS с Docker Engine и Docker Compose, домен и DNS A-запись на IP VPS. Для первого запуска удобно иметь 2 vCPU, 2 ГБ RAM и 20 ГБ диска. Порты 80 и 443 должны быть доступны из интернета.

## 2. Загрузите комплект

Распакуйте архив в `/opt/mafia`. В этом каталоге должны находиться `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.env.example`, каталоги `apps`, `packages`, `media` и `tools`.

```bash
cd /opt/mafia
cp .env.example .env
nano .env
```

Укажите свой домен без `https://` в `DOMAIN` и полный адрес в `BASE_URL`, например `https://mafia.example.org`. Оставьте `ROOM_CREATE_ENABLED=true`. Остальные параметры Compose задаёт для контейнера.

## 3. Запустите

```bash
mkdir -p data backups caddy/data caddy/config
sudo chown 1000:1000 data backups
docker compose up -d --build
docker compose ps
```

Первый запуск скачает образы и соберёт приложение. Caddy получит сертификат для домена при доступных DNS и портах. Проверьте `https://ваш-домен/health`. Ожидаются `status: ok`, `db: ok`, `media: ok`.

Если запуск не удался, посмотрите `docker compose logs --tail=100 app caddy`.

## 4. Проведите игру

Откройте `https://ваш-домен/host`, создайте комнату и отправьте игрокам ссылку или QR. Игроки вводят ник и входят. Ведущий выбирает настройки, проверяет состав и нажимает «Начать игру». Игроки открывают карту удержанием, ночью выполняют действия на своих экранах. Ведущий переключает фазы и управляет голосованием. После финала «Новая партия» возвращает всех в лобби.

## 5. Копии и обновление

```bash
docker compose exec -T app node tools/backup/backup.mjs
```

Копии находятся в `backups`. Для регулярных копий добавьте эту команду в cron с переходом в `/opt/mafia`. Перед обновлением сделайте копию. Загрузите новую версию исходников и медиа, сохранив `.env`, `data`, `backups` и `caddy`, затем выполните `docker compose up -d --build` и проверьте `/health`.

Для остановки используйте `docker compose stop`. При восстановлении остановите `app`, сохраните текущую БД отдельно, замените `data/mafia.db` копией и удалите устаревшие файлы `mafia.db-wal` и `mafia.db-shm` перед запуском `app`.
