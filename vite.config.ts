import { defineConfig } from 'vite';

export default defineConfig({
  // 開発中は /api を API サーバー（npm run dev:api、server/index.mjs）へ中継する
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
  // サイト（index.html）と記事の管理画面（admin.html）の2ページ
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        admin: 'admin.html',
      },
    },
  },
});
