# Мафия — монорепо

PWA для ведения партии «Мафия»: пульт ведущего и экраны игроков.
Сводка выполненных интерфейсных доработок и открытых проверок находится в
[`design/INTERFACE-CHANGES.md`](design/INTERFACE-CHANGES.md).
Иллюстрации карт, референсы и инструкция по обновлению находятся в
[`design/role-card-references`](design/role-card-references/README.md).
Спецификация и решения: `C:\AI\tasks\MAFIA\02-spec.md`, `C:\AI\tasks\MAFIA\03-approval.md`.

## Структура

| Путь | Пакет | Назначение |
|---|---|---|
| `packages/core` | `@mafia/core` | Чистое игровое ядро: состав ролей, ночь, голосование, победа, события. Без Socket.IO, БД, DOM и Node-API. |
| `packages/server` | `@mafia/server` | Каркас шага 2: комнаты, Socket.IO, SQLite. Логики правил здесь быть не должно. |
| `apps/web` | `@mafia/web` | Каркас шага 3: PWA ведущего и игрока. |

## Требования

- Node.js 22
- pnpm 10

## Команды

```bash
pnpm install
pnpm -r typecheck
pnpm -r test
pnpm -r build
```

Из корня можно короче: `pnpm typecheck`, `pnpm test`, `pnpm build`.

Запуск только ядра:

```bash
pnpm --filter @mafia/core test
```

### Симулятор партий «бот против бота»

```bash
pnpm simulate                                          # 200 партий на 8 ботах, профили вперемешку
pnpm simulate -- --games=500 --players=8,10,12 --seed=1
pnpm simulate -- --games=200 --json                    # сводка в JSON (без массива партий)
```

Симулятор (`packages/server/src/game/simulator.ts`) поднимает настоящие `GameService` и `BotService` на in-memory SQLite с виртуальными часами и авто-ведущим, поэтому партия занимает доли секунды. Отчёт: доля побед мафии/города, средняя длительность и круги, длина журнала, зависания (предел `--max-ticks`, по умолчанию 5000 срабатываний таймеров), размер компактной проекции знаний ботов (`2 + 5·N` полей, не зависит от длины журнала). Код возврата 1 — если были зависшие партии. Правила — §4.11.13 спецификации.

## Ядро `@mafia/core`

Ядро — чистый TypeScript-модуль (принцип Я-3 из §4.1.1 спецификации):

- не импортирует `socket.io`, драйверы БД, `express`, DOM-API и Node-API;
- не знает про время: дедлайны и `now` передаются параметрами команд, внутри нет `Date.now()`;
- случайность инжектируется сидом (`seed`) через `mulberry32`;
- `applyCommand(state, command)` — чистая функция: вход не мутируется, возвращается новое состояние и новые события.

Публичный API — `packages/core/src/index.ts`.

### Соответствие спеке

| Модуль | Правила |
|---|---|
| `composition.ts` | §4.2.1 формула состава, §4.2.2 восемь проверок и предупреждение баланса |
| `game.ts` | §4.1.2–4.1.3 состояния и переходы, §4.2.3 места 1..N |
| `night.ts` | Р-1…Р-13, порядок ночных подфаз |
| `vote.ts` | Г-1…Г-9 |
| `victory.ts` | П-1…П-5 |
| `events.ts` | адресность `all` / `host` / `player:<id>` |

## Тесты

Тесты лежат рядом с исходниками в `packages/core/test` и используют vitest.
Покрыты: таблица составов 5..20, ночь, доктор, голосование, победа, приватность событий,
полная партия на 8 игроков (без сервера, менее 100 мс) и ручной состав.

## Сервер `@mafia/server`

Fastify + Socket.IO + SQLite (`better-sqlite3`, WAL). Шаг 2: комнаты, лобби, токены,
реконнект, лимиты и старт партии. Игровые правила остаются в `@mafia/core`.

### Запуск

```bash
pnpm build
cp .env.example .env        # Windows: Copy-Item .env.example .env
pnpm --filter @mafia/server start
```

