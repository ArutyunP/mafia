/**
 * CLI симулятора партий «бот против бота» (v0.18, Б-50…Б-52).
 *
 * Запуск из корня репозитория:
 *   pnpm run simulate
 *   pnpm run simulate -- --games=500 --players=8,10 --profiles=mixed --seed=1
 *   pnpm run simulate -- --games=200 --json
 *   pnpm run simulate -- --games=200 --players=9 --composition=mafia=3,don=1,sheriff=1,doctor=1,civilian=4
 *
 * Код возврата 1 — были зависшие партии или ошибка симуляции (годится для CI).
 */

import {
  BOT_PROFILES,
  validateComposition,
  type BotProfile,
  type Composition,
} from '@mafia/core';
import {
  runSimulation,
  type SimulationSummary,
  DEFAULT_MAX_TICKS,
} from '../game/simulator.js';

interface CliOptions {
  games: number;
  players: number[];
  profiles: BotProfile[] | 'mixed';
  seed: number;
  composition?: Composition;
  hostDelayMs?: number;
  maxTicks?: number;
  json: boolean;
  jsonFull: boolean;
  quiet: boolean;
  help: boolean;
}

const MIN_PLAYERS = 5;
const MAX_PLAYERS = 20;
const MAX_GAMES = 10_000;

function usage(): string {
  return [
    'Симулятор партий «Мафия»: бот против бота (v0.18)',
    '',
    'Параметры:',
    '  --games=N            число партий (по умолчанию 200, до 10000)',
    '  --players=8          число игроков 5..20 или список через запятую (8,10)',
    '  --profiles=mixed     mixed | novice | analyst | aggressor или список через запятую',
    '  --seed=N             зерно серии (по умолчанию 1); одинаковое зерно — одинаковый отчёт',
    '  --composition=...    состав: mafia=3,don=1,sheriff=1,doctor=1,civilian=4 (только для одного N)',
    `  --host-delay=MS      реакция авто-ведущего, мс (по умолчанию 16000)`,
    `  --max-ticks=N        предел срабатываний таймеров на партию (по умолчанию ${DEFAULT_MAX_TICKS})`,
    '  --json               сводка в JSON без массива партий (--json-full — с партиями)',
    '  --quiet              без строки прогресса',
    '  --help               эта справка',
  ].join('\n');
}

function parseInteger(raw: string, name: string): number {
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`Параметр ${name} должен быть целым числом: ${raw}`);
  }
  return Number.parseInt(raw, 10);
}

function parseProfiles(raw: string): BotProfile[] | 'mixed' {
  const value = raw.trim();
  if (value === 'mixed') {
    return 'mixed';
  }
  const list = value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (list.length === 0) {
    throw new Error('Список профилей пуст');
  }
  const result: BotProfile[] = [];
  for (const item of list) {
    if (!(BOT_PROFILES as readonly string[]).includes(item)) {
      throw new Error(
        `Неизвестный профиль «${item}»; допустимо: mixed, ${BOT_PROFILES.join(', ')}`,
      );
    }
    result.push(item as BotProfile);
  }
  return result;
}

function parseComposition(raw: string): Composition {
  const result: Record<string, number> = {
    mafia: 0,
    don: 0,
    sheriff: 0,
    doctor: 0,
    civilian: 0,
  };
  for (const part of raw.split(',')) {
    const [key, value, ...rest] = part.split('=');
    const name = (key ?? '').trim();
    if (rest.length > 0 || value === undefined || !(name in result)) {
      throw new Error(`Неизвестная часть состава «${part}»; пример: mafia=3,don=1,sheriff=1,doctor=1,civilian=4`);
    }
    const count = parseInteger(value, `composition.${name}`);
    if (count < 0) {
      throw new Error(`Число ролей ${name} не может быть отрицательным`);
    }
    result[name] = count;
  }
  return result as unknown as Composition;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    games: 200,
    players: [8],
    profiles: 'mixed',
    seed: 1,
    json: false,
    jsonFull: false,
    quiet: false,
    help: false,
  };
  for (const arg of argv) {
    // pnpm при вызове `pnpm run simulate -- --games=…` передаёт разделитель `--` как аргумент.
    if (arg === '--') {
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--json-full') {
      options.json = true;
      options.jsonFull = true;
      continue;
    }
    if (arg === '--quiet') {
      options.quiet = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new Error(`Лишний аргумент: ${arg}`);
    }
    const eq = arg.indexOf('=');
    if (eq < 0) {
      throw new Error(`Параметр ${arg} требует значения через «=»`);
    }
    const name = arg.slice(2, eq);
    const value = arg.slice(eq + 1);
    switch (name) {
      case 'games':
        options.games = parseInteger(value, '--games');
        break;
      case 'players':
        options.players = value
          .split(',')
          .map((item) => parseInteger(item, '--players'));
        break;
      case 'profiles':
        options.profiles = parseProfiles(value);
        break;
      case 'seed':
        options.seed = parseInteger(value, '--seed');
        break;
      case 'composition':
        options.composition = parseComposition(value);
        break;
      case 'host-delay':
        options.hostDelayMs = parseInteger(value, '--host-delay');
        break;
      case 'max-ticks':
        options.maxTicks = parseInteger(value, '--max-ticks');
        break;
      default:
        throw new Error(`Неизвестный параметр --${name}; см. --help`);
    }
  }
  if (options.games < 1 || options.games > MAX_GAMES) {
    throw new Error(`Число партий должно быть от 1 до ${MAX_GAMES}`);
  }
  if (options.players.length === 0) {
    throw new Error('Не задано число игроков');
  }
  for (const count of options.players) {
    if (count < MIN_PLAYERS || count > MAX_PLAYERS) {
      throw new Error(`Число игроков должно быть от ${MIN_PLAYERS} до ${MAX_PLAYERS}`);
    }
  }
  if (options.composition !== undefined) {
    if (options.players.length > 1) {
      throw new Error('Свой состав допустим только при одном значении --players');
    }
    const validation = validateComposition(options.composition, options.players[0]!);
    if (!validation.valid) {
      throw new Error(`Состав не проходит проверку: ${validation.errors.join('; ')}`);
    }
  }
  if (options.hostDelayMs !== undefined && options.hostDelayMs < 0) {
    throw new Error('--host-delay не может быть отрицательным');
  }
  if (options.maxTicks !== undefined && options.maxTicks < 1) {
    throw new Error('--max-ticks должен быть положительным');
  }
  return options;
}

