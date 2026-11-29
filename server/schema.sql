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
