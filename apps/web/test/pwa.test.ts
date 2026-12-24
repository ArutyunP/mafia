import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from '../src/lib/pwa';

describe('регистрация service worker', () => {
  it('регистрирует /sw.js в корне', async () => {
    const container = { register: vi.fn(async () => 'registration') };

    const result = await registerServiceWorker({ container });

    expect(container.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(result).toBe('registration');
  });

  it('молча пропускает отказ браузера', async () => {
    const container = {
      register: vi.fn(async () => {
        throw new Error('нет разрешения');
      }),
    };

    await expect(registerServiceWorker({ container })).resolves.toBeNull();
  });

  it('без service worker ничего не падает', async () => {
    await expect(registerServiceWorker({ container: undefined })).resolves.toBeNull();
  });
});