function formatDuration(ms: number): string {
  const totalSec = ms / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)} с`;
  }
  const minutes = Math.floor(totalSec / 60);
  const seconds = Math.round(totalSec - minutes * 60);
  return `${minutes} мин ${String(seconds).padStart(2, '0')} с`;
}

function renderReport(options: CliOptions, summary: SimulationSummary): string {
  const lines: string[] = [];
  const profiles =
    options.profiles === 'mixed' ? 'mixed' : options.profiles.join(',');
  lines.push('Симулятор «Мафия»: боты против ботов (v0.18)');
  lines.push(
    `Партий: ${summary.games} · игроков: ${options.players.join(', ')} · профили: ${profiles} · зерно: ${options.seed}`,
  );
  lines.push('');
  lines.push('Итог:');
  lines.push(
    `  побед мафии: ${summary.wins.mafia} (${(summary.mafiaWinRate * 100).toFixed(1)}%)`,
  );
  lines.push(
    `  побед города: ${summary.wins.city} (${(summary.cityWinRate * 100).toFixed(1)}%)`,
  );
  lines.push(`  прервано: ${summary.wins.aborted}`);
  lines.push(`  зависаний: ${summary.hangs}`);
  lines.push(
    `  средняя длительность: ${formatDuration(summary.averageDurationMs)}`,
  );
  lines.push(`  средние круги: ${summary.averageRounds.toFixed(1)}`);
  lines.push(
    `  журнал партии: в среднем ${summary.averageLogEvents.toFixed(0)} событий, максимум ${summary.maxLogEvents}`,
  );
  lines.push(
    `  проекция знаний ботов: максимум ${summary.maxKnowledgeSize} полей (не растёт с длиной журнала)`,
  );
  lines.push(`  срабатываний таймеров: всего ${summary.totalTicks}`);
  lines.push('');
  lines.push('Действия ролей:');
  lines.push(`  находки шерифа: ${summary.metrics.sheriffMafiaFinds} из ${summary.metrics.sheriffChecks}`);
  lines.push(`  спасения доктора: ${summary.metrics.doctorSaves}`);
  lines.push(`  изгнано городских: ${summary.metrics.cityExiles}, мафиози: ${summary.metrics.mafiaExiles}`);
  lines.push(`  голоса города против мафии: ${summary.metrics.cityVotesAgainstMafia} из ${summary.metrics.cityVotes}`);
  if (summary.byPlayers.length > 0) {
    lines.push('');
    lines.push('По числу игроков:');
    lines.push('  N   партий  мафия  город  доля мафии  средние круги');
    for (const row of summary.byPlayers) {
      lines.push(
        `  ${String(row.players).padEnd(3)} ${String(row.games).padEnd(7)} ${String(row.mafiaWins).padEnd(6)} ${String(row.cityWins).padEnd(6)} ${(row.mafiaWinRate * 100).toFixed(1).padStart(9)}%  ${row.averageRounds.toFixed(1).padStart(13)}`,
      );
    }
  }
  return lines.join('\n');
}

function main(): number {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${usage()}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  let lastPercent = -1;
  const summary = runSimulation({
    games: options.games,
    players: options.players.length === 1 ? options.players[0]! : options.players,
    profiles: options.profiles,
    seed: options.seed,
    composition: options.composition,
    hostDelayMs: options.hostDelayMs,
    maxTicks: options.maxTicks,
    onProgress: options.quiet || options.json
      ? undefined
      : (done, total) => {
          const percent = Math.floor((done / total) * 100);
          if (percent === lastPercent) {
            return;
          }
          lastPercent = percent;
          process.stderr.write(`\rПрогресс: ${done}/${total} (${percent}%)`);
          if (done === total) {
            process.stderr.write('\n');
          }
        },
  });

  if (options.json) {
    const payload = options.jsonFull ? summary : { ...summary, results: undefined };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderReport(options, summary)}\n`);
  }
  return summary.hangs > 0 ? 1 : 0;
}

process.exitCode = main();
