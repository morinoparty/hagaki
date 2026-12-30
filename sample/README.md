# hagaki コンテンツフォーマット

コンテンツリポジトリ（GitHub をストレージとして使う側）のディレクトリレイアウトと
ファイルフォーマットの定義。このディレクトリはそのリファレンス実装を兼ねる。

## ディレクトリレイアウト

```text
content/
├── article/
│   └── <uuid>/                 # 記事ディレクトリ（uuid = frontmatter の uuid と一致）
│       ├── index.mdx           # 記事本体（frontmatter + MDX）
│       ├── info.json           # 生成物: 記事メタデータ（手書きしない）
│       └── assets/
│           └── <imageId>.avif  # 記事に属する画像（imageId は uuid、AVIF 固定）
├── categories/                 # 任意。カテゴリを使わないなら置かない
│   └── <slug>.json             # カテゴリ定義（slug = ファイル名）
├── article.json                # 生成物: 全記事 manifest
├── slug-index.json             # 生成物: slug → uuid マップ（issue #4）
└── categories.json             # 生成物: カテゴリ一覧（カテゴリが無ければ生成しない）
```

- `slug` は変わりうるが `uuid` は記事の一生を通じて不変。パスは常に uuid ベース。
- 上の名前 (`article` / `index.mdx` / `assets` / 3 つの manifest) は
  `ContentLayout` の既定値。変える場合は client・`hagaki generate --layout`・
  `createContentApp`・`<HagakiImageConfig>` に同じ値を渡す
  （ルートの README の「コンテンツのレイアウト」を参照）。`info.json` と
  `categories/` の名前は固定。
