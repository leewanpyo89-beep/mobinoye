import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// 배포용 index.html에만 넣는 콘텐츠 보안 정책 (docs/UI.md 0장)
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  'font-src https://cdn.jsdelivr.net data:',
  "img-src 'self' data:",
  "connect-src 'self' https://script.google.com https://script.googleusercontent.com",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'",
].join('; ');

/** 빌드할 때만 CSP 메타 태그를 charset 바로 뒤(다른 태그보다 앞)에 넣는다. 개발 서버는 막지 않는다. */
function cspMeta(): Plugin {
  const tag = `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`;
  return {
    name: 'mobinoye-csp-meta',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const charset = /<meta\s+charset=["']?utf-8["']?\s*\/?>/i;
        if (!charset.test(html)) throw new Error('index.html에 <meta charset="UTF-8" />가 없어서 CSP를 넣지 못했어요');
        return html.replace(charset, (m) => `${m}\n    ${tag}`);
      },
    },
  };
}

export default defineConfig({
  base: '/mobinoye/',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      manifest: {
        id: '/mobinoye/',
        name: '모비노예',
        short_name: '모비노예',
        description: '마비노기 모바일 매일·매주 할 일 체크',
        lang: 'ko',
        scope: '/mobinoye/',
        start_url: '/mobinoye/',
        display: 'standalone',
        theme_color: '#0B0C0E',
        background_color: '#0B0C0E',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // 앱 파일만 미리 저장한다(아이콘은 manifest에서 자동 포함). 서버(script.google.com) 요청은 캐시하지 않는다(runtimeCaching 없음).
        globPatterns: ['**/*.{js,css,html}'],
        cleanupOutdatedCaches: true,
        // injectRegister: false이면 플러그인이 이 둘을 켜 주지 않는다. 직접 켜야 열린 창에서도 새 버전이 바로 활성화되고
        // registerSW의 'activated' → onNeedReload(main.tsx reloadWhenIdle)가 실행된다.
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
    cspMeta(),
  ],
});
