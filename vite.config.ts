import { defineConfig } from 'vite';

// 開発中は /api を API サーバー（npm run dev:api、server/index.mjs）へ中継する
export default defineConfig({
  server: {
    proxy: {
      '/api': 'http://localhost:8787',
    },
  },
});
