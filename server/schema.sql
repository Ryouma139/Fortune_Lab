-- FORTUNE LAB の DB（Neon / PostgreSQL）。npm run db:migrate で流す。何度流しても同じ結果になるように書く。
-- アカウント・課金のテーブル（accounts / subscriptions / events / event_registrations）は有料機能を作るときに追加する。

-- 匿名の利用者。初回アクセス時にサーバーが作る
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  birth_month   smallint CHECK (birth_month BETWEEN 1 AND 12),  -- NULL = 未設定
  merged_into   uuid REFERENCES users (id),                      -- 端末をまとめたとき残った方
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);

-- 端末ごとの合言葉（Cookie の値の SHA-256）
CREATE TABLE IF NOT EXISTS user_devices (
  token_hash    bytea PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_devices_user ON user_devices (user_id);

-- 種の記録（src/types.ts の Seed と同じ項目）
CREATE TABLE IF NOT EXISTS seeds (
  id               text PRIMARY KEY CHECK (char_length(id) BETWEEN 8 AND 64),  -- 端末で作る ID
  user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  recorded_at      timestamptz NOT NULL,
  star             text NOT NULL CHECK (star IN
                     ('hoshi','ne','kaze','hana','mori','ame','umi','taiyo','tsuki','mi','yama','kawa')),
  tags             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
  matched          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(matched) <= 50),
  shown            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(shown) <= 20),
  read             text[] NOT NULL DEFAULT '{}' CHECK (cardinality(read) <= 50),
  experiment_done  boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seeds_user_recorded ON seeds (user_id, recorded_at DESC);

-- 記事。管理画面（/admin.html）から書く。公開側に出すのは status = 'published' かつ published_at を過ぎたものだけ
CREATE TABLE IF NOT EXISTS articles (
  id               text PRIMARY KEY,                -- '<star>/<slug>'。URL は #article/<id>。作った後は変えない
  star             text NOT NULL CHECK (star IN
                     ('hoshi','ne','kaze','hana','mori','ame','umi','taiyo','tsuki','mi','yama','kawa')),
  slug             text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,47}$'),
  kind             text NOT NULL DEFAULT 'worry' CHECK (kind IN ('worry','self','growth')),
  no               integer NOT NULL UNIQUE CHECK (no > 0),  -- LAB NOTE の通し番号
  title            text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  tags             text[] NOT NULL DEFAULT '{}',
  keywords         text[] NOT NULL DEFAULT '{}',    -- 吐き出しとの照合に使う語
  target_keywords  text[] NOT NULL DEFAULT '{}',    -- 狙う検索キーワード（設計メモ）
  body             jsonb,                           -- NULL = 準備中（一覧には出るが本文はない）
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at     timestamptz,                     -- 公開日時。未来なら予約公開
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (id = star || '/' || slug),
  CHECK (status = 'draft' OR published_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS articles_public ON articles (status, published_at);

-- 管理者のログイン（合言葉のハッシュだけを置く）
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash  bytea PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

-- 管理者のパスワード（1行だけ）。管理画面で変えられる。無ければ環境変数 ADMIN_PASSWORD_HASH を使う
CREATE TABLE IF NOT EXISTS admin_credentials (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  password_hash  text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ログイン中の端末の一覧に出す項目
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();  -- 画面で使う番号（合言葉とは別）
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS user_agent text;                              -- ブラウザ・OS（200文字まで）
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS ip text;                                      -- ログインした IP
ALTER TABLE admin_sessions ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS admin_sessions_id ON admin_sessions (id);
