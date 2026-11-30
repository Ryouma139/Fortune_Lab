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

-- お知らせの帯。管理画面で書く。starts_at〜ends_at のあいだ、サイトのいちばん上に出る
CREATE TABLE IF NOT EXISTS announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message     text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 200),
  tone        text NOT NULL DEFAULT 'info' CHECK (tone IN ('info','warn')),  -- ふつう / 注意
  link_label  text CHECK (char_length(link_label) <= 30),
  link_url    text CHECK (link_url ~ '^(https://|#)'),                     -- サイト内（#…）か https のみ
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz,                                                 -- NULL = 終わりを決めない
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at > starts_at),
  CHECK ((link_label IS NULL) = (link_url IS NULL))
);
CREATE INDEX IF NOT EXISTS announcements_period ON announcements (starts_at, ends_at);

-- 利用状況の集計（1日ごとの回数だけ）。誰が何をしたかは記録しない
CREATE TABLE IF NOT EXISTS events_daily (
  day     date NOT NULL,                 -- 日本時間の日付
  event   text NOT NULL,                 -- article_view / vent / vent_no_match / quiz_done / pr_click / card_draw
  key     text NOT NULL DEFAULT '',      -- 記事 ID・星座 ID・PR の置き場所など
  source  text NOT NULL DEFAULT '',      -- どこから（記事の閲覧のみ）
  count   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, key, source)
);

-- 「見る」の月ごとの集計。終わった月は確定させ、種が消えても数は変わらない（server/together.mjs）
CREATE TABLE IF NOT EXISTS together_monthly (
  month       date NOT NULL,                 -- 月の1日（日本時間）
  star        text NOT NULL,                 -- 星座 ID。'_all' はその月の合計
  people      integer NOT NULL,              -- 種を残した人数（匿名 ID の数）
  seeds       integer NOT NULL,              -- 種の数
  tags        jsonb NOT NULL DEFAULT '{}',   -- 選ばれたキーワードの数 {"人間関係": 5}
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (month, star)
);

-- 回数制限のうち、期間の長いもの（ログイン・新しい匿名 ID など）を数える。
-- Cloudflare では拠点ごとに別々に動くので、全体で数えるために DB を使う（server/rateLimit.mjs）
CREATE TABLE IF NOT EXISTS rate_limits (
  key           text NOT NULL,          -- '<種類>:<IP>'
  window_start  timestamptz NOT NULL,   -- 数え始めた時刻（期間ごとに区切る）
  count         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
