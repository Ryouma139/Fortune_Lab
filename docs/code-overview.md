# FORTUNE LAB コード解説

`main` ブランチ（コミット `0ae95bb`）時点の実装を、機能ごとにコードと対応づけて説明します。
README が「何ができるか・どう運用するか」を扱うのに対し、この文書は「どのファイルの、どの関数が、どう動いているか」を扱います。

---

## 目次

1. [全体像](#1-全体像)
2. [起動の流れ](#2-起動の流れ)
3. [ルーティング](#3-ルーティング)
4. [データ層（レジストリ）](#4-データ層レジストリ)
5. [型定義](#5-型定義)
6. [端末内ストレージ](#6-端末内ストレージ)
7. [機能ごとの実装](#7-機能ごとの実装)
   - 7.1 吐き出しノート / 7.2 照合エンジン / 7.3 今夜の星座カード / 7.4 12の星座グリッド / 7.5 新着・設計書の表
   - 7.6 種の記録 / 7.7 星座ページ / 7.8 記事 / 7.9 知る / 7.10 変わる / 7.11 運営・ポリシー系ページ
8. [共通部品](#8-共通部品)
9. [画面の作り方の約束ごと](#9-画面の作り方の約束ごと)
10. [スタイル](#10-スタイル)
11. [コンテンツの現状](#11-コンテンツの現状)
12. [コードを読んで気づいた点](#12-コードを読んで気づいた点)

---

## 1. 全体像

| 項目 | 内容 |
|---|---|
| ビルド | Vite 5 + TypeScript 5（`strict`、`noUncheckedIndexedAccess`、`noUnusedLocals` など厳しめの設定） |
| 実行時の依存 | なし（フレームワーク・ライブラリを使わない素の DOM 操作） |
| 構成 | 1枚の `index.html` に全ビュー（`<section class="view">`）を置き、URL ハッシュで表示を切り替える SPA |
| サーバー | 不要。データ送信は一切なく、保存は `localStorage` のみ |
| 規模 | TypeScript 約2,900行、CSS 約670行、HTML 約440行 |

### レイヤー構成

```
index.html          静的な骨組み（各ビューの器・固定テキスト・設計書）
   │
src/main.ts         起動：各 feature の init を呼び、ルーターに描画関数を渡す
   │
src/features/       表示と操作（中身のデータは持たない）
   │   ├─ router.ts           ハッシュ → ビュー切替
   │   ├─ ventNote.ts ─────── matcher.ts（照合）
   │   ├─ seeds.ts / selfPage.ts / growthPage.ts（種を読む側）
   │   ├─ starPages.ts / articlePage.ts / infoPage.ts（ページ描画）
   │   └─ tonightCards.ts / starGrid.ts / listings.ts / articleLinks.ts / weekGrid.ts
   │
src/data/           レジストリ：コンテンツを import.meta.glob で自動収集し、検索関数を提供
   │
src/stars/ src/pages/   コンテンツ本体（define* で型付けしたデータだけを書く）
   │
src/lib/            汎用処理（DOM ヘルパー・define ヘルパー・localStorage 保存）
```

依存の向きは「features → data → stars/pages」「features → lib」の一方向で、コンテンツ側は表示コードを一切 import しません（`lib/define.ts` だけを使う）。

---

## 2. 起動の流れ

[src/main.ts](../src/main.ts) が上から順に実行されます。

| 順 | 呼び出し | やること |
|---|---|---|
| 1 | `hydrateIcons()` | HTML 内の `data-ico="mori"` などを持つ SVG に星座アイコンを流し込む |
| 2 | `renderFooterLinks()` | 運営・ポリシー系ページへのフッターリンクを描画 |
| 3 | `initVentNote()` | 吐き出しノートのキーワードボタン生成・イベント登録 |
| 4 | `initTonightCards()` | カード3枚を配る |
| 5 | `initStarGrid()` | 12星座グリッド・生まれ月セレクトを描画 |
| 6 | `renderPosts()` | トップの新着記事6本 |
| 7 | `initStarPages()` + `bindNotesToggle('inotes','v-pillar')` | 星座一覧の描画、星座ページのイベント委譲を登録 |
| 8 | `initArticleView()` | 記事ビューのイベント委譲を登録 |
| 9 | `renderBlueprintTable()` + `bindJumpLinks('jump')` | 設計書の12星座表と目次ジャンプ |
| 10 | `initSelfPage()` / `initGrowthPage()` | 診断フォーム・クセ一覧・ライブラリなど「1回作れば良い部分」を描画 |
| 11 | `initSeeds()` | 種の記録のイベント委譲を登録 |
| 12 | `initRouter({...})` | 現在のハッシュで初回描画し、以後 `hashchange` を監視 |

ポイントは **init（1回だけ）と render（表示のたび）の分離**です。

- `init*`：変わらない部分の描画とイベント登録。イベントはビューのルート要素に**委譲**して登録するので、中身を `innerHTML` で描き直してもリスナーは消えません。
- `render*`：ルーターから表示のたびに呼ばれ、`localStorage` の内容など「変わりうる部分」だけを描き直します。

---

## 3. ルーティング

[src/features/router.ts](../src/features/router.ts)

### `parseHash(hash): Route`

`#` を外して `/` で分割し、各要素を `decodeURIComponent` します。

| ハッシュ | Route | 備考 |
|---|---|---|
| `#self` `#growth` `#seeds` `#blueprint` | `{ view: 同名 }` | |
| `#article` | `{ view: 'article' }` | 一覧 |
| `#article/<star>/<slug>` | `{ view: 'article', id: '<star>/<slug>' }` | 記事 |
| `#article/<x>` | `{ view: 'article', id: '<x>' }` | 該当なしになり「記事が見つかりません」 |
| `#pillar/<星座ID>` | `{ view: 'star', star }` | `isStarId` で検証 |
| `#pillar`（または不正な星座ID） | `{ view: 'pillar-index' }` | |
| `#about` など | `{ view: 'info', id }` | `getInfoPage(head)` が見つかったときだけ |
| それ以外・空 | `{ view: 'site' }` | トップ |

### `initRouter(handlers)` の描画手順

1. `document.title` を初期値に戻す（各 render が必要なら上書き）
2. ビューに応じたハンドラを呼ぶ（`onStar` `onSeeds` `onArticle` `onSelf` `onGrowth` `onInfo`）
3. `SECTIONS` 表に従い、該当する `<section>` 以外に `hidden` を付ける
4. 上部の切替バー（`.switch a`）の `aria-current="page"` を付け替える。`tabOf()` により `#seeds` は「知る」タブ、`#pillar/<id>` は「星座ページ一覧」タブ扱い、運営系ページはどのタブにも属さない
5. `window.scrollTo(0, 0)`

`site` と `pillar-index` と `blueprint` にはハンドラが無く、init 時の描画をそのまま表示します。

---

## 4. データ層（レジストリ）

`src/data/` の各ファイルは、Vite の `import.meta.glob(..., { eager: true })` でコンテンツファイルをビルド時にまとめて読み込みます。**ファイルを置くだけで登録される**仕組みの中核です。

### [stars.ts](../src/data/stars.ts) — 星座

- 読み込み対象：`../stars/*/star.ts`
- 検証：フォルダ名と `id` の不一致、12件・12か月がそろっていない場合に `console.error`
- `STARS`：生まれ月順の配列
- `getStar(id)` / `getBirthStar(month)`：見つからなければ例外
- `isMonth(n)`：1〜12 の整数かを判定する型ガード
- `VENT_CATEGORIES`：吐き出しノートのキーワード8つと、対応する星座（人間関係→森、仕事→太陽、恋愛→花、家族→根、疲れ→雨、自分のこと→月、お金→実、将来→星）

### [articles.ts](../src/data/articles.ts) — 記事

- 読み込み対象：`../stars/*/articles/*.ts`
- パス `../stars/<star>/articles/<slug>.ts` から `star`・`slug`・`id = "<star>/<slug>"` を付与し、`kind` の既定値 `'worry'` を補う
- 検証：星座フォルダが不正、通し番号 `no` の重複を `console.error`
- `ARTICLES`：`no` の降順（＝新しい順）
- 主な関数

| 関数 | 用途 |
|---|---|
| `getArticle(id)` / `getArticleIn(star, slug)` | 記事を引く（`Map` で O(1)） |
| `articleHref(a)` | `#article/<id>` |
| `isPublished(a)` | `body` があれば公開、無ければ準備中 |
| `articleNo(a)` | `No.031` のような3桁ゼロ埋め |
| `articlesOf(star)` | その星座の記事。公開済み→準備中、それぞれ新しい順 |
| `articlesByKind(kind)` | 種別ごと。並びは同上 |
| `KIND_LABEL` | `worry`→悩み×星座、`self`→知る、`growth`→変わる |

### [pillars.ts](../src/data/pillars.ts) — 詳細版の星座ページ

- 読み込み対象：`../stars/*/pillar.ts`（任意ファイル）
- `getPillar(id)`、`hasDetailedPillar(id)`。ある星座は詳細版、無い星座はテンプレ版で描画される

### [pages.ts](../src/data/pages.ts) — 運営・ポリシー系ページ

- 読み込み対象：`../pages/*.ts`。ファイル名と `id` の不一致を検出
- `FOOTER_ORDER = ['about','ad-policy','guide','soudan','privacy']`。`footerPages()` はこの順に並べ、未登録のページを末尾に足す

### [icons.ts](../src/data/icons.ts) — アイコン

- `ICONS`：12星座の SVG パス（`viewBox 0 0 40 40`、線画で統一。`class="fill"` の部分だけ塗り）
- `CARD_BACK_ICON`：カード裏面の紋章
- `isStarId(v)`：`ICONS` のキーかどうかで判定する型ガード。**星座IDの正当性判定はすべてこれを使う**（URL・`data-*` 属性・localStorage の値の検証）
- `iconSvg(inner, cls)` / `starIcon(id, cls)`：`<svg class="ico">` 文字列を返す
- `hydrateIcons(root)`：静的 HTML 内の `[data-ico]` を埋める

---

## 5. 型定義

[src/types.ts](../src/types.ts) にすべての型があり、コメントがそのままコンテンツ執筆ルールの説明を兼ねています。

| 型 | 用途 | 主なフィールド |
|---|---|---|
| `StarId` | 12星座のID（＝フォルダ名） | `'hoshi' \| 'ne' \| …` |
| `Month` | 1〜12 のリテラル型 | |
| `Star` | `star.ts` の中身 | `name` `month` `view`（観点） `origin` `keywords`（3つ固定のタプル） `worry`（「／」区切り） `fortune` `habit` `experiment` `matchWords` `question` `week` |
| `WeekPlan` | 月曜始まり7日分 | 長さ7のタプル型なので、6日分や8日分は型エラーになる |
| `PillarDetail` | `pillar.ts` の中身 | `headline` `intro` `why` `strengths` `stumbles` `worries[]` `work?` `cta` `related` `faq` |
| `PillarWorry` | 詳細版の「あって当然の悩み」1件 | `title` `fortune` `habit` `experiment` `article?`（同じ星座の slug） |
| `WorkBlock` | 自己分析ワークの部品（判別共用体） | `scale` / `checklist` / `cards` |
| `ArticleInput` | 記事ファイルの中身 | `kind?` `no` `title` `tags` `keywords` `targetKeywords?` `updated?` `body?` |
| `ArticleBody` | 記事本文 | `lead` `ventPrompt` `voices?` `reading?` `experiment` `cta?` `next?` `faq?` |
| `Article` | 読み込み後の記事 | `ArticleInput` ＋ `star` `slug` `id`、`kind` は必須 |
| `Seed` | 種（吐き出しの記録） | `id` `at` `star` `tags` `matched` `shown` `read` `experimentDone` |
| `InfoPage` / `InfoSection` / `InfoContact` | 運営・ポリシー系ページ | セクションは段落・リスト・表・窓口・リンクを任意に組み合わせる |
| `Route` / `TabKey` | ルーティング | |

[src/lib/define.ts](../src/lib/define.ts) の `defineStar` `definePillar` `defineArticle` `definePage` は**値をそのまま返すだけ**の関数で、コンテンツファイルに型チェックと補完を効かせるためにあります。

---

## 6. 端末内ストレージ

外部への送信は一切ありません。保存するのは次の2キーだけで、どちらも読み書きを `try/catch` で包み、プライベートウィンドウなどで `localStorage` が使えなくても画面は壊れません。

### 種：`fortunelab.seeds.v1`（[src/lib/seedStore.ts](../src/lib/seedStore.ts)）

- 値：`Seed[]` の JSON。**新しい順**（先頭に追加）
- 上限：`MAX_SEEDS = 300`。保存時に301件目以降を切り捨て
- 読み込み時は `isSeed()` で1件ずつ形を検証し、壊れたデータや未知の星座IDは捨てる
- ID は `crypto.randomUUID()`、使えない環境では時刻＋乱数

| 関数 | 動作 |
|---|---|
| `loadSeeds()` | 全件取得（失敗時は空配列） |
| `addSeed(seed)` | 先頭に追加。成否を `boolean` で返す |
| `updateSeed(id, fn)` | 該当する種を `fn` で置き換え |
| `markRead(seedId, articleId)` | `read` に記事IDを追加（重複しない） |
| `removeSeed(id)` / `clearSeeds()` | 1件削除 / キーごと削除 |

### 生まれ月：`fortunelab.birthMonth.v1`（[src/lib/birthStore.ts](../src/lib/birthStore.ts)）

- 値：`"1"`〜`"12"`。`loadBirthMonth()` は `isMonth` で検証し、不正なら `null`
- 書き込む場所：トップの生まれ月セレクト（`#bm`）と、星座一覧の生まれ月セレクト（`#idx-bm`。「選んでください」に戻すと削除）
- 読む場所：トップ・星座一覧の初期値、「変わる」の1週間の実験

---

## 7. 機能ごとの実装

### 7.1 吐き出しノート（トップ）

[src/features/ventNote.ts](../src/features/ventNote.ts) ／ HTML は `index.html` の `#pad` 内

**画面要素**：キーワードボタン（`#cats`）、本文（`#vent`）、文字数（`#count`）、「種として記録する」（`#vent-keep`、初期オン）、「吐き出す」（`#vent-go`）、返事（`#reply`）、「夜空に流す」（`#release`）

**状態**：`selected: Set<StarId>`（押されたキーワードの星座）、`vented: boolean`（同じ文章で二重に種を作らないためのフラグ）

**流れ**

1. キーワードボタンは `VENT_CATEGORIES` から生成。クリックで `aria-pressed` を切り替え、`vented = false` に戻す
2. 入力のたびに文字数（前後の空白を除く）を表示。0文字か、送信済みなら「吐き出す」を無効化
3. 「吐き出す」を押すと
   - `matchVent(本文, 選んだ星座)` で今夜の星座・関連記事・つらさのサインを判定（[7.2](#72-照合エンジン)）
   - 記録オンなら `Seed` を組み立てて `addSeed`。**本文は Seed に入れない**。入るのは選んだキーワードのラベル、照合で見つかった辞書の語、表示した記事ID
   - 返事を描画：つらさのサインがあれば `#rp-alert`（相談窓口の案内）を表示、今夜の星座名・観点、受け止めの一文（文字数入り）、星座の声・思考のクセ・今日の実験、関連記事（0件なら星座ページへの案内）、星座ページへのリンク、記録の結果メッセージ
   - `vented = true`
4. 返事の中の記事リンクは `bindReadTracking(reply)` により、クリック時に `markRead` で既読を記録（記録した種がある場合のみ）
5. 「夜空に流す」：テキストエリアに `.release` クラスを付けてアニメーションさせ、900ms 後（`prefers-reduced-motion` なら即時）に本文を空にし、プレースホルダーを「流しました。…」に変え、返事を閉じる

> 初期表示のテキストエリアには、`index.html` に書かれた例文（同僚の一言…）が入っています。

### 7.2 照合エンジン

[src/features/matcher.ts](../src/features/matcher.ts) の `matchVent(rawText, selected): MatchResult`

すべてブラウザ内の文字列処理です。本文を小文字化し、辞書の語を `String.prototype.includes`（**部分一致**）で探します。

**星座の判定**

```
星座スコア = (キーワードで選ばれていれば 3) + (その星座の matchWords が本文に含まれる数 × 1)
```

- スコアの降順、同点は生まれ月順（1月の星が先）
- 最高点が0なら、既定の **月の星座（`tsuki`、自己理解）** にする
- 2位のスコアが1以上なら「次点の星座」（`second`）

**関連記事の選定（最大3本）**

```
記事スコア = (今夜の星座の記事なら 3 ／ 次点の星座の記事なら 1) + (記事の keywords が本文に含まれる数 × 2)
```

- スコア0の記事は除外し、降順で上位3本。同点は `ARTICLES` の並び（新しい順）
- 準備中の記事も対象（リストには「準備中」と表示される）

**その他の出力**

- `matched`：見つかった辞書の語（星座の照合語と記事の照合語の和集合）。最大8語
- `crisis`：`CRISIS_WORDS`（死にたい／消えたい／自殺／生きていたくない／いなくなりたい／終わりにしたい）のいずれかを含むか

**例**：「同僚の一言がずっと頭から離れない。気にしすぎだと分かっているけど、明日また顔を合わせるのが少し憂うつ。」（キーワード未選択）

- 森の照合語のうち「同僚」「一言」「合わせ」が当たり、森が3点で今夜の星座
- 記事「人間関係に疲れた夜に」（森・`tired`）は 星座一致3 ＋ 照合語「同僚」「一言」「顔を合わせ」「気にしすぎ」4語×2 ＝ 11点で1位

### 7.3 今夜の星座カード

[src/features/tonightCards.ts](../src/features/tonightCards.ts)

- `deal()`：`shuffle(STARS)`（Fisher–Yates）から3枚を取り、裏向きのカード（A・B・C）として描画
- カードクリック：1回だけ有効（`picked`）。めくったカードに `.flipped`、ほかに `.dim` を付け、星座の声・思考のクセ・今日の実験を表示
- 「別の3枚を並べる」（`#redraw`）で配り直し
- 結果はどこにも保存しない

### 7.4 12の星座グリッドと生まれ月

[src/features/starGrid.ts](../src/features/starGrid.ts)

- 12星座のボタンを月順に描画。押すと右の詳細パネル（`#detail`）に、観点・キーワード・由来・あって当然の悩み・星座の声・思考のクセ・今日の実験・星座ページへのリンクを表示
- 生まれ月セレクト（`#bm`）：保存値、無ければ5月（森）を初期表示。変更時に `saveBirthMonth` し、該当星座に `.mine` を付けて詳細を表示
- 初期値の5月は**表示用の既定値で、保存はされない**（変更したときだけ保存）

### 7.5 新着記事と設計書の表

[src/features/listings.ts](../src/features/listings.ts)

- `renderPosts()`：`ARTICLES` の先頭6本（通し番号の大きい順）をカードで表示。チップは星座名＋タグ（「PR」は警告色、「実験」「吐き出し」を含むタグは真鍮色）
- `renderBlueprintTable()`：設計書ビューの12星座表（`#bp-stars`）を `STARS` から生成

### 7.6 種の記録（`#seeds`）

[src/features/seeds.ts](../src/features/seeds.ts)

`renderSeeds()` が表示のたびに `loadSeeds()` から全体を描き直します。

| 部分 | 内容 |
|---|---|
| 空のとき | 「まだ種はありません」と吐き出しノートへの案内 |
| あなたの星図 | 「すべて」＋12星座のボタン。各ボタンに件数、最多の星座に `.top`、0件は `disabled`。押すと `filter` で絞り込み |
| 繰り返しの案内 | 直近14日（`REPEAT_DAYS`）で同じ星座が3回（`REPEAT_COUNT`）以上なら、PR表記付きの「話して整理する」案内を1つ出す（月順で最初に条件を満たした星座） |
| 種の一覧 | 1件ごとに日時（`Intl.DateTimeFormat('ja-JP')`）、星座、キーワード（選んだもの＝真鍮色、照合語＝通常色）、表示した記事（既読は「読んだ」）、今日の実験のチェックボックス、星座ページへのリンク、「この種を消す」 |
| フッター | 「すべての種を消す」 |

イベントは `initSeeds()` で `#seeds-root` に委譲：

- `[data-filter]` クリック → 絞り込みを変えて再描画
- `[data-del]` クリック → `confirm` 後に `removeSeed`
- `#seeds-clear` クリック → `confirm` 後に `clearSeeds`
- `[data-exp]` チェック変更 → `updateSeed` で `experimentDone` を更新（再描画はしない）
- 記事リンク → `bindReadTracking` で既読を記録

### 7.7 星座ページ（`#pillar`、`#pillar/<id>`）

[src/features/starPages.ts](../src/features/starPages.ts)

#### 一覧（`#pillar`）

- `renderIndex()`：春（3〜5月）・夏（6〜8月）・秋（9〜11月）・冬（12〜2月）の4区分でカードを並べる。各カードに月、詳細版／テンプレ版の別、観点、あって当然の悩み、記事数
- `initIndexBirth()`：生まれ月セレクト（`#idx-bm`）。選ぶと該当カードに `.mine`、生まれ星座へのリンクを表示し保存
- 設計メモの表示切替は `main.ts` の `bindNotesToggle('inotes', 'v-pillar')`

#### 各星座ページ（`renderStarPage(id)`）

`getPillar(id)` があれば `renderDetail`、無ければ `renderTemplate` で `#star-page` を丸ごと描画し、`document.title` を「〇の星座｜FORTUNE LAB」にします。

共通部品：`hero`（パンくず・見出し・キーワードチップ・大きいアイコン）、`ventPad`（送信しない吐き出し欄。照合はしない）、`profile`、`why`（由来。`figure` があれば SVG 図、無ければアイコン）、`articlesBlock`、`ctaBox`（PR表記付き）、`relLink`、`faqBlock`（独自星座の説明を先頭に自動挿入し、相談窓口の案内と執筆者欄を付ける）、`neighbors`（前後の月の星座）

**詳細版**（現在は森のみ。[src/stars/mori/pillar.ts](../src/stars/mori/pillar.ts)）

セクションを `Section { id, toc, title?, html }` の配列で組み立て、本文と目次を同じ配列から生成します。見出し番号は `title` のあるセクションだけに振られます。

| 順 | id | 内容 |
|---|---|---|
| 1 | `p-vent` | 冒頭文＋強調文、吐き出し欄（見出し番号なし） |
| 2 | `p-about` | プロフィール表、なぜこのモチーフか |
| 3 | `p-two` | 強み（表）とつまずき（裏）、表裏の一文 |
| 4 | `p-worries` | あって当然の悩み。`<details>` の開閉式で、1件目だけ開いた状態。`article` があれば記事へのリンク |
| 5 | `p-work` | 自己分析ワーク（`work` がある場合のみ） |
| 6 | `p-week` | 1週間の実験（`weekGrid`） |
| 7 | `p-cta` | 話して整理する（PR枠はここ1か所） |
| 8 | `p-articles` | その星座の記事一覧と、`related` の関連星座 |
| 9 | `p-faq` | よくある質問 |

目次リンクは `data-pjump` を持ち、クリックで `scrollToSection`（固定ヘッダー分60pxずらしたスムーズスクロール）。

**自己分析ワーク**（`workBlock`）

| kind | 表示 | 操作 |
|---|---|---|
| `scale` | 段階ボタン（ドット数で強さを表現） | クリックで `aria-pressed` を切り替え、選んだ段階の `label`・`desc` と `outro` を表示。初期値は `defaultIndex` |
| `checklist` | チェックボックス | チェック数が0なら `zero`、1以上なら `some` の `{n}` を件数に置き換えて表示 |
| `cards` | 例文カード | 操作なし |

ワークの結果は保存しません。イベントは `#star-page` に委譲し、表示中の `PillarDetail` をモジュール変数 `current` で参照します。

**テンプレ版**（`star.ts` だけの11星座）

見出し文は `「<観点>の悩みとの付き合い方」` で自動生成。`worry` を「／」で分割して悩みの一覧を作り、次の順で並べます：冒頭＋吐き出し欄 → 〇の星座とは → あって当然の悩み → 星座からのメッセージ → 今日の実験 → 1週間の実験 → 記事 → 話して整理する → 一緒に読みたい星座（前後の月の星座と一覧） → よくある質問。

**設計メモ**：`NOTES` の各文を `.note` として埋め込み、`#snotes` チェックボックスで `.show-notes` を切り替えます（CSS で表示・非表示）。状態はモジュール変数 `notesOn` で、ページを移っても保たれます。

### 7.8 記事（`#article`、`#article/<star>/<slug>`）

[src/features/articlePage.ts](../src/features/articlePage.ts) の `renderArticleView(id?)`

| 状態 | 表示 |
|---|---|
| `id` なし | 記事一覧（`renderList`） |
| `id` あり・該当なし | 「記事が見つかりません」 |
| `body` あり | 本文（`renderBody`）＋サイドバー |
| `body` なし | 準備中ページ（`renderDraft`）＋サイドバー |

**一覧**：公開本数／準備中本数、星座ごとの件数付き絞り込みボタン（0件は無効）、星座ごとのグループ（通し番号・タイトル・公開／準備中）。絞り込みは `listFilter` に保持。

**本文**（「A記事テンプレート」の順）

1. パンくず、タイトル（`【〇の星座】` を自動で付ける）、チップ、LAB NOTE番号、更新日（`2026.11.23` 形式）
2. リード
3. 目次（`voices` があるときだけ「みんなの『わかる』」が入る）
4. まず吐き出す（`ventPrompt` 付きの吐き出し欄。照合はしない）
5. みんなの「わかる」（`voices` があれば）
6. 星座からのメッセージ（`reading.fortune` / `reading.habit`、省略時は星座データ）
7. 今日の実験＋PR枠（`cta` 省略時は `DEFAULT_CTA`）
8. 次に読む（`next` の星座。自分の星座は除外）と診断への案内
9. よくある質問（独自星座の説明を先頭に自動挿入）
10. 執筆者欄

**サイドバー**（`sideBox`）：診断への誘導、PR（電話占いの選び方）、同じ星座のほかの記事（最大5本）。

**準備中ページ**：星座の声・思考のクセ・今日の実験と星座ページへのボタン。

設計メモの切替（`#anotes`）は星座ページとは別の `notesOn` を持ちます。

### 7.9 知る（`#self`）

[src/features/selfPage.ts](../src/features/selfPage.ts)

**1. 今夜の星座診断**

- 12星座の `question` を1問ずつ並べたフォーム。回答は「当てはまる 2点／少し 1点／当てはまらない 0点」
- 回答数を `n / 12` で表示し、12問すべて答えるまで「結果を見る」は無効
- 判定：得点の降順、同点は生まれ月順。最高点が0なら「今夜は、大きく揺れている星座はなさそうです」
- 結果：星座の声・思考のクセ・今日の実験、2位（1点以上のとき）、その星座の記事3本、星座ページへのボタン
- 「はじめからやり直す」は `<button type="reset">`。`reset` イベントの直後は値がまだ残っているため、`setTimeout(update, 0)` で進捗を更新
- 回答は保存しない

**2. 12の思考のクセ**：12星座の `habit` をカードで一覧（星座ページへのリンク）

**3. あなたの星図**：`renderSelfPage()` で表示のたびに更新。種の星座別件数を横棒グラフにし、最多の星座（同数なら複数）を文章で示す

**4. 知る記事**：`articlesByKind('self')`

`topSeedStar()`（種がいちばん多い星座。同数なら、より新しい種を持つ星座）もここにあり、「変わる」から使われます。

### 7.10 変わる（`#growth`）

[src/features/growthPage.ts](../src/features/growthPage.ts)

**1. 実験の記録**（表示のたびに更新）

- `experimentDone` が `true` の種だけを数え、「今月やってみた実験」と「これまでの合計」を表示
- 直近5件を日付・星座の実験文で一覧
- できなかった数は出さない

**2. 今日の実験ライブラリ**（起動時に1回作成）

- `collectExperiments()`：各星座の `experiment` と、詳細版の `worries[].experiment` を集める
- 句読点・かぎ括弧・空白を除いた文字列で重複を判定して1つにまとめる
- 星座の絞り込みボタン（件数付き）→ カード一覧（星座名と出どころのチップ）

**3. 1週間の実験**（表示のたびに更新）

表示する星座の優先順位：

1. このページで選んだ星座（`weekStar`。ページを開き直すたびにリセット）
2. 生まれ星座（保存された生まれ月）
3. 種がいちばん多い星座
4. 森

生まれ星座のタブには「（生まれ星座）」と付き、今日の曜日がハイライトされます（`weekGrid`）。

**4. 変わる記事**：`articlesByKind('growth')`

**5. 続けても変わらないとき**：PR表記付きの「話して整理する」案内。リンク先は種の最多星座のページ（種が無ければ一覧）

### 7.11 運営・ポリシー系ページ（`#about` など）

[src/features/infoPage.ts](../src/features/infoPage.ts) ／ 中身は [src/pages/](../src/pages/)

- `renderInfoPage(id)`：パンくず、英字の小見出し、タイトル、リード、例文の注意書き（`draftNote` があるとき）、セクション、最終更新日、ほかのページへのリンク
- セクションは `paragraphs` → `list` → `table` → `contacts` → `after` → `links` の順に、あるものだけ描画
- 相談窓口（`contacts`）は電話番号を `tel:` リンクに変換（数字と `#` 以外を除去）、公式サイトは別タブ（`rel="noopener"`）
- フッターのリンクは `renderFooterLinks()` で全ページ共通に描画

| ファイル | ページ |
|---|---|
| `about.ts` | 運営者情報 |
| `ad-policy.ts` | 広告掲載ポリシー |
| `guide.ts` | 占いとの付き合い方 |
| `soudan.ts` | 相談窓口一覧（救急・警察・厚生労働省「まもろうよ こころ」など） |
| `privacy.ts` | プライバシーポリシー |

いずれも `draftNote` 付きの例文で、公開前に差し替える前提です。

---

## 8. 共通部品

### [src/lib/dom.ts](../src/lib/dom.ts)

| 関数 | 内容 |
|---|---|
| `byId<T>(id)` | `getElementById` して、無ければ例外。HTML とコードのずれを起動時に見つける |
| `esc(text)` | `& < > " '` をエスケープ。`innerHTML` に入れるコンテンツ由来の文字列はすべてこれを通す |
| `shuffle(items)` | Fisher–Yates。元の配列は変えない |
| `scrollToSection(id, offset=60)` | 固定ヘッダー分ずらしてスムーズスクロール |
| `bindJumpLinks(attr)` | `[data-<attr>]` リンクをページ内ジャンプにする（設計書の目次） |
| `bindNotesToggle(checkboxId, targetId)` | チェックボックスで `.show-notes` を切り替える |

### [src/features/articleLinks.ts](../src/features/articleLinks.ts)

- `articleList(articles, seedId, read)`：記事リスト（アイコン・星座名・番号・準備中・既読・タイトル）。`seedId` を渡すと各リンクに `data-seed` が付く
- `bindReadTracking(root)`：`a[data-article][data-seed]` のクリックを委譲で拾い `markRead`。吐き出しの返事と種の記録で使う

### [src/features/weekGrid.ts](../src/features/weekGrid.ts)

- `weekGrid(star)`：月〜日の7マス。`(getDay() + 6) % 7` で月曜を0にして今日に `.today` を付ける

---

## 9. 画面の作り方の約束ごと

コード全体で一貫しているパターンです。新しい機能を足すときも合わせると読みやすさが保てます。

1. **HTML 文字列を組み立てて `innerHTML` に入れる**。テンプレートエンジンは使わない。差し込む文字列は必ず `esc()` を通す（`id` など内部で決まる値は例外）
2. **イベントは委譲**。ビューのルートに1つだけリスナーを付け、`closest('[data-xxx]')` で対象を判定する。描き直してもリスナーを付け直す必要がない
3. **操作対象の識別は `data-*` 属性**（`data-id` `data-filter` `data-del` `data-exp` `data-scale` `data-check` `data-pjump` `data-lib` `data-week` `data-afilter` `data-article` `data-seed`）。値は `isStarId` などで検証してから使う
4. **状態はモジュール変数**（`filter` `listFilter` `libFilter` `weekStar` `notesOn` `current`）。グローバルな状態管理は持たない
5. **アクセシビリティ**：切替ボタンは `aria-pressed`、結果表示は `aria-live="polite"`、ナビは `aria-label`、アイコンは `aria-hidden`、アニメーションは `prefers-reduced-motion` に対応
6. **失敗しても壊さない**：ストレージは `try/catch`、不正なデータは型ガードで捨てる、コンテンツの不備は `console.error` で知らせて表示は続ける

---

## 10. スタイル

[src/style.css](../src/style.css)（約670行、1ファイル）

- **色はトークン**（`--bg` `--surface` `--ink` `--muted` `--brass` `--indigo` `--night` `--gold` `--warn` など）を `:root` に定義
- **ダークモード**：`prefers-color-scheme: dark` で切り替え。`data-theme="light"` / `"dark"` で強制もできる
- **フォント**：見出しは Shippori Mincho B1（明朝）、本文は Zen Kaku Gothic New、ラベルは IBM Plex Mono
- **レスポンシブ**：主なブレークポイントは 900px と 560px
- **設計メモ**：`.note` は通常非表示で、親に `.show-notes` が付いたときだけ表示
- セクション構成：サイト共通 → トップ（吐き出し・カード・12星座）→ 記事 → 設計書 → 星座ページ（詳細版・一覧・テンプレ版）→ 吐き出しの返事 → 種の記録 → 記事一覧 → 知る・変わる → 運営系ページ

---

## 11. コンテンツの現状

### 星座

12星座すべてに `star.ts` があります。詳細版の星座ページ（`pillar.ts`）は**森のみ**です。

### 記事（17本。公開1本・準備中16本）

| No. | 星座 | slug | kind | タイトル | 状態 |
|---|---|---|---|---|---|
| 33 | 森 | group | worry | グループの中で浮いている気がするとき | 準備中 |
| 32 | 森 | line | worry | LINEの返信が気になる夜の過ごし方 | 準備中 |
| 31 | 森 | tired | worry | 人間関係に疲れた夜に｜ちょうどいい距離の見つけ方 | **公開** |
| 30 | 根 | parents | worry | 親にわかってもらえないとき、まず書き出したい3つのこと | 準備中 |
| 29 | 森 | refuse | growth | 断れない自分がしんどい人の、やさしい断り方 | 準備中 |
| 28 | 雨 | rest | growth | やる気が出ない日は、雨の日。休むことに罪悪感がある人へ | 準備中 |
| 27 | 星 | monthly | worry | 12の星座 12月のメッセージ｜あなたの生まれ星座は？ | 準備中 |
| 26 | 太陽 | review | worry | 電話占いで職場の悩みを話してみた｜体験レビュー | 準備中 |
| 25 | 太陽 | fit | self | 仕事が向いていない気がするときに見直したい3つのこと | 準備中 |
| 24 | 花 | unrequited | growth | 片思いがつらい夜に、自分を大切にするための実験 | 準備中 |
| 23 | 月 | self | self | なぜ自分を責めてしまうのか｜気分の波と思考のクセ | 準備中 |
| 22 | 実 | money | worry | お金の不安が消えないとき、最初に書き出すこと | 準備中 |
| 21 | 川 | habit | growth | 続けられない自分を責めない、2分習慣のつくり方 | 準備中 |
| 20 | 風 | change | worry | 変化が怖いときの、小さな決め方 | 準備中 |
| 19 | 星 | future | worry | 将来が不安で眠れない夜に | 準備中 |
| 18 | 山 | place | worry | 居場所がないと感じるとき | 準備中 |
| 17 | 海 | try | growth | やりたいことが分からない人の「10分の試し方」 | 準備中 |

本文の見本は [src/stars/mori/articles/tired.ts](../src/stars/mori/articles/tired.ts)、準備中記事の最小形は [src/stars/mori/articles/group.ts](../src/stars/mori/articles/group.ts) です。

---

## 12. コードを読んで気づいた点

README の「既知の小さな課題」に載っていないもので、コードから読み取れたものです。どれも動作を壊すものではありません。

### リンク先が仮のもの

| 場所 | 現在のリンク先 | 想定 |
|---|---|---|
| `index.html:111` 新着LAB NOTEの「すべて見る」 | `#site`（トップのまま） | `#article` |
| `index.html` サイドの「比較ページを見る」 | `#site` | 比較記事 |
| `articlePage.ts` の `sideBox`「比較を見る」と本文PR枠 | 表示中の記事自身 | 比較記事 |
| `starPages.ts` の `ctaBox`「電話占いの選び方を見る」 | 表示中の星座ページ | 比較記事 |

比較記事（README の `/compare/`）がまだ無いための仮置きと思われます。

### 動作の細かい点

- **生まれ月セレクトの同期**：トップ（`#bm`）と星座一覧（`#idx-bm`）は同じキーに保存しますが、トップのセレクトは起動時にしか値を読みません。星座一覧で変えても、再読み込みするまでトップの表示は前の月のままです
- **照合で何も当たらないとき**：今夜の星座が月の星座になり、月の星座の記事は星座一致の3点が付くため、文章と無関係でも関連記事として出ます（現在は「なぜ自分を責めてしまうのか」）
- **詳細版・記事内の吐き出し欄**：送信も保存もしない入力欄で、トップの吐き出しノートのような照合や種の記録はしません
- **種の上限**：300件を超えると古いものから黙って消えます。画面上の案内はありません
- **記事一覧の `document.title`**：「FORTUNE LAB サイト設計」になります（ほかのページは「〇〇｜FORTUNE LAB」）
- **実験の記録の文面**：種に記録した実験文ではなく、その星座の `experiment` を表示します。種の側に実験文を持っていないためで、将来星座の実験文を書き換えると過去の記録の表示も変わります
