/**
 * Регистрация service worker (§4.9). В разработке SW выключен: Vite отдаёт
 * модули без хешей, кэш мешал бы hot reload. В продакшене регистрируем после
 * загрузки, чтобы не конкурировать с первым рендером.
 */

export interface ServiceWorkerContainerLike {
  register(url: string, options?: { scope?: string }): Promise<unknown>;
}

export interface RegisterOptions {
  /** Куда регистрировать; по умолчанию `navigator.serviceWorker`. */
  container?: ServiceWorkerContainerLike;
  url?: string;
  scope?: string;
}

/** Регистрирует `/sw.js`; вне браузера или без поддержки молча ничего не делает. */
export async function registerServiceWorker(
  options: RegisterOptions = {},
): Promise<unknown | null> {
  const container =
    options.container ??
    (typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? (navigator.serviceWorker as unknown as ServiceWorkerContainerLike)
      : undefined);

  if (!container) {
    return null;
  }

  try {
    return await container.register(options.url ?? '/sw.js', { scope: options.scope ?? '/' });
  } catch {
    // Установка PWA — необязательное улучшение: приложение работает и без SW.
    return null;
  }
}