Переменные окружения: `PORT`, `DB_PATH`, `ROOM_CREATE_ENABLED`, `TRUST_PROXY`,
`BASE_URL`, `STATIC_DIR`, `MEDIA_DIR` (см. `.env.example`). `.env` в git не попадает.

### HTTP

| Маршрут | Назначение |
|---|---|
| `GET /health` | `{status, db, media, rooms}`; 503, если медиапакет не совпал с манифестом |
| `GET /r/:code` | 302 на `/play?room=CODE` |
| `GET /api/games/:code/summary` | история партий комнаты (H-9) |
| `GET /api/nick/:nick/stats` | агрегат по нику |
| `/*` | статика `apps/web/dist`, если собрана |

### Socket.IO (шаг 2)

Клиент → сервер: `host:create`, `host:resume`, `host:kick`, `host:start`,
`host:set_settings`, `host:set_composition`, `host:reorder`, `room:join`,
`player:resume`, `room:leave`, `room:state`.
Сервер → клиент: `room:created`, `room:state`, `player:joined`, `player:left`,
`player:connection`, `role:assigned` (адресно), `game:started`, `error`.

Авторизация — токен в handshake `auth.token`: `hostToken` или `playerToken`.
При подключении с валидным токеном сервер сам возвращает `room:state`, а игроку
в идущей партии — адресный `role:assigned`.

### Тесты сервера

Интеграционные тесты поднимают сервер на случайном порту с временной БД:
комнаты, вход, лимиты, кик, перестановка, реконнект, старт и приватность ролей,
восстановление после рестарта.

## PWA

- `apps/web/public/manifest.webmanifest` — установка на главный экран, `standalone`,
  тёмная тема `#000000`.
- `apps/web/public/sw.js` — офлайн-оболочка: навигация «сеть → кэш», `/assets/` и
  `/media/` из кэша, `/socket.io`, `/api/`, `/health` не кэшируются; Range-запросы
  аудио проходят мимо кэша. Партия офлайн не играется.
- Иконки рисуются скриптом: `pnpm icons:build` (`tools/pwa/make-icons.mjs`), без
  внешних зависимостей.
- В dev service worker не регистрируется (`import.meta.env.PROD`).

## Деплой (§4.9)

Нужен VPS (минимум 2 vCPU / 2 ГБ / 20 ГБ) с Docker и доменом, направленным на него.

```bash
git clone <repo> /opt/mafia && cd /opt/mafia
cp .env.example .env
# в .env: DOMAIN=mafia.example.tld, ROOM_CREATE_ENABLED=true
mkdir -p data backups caddy/data caddy/config
docker compose up -d --build
```

- Caddy сам получает сертификат Let's Encrypt и делает HTTP → HTTPS; приложение
  наружу не публикуется (`expose: 3000`).
- Медиапакет монтируется read-only (`./media:/media:ro`), SQLite живёт в `./data`.
- `GET /health` отдаёт `{status:'ok', db:'ok', media:'ok', rooms:N}`; `media:'ok'`
  значит, что все файлы манифеста на месте и хеши совпали. Контейнер с
  `status:'degraded'` помечается unhealthy.
- Обновление: `git pull && docker compose up -d --build`; миграции forward-only
  применяются при старте. Перед обновлением снять копию БД.
- Откат: `IMAGE_TAG=<предыдущий> docker compose up -d` (образы тегируются
  `IMAGE_TAG`), при несовместимой миграции — восстановить БД из копии.

### Бэкап

`tools/backup/backup.mjs` снимает консистентную копию через `better-sqlite3`
(аналог `sqlite3 .backup`), хранит 7 дневных и 4 недельных копий:

```bash
docker compose exec -T app node tools/backup/backup.mjs
# cron на хосте: каждый день в 04:15
15 4 * * * cd /opt/mafia && docker compose exec -T app node tools/backup/backup.mjs >> backups/backup.log 2>&1
```

Восстановление: `docker compose stop app`, заменить `data/mafia.db` копией из
`backups/`, удалить `data/mafia.db-wal` и `data/mafia.db-shm`, `docker compose start app`,
проверить `/health` и историю комнаты в H-9.