- 「生成物」は手書き・コミットせず、コンテンツリポジトリへの push で走る
  GitHub Actions が生成して、そのまま `cf deploy` で Static Assets に含める。
  詳細は[生成物](#生成物github-actions)を参照。

## 記事 frontmatter（`article/<uuid>/index.mdx`）

YAML。js-yaml 3 の `safeDump` でシリアライズされる形（2スペースインデント、旧 gray-matter と同じ出力）に合わせる。js-yaml 5 で同じ出力になるよう、`src/api/frontmatter.ts` が js-yaml 3 の規則を再現している。`---` 以外のフェンス（`---js` / `---json` など）は不正な frontmatter として扱う。

| フィールド             | 型                          | 必須 | 説明                                                                                      |
| ---------------------- | --------------------------- | ---- | ----------------------------------------------------------------------------------------- |
| `title`                | string                      | ✓    | 記事タイトル                                                                              |
| `slug`                 | string                      | ✓    | URL 用スラッグ。変更可                                                                    |
| `uuid`                 | string (UUID)               | ✓    | ディレクトリ名と一致。不変                                                                |
| `category`             | string                      | –    | カテゴリの `slug` を参照。カテゴリを使わないなら省略（空なら書かない）                    |
| `description`          | string                      | –    | 概要。空なら省略（`''` は書かない）                                                       |
| `draft`                | boolean                     | –    | `true` で下書き。公開記事では省略（`false` は書かない）                                   |
| `editor`               | string[]                    | –    | 編集者として指定する認証ユーザー ID（better-auth の `session.user.id`）の配列。空なら省略 |
| `thumbnail`            | object                      | –    | サムネイル。無い記事では省略                                                              |
| `thumbnail.imageId`    | string (UUID)               | ✓*   | `assets/<imageId>.avif` を指す。パスは uuid + imageId から導出できるので書かない          |
| `thumbnail.blurhash64` | string                      | ✓*   | blurhash を **base64 エンコード**した文字列（下記参照）                                   |
| `option`               | object                      | –    | カテゴリが宣言した追加フィールドの値。無い記事では省略                                    |
| `option.<key>`         | string \| number \| boolean | –    | [カテゴリの `option.<key>`](#カテゴリcategoriesslugjson) に対応する値                     |
| `modified`             | object[]                    | –    | 移行用。[git 以前の編集履歴](#移行-git-以前の編集履歴modified)。移行記事以外では省略      |

\* `thumbnail` を書く場合は必須。

表にないトップレベルのキーは[その他のキー（`extra`）](#その他のキーextra)として保持される。

### カテゴリ固有の値（`option`）

記事が属するカテゴリが `option` で宣言したフィールドの値を、同じキーで
`option` の下に持つ。トップレベルではなくネストするので、カテゴリが新しい
キーを宣言しても `title` などの予約キーとぶつからない。

```yaml
option:
    x: 1000
    world: overworld
```

型は宣言に従うスカラー（string / number / boolean）のみ。`type: "enum"` の
フィールドは選択肢の `id` を入れる。hagaki は値の意味を検証せず、
スカラー以外（日付・ネストしたマップなど）は読み込み時に捨てる。

### 下書き（`draft`）

`draft: true` の記事はリポジトリには存在するが、公開されない:

- 生成物の `article.json` / `slug-index.json` に**載らない**
  （`info.json` は生成される — 公開への切り替えが manifest の差分だけで済む）。
- 配信 worker（`hagaki/content-worker`）が `article/<uuid>/` 配下
  （`index.mdx` / `info.json` / `assets/*`）への直接アクセスを 404 にする。
- 閲覧・編集はリポジトリ経由（`posts.getFromRepo` / `posts.listUuidsInRepo`）のみ。

公開するときは frontmatter から `draft` を消す（`savePost` は `draft` が
falsy なら書き出さない）。

### 編集者の指定（`editor`）

`editor` は、記事の編集者として指定するユーザーの認証ユーザー ID を並べる。
ID は利用側の認証が返す安定した ID（better-auth なら `session.user.id`、
`userIdFromSession` で取れる値）で、git 履歴の `userId` と同じ値になる。
hagaki は ID の中身を解釈しない（例では OIDC の `sub` が UUID のプロバイダを想定）:

```yaml
editor:
    - 069a79f4-44e9-4726-a5be-fca90e38aaf5
    - 853c80ef-3c37-49fd-aa49-938b674adae6
```

- 読み込み時（`parsePostMarkdown` / `parseEditorList`）は、各要素を trim し、
  空の要素と重複を取り除く。YAML の配列だけを受け付け、カンマ区切りの文字列
  （`editor: "id1, id2"`）などそれ以外の形は無視する。
- 何も残らなければ省略する（`savePost` は空の配列を書き出さない）。
- hagaki は値を運ぶだけで、権限として扱わない。「指定したユーザーだけが
  編集できる」といった意味づけは利用側のアプリが決める。
- 生成物には載らない（`info.json` / `article.json` の `editors` は git 履歴から
  畳んだ「実際に編集した人」で、別物）。

### その他のキー（`extra`）

上の表にないトップレベルのキー（`tags` / `lang` / `publishedAt` など）は、
`parsePostMarkdown` が `PostDetail.extra` にファイル内の順で入れ、
`savePost` が既知のキーの後ろに同じ順で書き戻す。カテゴリを持たない
ブログなど、`option` に収まらない値を持たせたいときに使う。

```yaml
title: …
tags:
    - minecraft
lang: ja
```

- hagaki は値を運ぶだけで解釈・検証しない。
- 既知のキーと同じ名前のキーが `extra` にあっても無視する（既知のキーが優先）。
  同じ絞り込みは `parseExtraFrontmatter` で使える。
- 値が `undefined` のキーは書き出さない。キーを消すときは
  `{ ...post.extra, tags: undefined }` のように渡せばよい。
- 整数に見えるキー（`2024:` など）は JavaScript のオブジェクトの仕様で順序を
  保てず、`title` より前に書き出される。
- 値は js-yaml 3 と同じ規則で読み書きするので、元の表記がそのまま残るとは限らない。
  たとえばクォートしない日付（`publishedAt: 2024-05-01`）は `Date` として読まれ、
  `2024-05-01T00:00:00.000Z` として書き戻される。表記を残したい値はクォートする。
- 生成物（`article.json` / `info.json`）には載らない。

### blurhash64

blurhash は base83 文字集合（`{` `}` `|` `$` `%` `@` など）を含み、YAML や
JSX 属性でエスケープ事故を起こしやすい。保存形では常に **base64 エンコード**
した `blurhash64` を使い、デコードは描画直前に行う:

```js
const blurhash = atob(blurhash64); // → blurhashToDataUrl(blurhash, w, h)
```

### 移行: git 以前の編集履歴（`modified`）

`modified` は記事のコアなフィールドではなく、別システムから移行した
コンテンツのための機能（型は `ImportedEdit[]`）。新しく作るコンテンツでは使わない。

編集履歴の**一次ソースは git のコミット履歴**。`makeCommitter` の既定では
committer 名が `"<表示名> (<userId>)"` になるため、コミットから
「いつ・誰が」を復元できる（email はセッションの email、無ければ
`defaultEmail` のフォールバック）。`userId` は末尾の括弧の中身で、
`userIdFromCommitterName` が取り出す。`makeCommitter` は括弧・空白・`<`・`>`・
制御文字を含む ID を拒否する (git は名前から `<` と `>` を取り除くため)。
そのため、書き出した ID は `git log` からそのまま読み戻せる。

`modified` はそれを補うためだけのフィールドで、別システムから移行した記事の
**git 以前の編集履歴**を保存する場所。移行記事以外では省略する。

| フィールド          | 型                    | 説明                                                                    |
| ------------------- | --------------------- | ----------------------------------------------------------------------- |
| `modified[].date`   | string (ISO 8601 UTC) | 例: `2024-06-19T15:00:00.000Z`                                          |
| `modified[].userId` | string                | 編集したユーザーの認証ユーザー ID（git 履歴の `userId` と同じ ID 空間） |

- 昇順で並べる（先頭 = 元システムでの作成、末尾 = 移行前の最後の編集）。
- git 移行後の編集では**追記しない**。保存はコミットとして記録される。
- 完全な履歴が欲しいときは `modified` と該当ファイルの git コミットを
  date 昇順でマージする。
- 記事の作成日時は `modified[0].date`、無ければ最初の git コミット日時。

移行記事を想定した frontmatter の例（`modified` 付き）:

```yaml
---
title: 記法サンプル
slug: test
uuid: 0e95538c-f931-4616-8b39-88cb608c90b4
category: general
description: hagaki のコンテンツフォーマットと Markdown 記法のサンプル記事
thumbnail:
    imageId: 98e879e4-d625-4ca7-8e20-4df80ab0c285
    blurhash64: VUhLMGc4JCV4XlZzfld4dFJpdFIlZ05iTXtWQHNTb2ZWQHNv
modified:
    - date: 2024-06-19T15:00:00.000Z
      userId: f8b761ec-4a54-48eb-a040-c5604042bcc9
    - date: 2024-06-20T12:30:00.000Z
      userId: 389b1a68-f647-4dd0-a421-61b6c22fdebe
---
```

## 記事本文

MDX（Markdown + `<Image />` コンポーネント + `:::note` などの admonition）。
`hagaki/react/mdx` の `<HagakiMarkdown source={…} />` で描画できる（optional peer
の `rehype-react` / `remark-directive` / `remark-gfm` / `remark-rehype` が必要）。
独自の remark/MDX パイプラインで描画する場合は `components={{ Image }}`
（`hagaki/react` の `<Image>`）を渡す。

- admonition の種類は `note` / `tip` / `info` / `caution` / `danger`。
  `<aside data-admonition="note">` として描画される（スタイルは持たない）。
- それ以外の directive や `<Image>` 以外の JSX・式は評価せず、元のテキストのまま表示する。

画像は `imageComponentMarkdown()` が出力する正規形で書く:

```mdx
<Image imageId="<uuid>" blurHash64="<base64のblurhash>" width="1920" height="1280" alt="…" />
```

- `articleId` は書かない（描画側の `<HagakiImageConfig articleId={…}>` が補う）。
- `hagaki/react` の `<Image>` は既定で `<cdnBaseUrl>/article/<articleId>/assets/<imageId>.avif`
  を読む（`cdnBaseUrl` は `<HagakiImageConfig cdnBaseUrl={…}>`）。
- 属性はすべて文字列属性（`width="1920"`、`width={1920}` ではない）。
- 表示の大きさは `size="small"`、飾りは `frame="polaroid"` のように名前で書ける（任意、英小文字・数字・`-`）。
  `data-size` / `data-frame` として出力されるので、名前とスタイルは利用側で決める。
- `blurHash64` は [blurhash64](#blurhash64) と同じ base64 形式。生の blurhash や
  URL エンコードを属性に書かない。

## カテゴリ（`categories/<slug>.json`）

| フィールド | 型      | 説明                                              |
| ---------- | ------- | ------------------------------------------------- |
| `title`    | string  | 表示名                                            |
| `slug`     | string  | ファイル名と一致                                  |
| `body`     | string  | カテゴリの説明文                                  |
| `option`   | object? | 記事が持つ追加 frontmatter フィールドの宣言。任意 |

`option` は「このカテゴリの記事が何を追加で持つか」をキーごとに宣言する。
値の意味は hagaki は関知せず、エディタが入力欄を描くのに必要な情報だけを持つ。

| フィールド                 | 型                                                                 | 説明                                                       |
| -------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| `option.<key>.type`        | `"string"` \| `"integer"` \| `"number"` \| `"boolean"` \| `"enum"` | 値の種類                                                   |
| `option.<key>.label`       | string?                                                            | 入力欄のラベル。省略時はキー名                             |
| `option.<key>.description` | string?                                                            | 入力欄に添える説明                                         |
| `option.<key>.placeholder` | string?                                                            | 未入力時のプレースホルダ                                   |
| `option.<key>.required`    | boolean?                                                           | 記事が必ず持つ必要があるか                                 |
| `option.<key>.enum`        | `{ id, display }[]`?                                               | `type: "enum"` の選択肢。エディタに出す順で並べる          |
| `option.<key>.default`     | string \| number \| boolean?                                       | 新規記事の入力欄の初期値。`type: "enum"` なら選択肢の `id` |

キーは記事の frontmatter の [`option.<key>`](#カテゴリ固有の値option) に
保存されるキーそのもの。

`type: "enum"` は選択肢から 1 つ選ぶフィールドで、選択肢は
`enum` に `{ id, display }` の配列で宣言する。frontmatter に保存されるのは
`id`、エディタが表示するのは `display` なので、表示名を変えても記事側の値は
書き換えなくてよい。

`default` は新規記事の入力欄に入れておく初期値。既存記事の欠けている値を
読み出し時に補うものではない（記事は書かれたままの frontmatter を持つ）。

```json
{
    "title": "General",
    "slug": "general",
    "body": "一般的な記事",
    "option": {
        "x": {
            "type": "integer",
            "label": "X座標",
            "description": "ワールド座標の X。地図で記事を探すのに使う",
            "placeholder": "1000",
            "required": true
        },
        "world": {
            "type": "enum",
            "label": "ワールド",
            "description": "座標が属するワールド",
            "required": true,
            "default": "overworld",
            "enum": [
                { "id": "overworld", "display": "オーバーワールド" },
                { "id": "nether", "display": "ネザー" },
                { "id": "the_end", "display": "エンド" }
            ]
        }
    }
}
```

カテゴリの並び順は `slug` 昇順。順番を制御したい場合は slug で調整する。

## 生成物（GitHub Actions）

コンテンツリポジトリへの push で GitHub Actions が `hagaki generate`
（hagaki CLI）を実行して以下を生成し、そのまま `cf deploy` の Static Assets に
含める。git にはコミットしない（`.gitignore` 対象）。

### `article/<uuid>/info.json` — 記事メタデータ

frontmatter と git 履歴から作る記事単体のメタデータ。`modified`（移行履歴）と
git コミット履歴のマージは**ここで焼き込む**ので、消費側は git を触らずに
完全な履歴を読める。

```json
{
    "title": "記法サンプル",
    "slug": "test",
    "uuid": "0e95538c-f931-4616-8b39-88cb608c90b4",
    "category": "general",
    "description": "…",
    "thumbnail": {
        "imageId": "98e879e4-d625-4ca7-8e20-4df80ab0c285",
        "blurhash64": "VUhLMGc4JCV4XlZzfld4dFJpdFIlZ05iTXtWQHNTb2ZWQHNv"
    },
    "option": { "x": 1000, "world": "overworld" },
    "created": "2024-06-19T15:00:00.000Z",
    "updated": "2026-08-01T00:00:00.000Z",
    "history": [
        {
            "date": "2024-06-19T15:00:00.000Z",
            "userId": "f8b761ec-…",
            "source": "imported"
        },
        {
            "date": "2026-08-01T00:00:00.000Z",
            "userId": "389b1a68-…",
            "source": "git",
            "commit": "<sha>"
        }
    ]
}
```

- `history` = frontmatter の `modified`（`source: "imported"`）と、該当記事
  ディレクトリに触れた git コミット（`source: "git"`、`userId` は committer 名
  `"<表示名> (<userId>)"` から抽出。規約外の名前なら `null`）を date 昇順でマージしたもの。
- `created` = `history` 先頭の date、`updated` = 末尾の date。
- `category` / `description` は frontmatter にあるときだけ載せる（`''` はそのまま）。
- `option` は frontmatter の値をそのまま焼き込む（無い記事では省略）。
  一覧側から座標などで記事を絞れるように `article.json` にも載る。

### `article.json` — 全記事 manifest

`info.json` から `history` を除き、代わりにそれを編集者ごとに畳んだ
`editors`（`{ userId, edits, lastEditedAt }` の配列、最終編集の新しい順）を
加えたオブジェクトの配列。一覧・ソート用。`draft: true` の記事は載らない。

### `slug-index.json` — slug → uuid マップ

[issue #4](https://github.com/morinoparty/hagaki/issues/4) 対応。`getPostBySlug` が
manifest 全件の線形探索をやめて O(1) で uuid を引けるようにする。
`draft: true` の記事は載らない（この値集合が配信 worker の公開判定の正にもなる）。

```json
{ "test": "0e95538c-f931-4616-8b39-88cb608c90b4" }
```

### `categories.json` — カテゴリ一覧

`categories/*.json` を連結した配列。`categories/` が無い、または `.json` が
1 つも無い場合は生成しない。`categories.list()` は 404 を `[]` として扱う。

## コミットメッセージ

[gitmoji](https://gitmoji.dev) を参考にする。コンテンツの追加・更新は
`📝 Update post: <slug>`（`savePost` の既定メッセージ。画像を足し引きしたときは
`📝 Update post: <slug> (+n images, -m images)`）。

## 実装状況

フォーマットは `src/` と `template/` に実装済み:

- `index.mdx` パス: `src/api/content.ts` / `src/api/posts.ts` / 各 template。
- `thumbnail` / `modified` の温存: `savePost` は値があるときだけ
  frontmatter に書き出す（無ければ省略）。template も `posts.save` で保存する。
- `blurhash64`: `<Image>` の語彙（`image-jsx.ts`）は `blurHash64` 属性で
  読み書きし、`hagaki/react` の `<Image>` も `blurHash64` のみ受ける。
  内部 API（`ImageComponentAttrs.blurhash` など）は生の blurhash のまま。
- 生成物: hagaki CLI（`hagaki generate`）が `info.json` / `article.json` /
  `slug-index.json` / `categories.json` を生成。`getPostBySlug` は
  slug-index を引き、404 なら manifest 走査にフォールバック。
  `getPostByUuid` は `info.json` から `created` / `updated` を補う。
- 配信: `hagaki/content-worker` の `createContentApp()`（Hono）を
  `run_worker_first: ["/article/*"]` で Assets の前段に置き、draft の
  `article/<uuid>/` 配下を 404 にする（template/content-worker 参照）。
- Actions: `template/content-worker/.github/workflows/deploy.yml`
  （履歴マージのため `fetch-depth: 0` 必須）。

未対応:

- エディタ UI から `thumbnail` を設定する手段がまだない。
- `history` を表示する UI がまだない。
- hagaki には旧 wiki レイアウトからの移行スクリプトは含まれない。
  `modified` (`date` + `userId`) への変換は、実際の移行元に合わせて別途実装が必要。
