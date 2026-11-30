import { defineConfig, loadEnv, type Plugin } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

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

export default defineConfig(({ mode }) => {
  // 手元の開発（npm run dev）で、Worker から Neon につなぐ先（Hyperdrive の代わり）。
  // .env の DATABASE_URL から、Neon の接続プールを通さないアドレス（-pooler なし）を作る（Hyperdrive が接続をまとめるため）
  const env = loadEnv(mode, process.cwd(), '');
  const local = env.LOCAL_DATABASE_URL || (env.DATABASE_URL ?? '').replace('-pooler.', '.');
  if (local && !process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) {
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = local;
  }

  return {
    // cloudflare()：API（server/worker.mjs）を Cloudflare と同じ仕組み（workerd）で動かす。設定は wrangler.jsonc
    plugins: [stripDevOnly(), cloudflare()],
    // 画面側：サイト（index.html）と記事の管理画面（admin.html）の2ページ（Worker 側のビルドには当てない）
    environments: {
      client: {
        build: {
          rollupOptions: {
            input: {
              main: 'index.html',
              admin: 'admin.html',
            },
          },
        },
      },
    },
  };
});
