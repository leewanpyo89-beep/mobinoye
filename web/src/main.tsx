import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { canReloadNow } from './lib/uiState';
import './index.css';

// 새 버전 새로고침: 모달이 열려 있거나 명령창에 쓰던 글이 있으면 끝날 때까지 기다린다
function reloadWhenIdle() {
  if (!canReloadNow()) {
    setTimeout(reloadWhenIdle, 2000);
    return;
  }
  window.location.reload();
}

registerSW({
  immediate: true,
  onNeedReload: reloadWhenIdle,
  onRegisteredSW(_url, r) {
    if (!r) return;
    const check = () => {
      if (!r.installing && navigator.onLine) r.update().catch(() => undefined);
    };
    // 1시간마다, 그리고 화면이 다시 보일 때 새 버전 확인
    setInterval(check, 3_600_000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
