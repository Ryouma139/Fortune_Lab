import { defineConfig, type Plugin } from 'vite';

/**
 * index.html の <!-- dev-only --> 〜 <!-- /dev-only --> を、公開用のビルドから取り除く。
 * 設計プロトタイプの切り替えバー・設計書・設計メモなど、作る人だけが見るもの用（npm run dev では見える）。
 */
function stripDevOnly(): Plugin {
  return {
    name: 'strip-dev-only',
    apply: 'build',
    transformIndexHtml: (html) => html.replace(/<!-- dev-only -->[\s\S]*?<!-- \/dev-only -->\n?/g, ''),
  };
}

export default defineConfig({
  plugins: [stripDevOnly()],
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
