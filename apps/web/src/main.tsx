import { createRoot } from 'react-dom/client';
import { App } from './App';
import { registerServiceWorker } from './lib/pwa';
import './styles.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Не найден корневой элемент #root');
}

// StrictMode перезапускает эффекты: двойной вызов при старте ломает
// эхо-сокет и сбрасывает ожидание сервера, поэтому рендерим один раз.
createRoot(container).render(<App />);

// PWA-оболочка офлайн (§4.9): в dev не регистрируем, иначе кэш мешает правкам.
if (import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void registerServiceWorker();
  });
}
