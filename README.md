# hagaki

GitHub をストレージにする、headless なマークダウンエディタとコンテンツ API のライブラリ。

- **コア API**: Octokit で GitHub を読み書きし、配信済みコンテンツとコミット情報の取得もまとめた client。フレームワークや認証方式に依存しない。
- **エディタ**: `@mdxeditor/editor` を薄く包んだ headless な React コンポーネント。スタイルは持たず、`className` で指定する。
- **画像**: ブラウザで AVIF にエンコードしてメモリに保持し (`hagaki/pending-images`)、保存時に本文と同じコミットへまとめる。
- **CLI / 配信 worker**: manifest を生成する `hagaki generate`、フラットな markdown を移行する `hagaki migrate`、下書きを配信しない Hono アプリ (`hagaki/content-worker`)。

関連ドキュメント・利用例:

- コンテンツフォーマット: [`sample/README.md`](./sample/README.md)
- Next.js (App Router + OpenNext for Cloudflare) 導入ガイド: [`docs/nextjs.md`](./docs/nextjs.md)
- テンプレート: [`template/README.md`](./template/README.md)
- 利用例: [Nlkomaru/hagaki-content](https://github.com/Nlkomaru/hagaki-content) / [morinoparty/wiki-content](https://github.com/morinoparty/wiki-content) / [morinoparty/wiki-frontend](https://github.com/morinoparty/wiki-frontend)

## Install

```sh
pnpm add @morinoparty/hagaki
# エディタを使う場合 (lexical は @mdxeditor/editor と同じ版にそろえる)
pnpm add @mdxeditor/editor@^5 @mdxeditor/gurx lexical@^0.54.0 react react-dom
# 本文を hagaki/react/mdx で描画する場合
pnpm add react rehype-react remark-directive remark-gfm remark-rehype
# hagaki migrate で画像を変換する場合
pnpm add -D sharp
```

動作環境は Node.js 26.12 以上。

## Quick start

### Client

```ts
import { createHagakiClient, SaveConflictError } from "@morinoparty/hagaki";
import { committerFromBetterAuth } from "@morinoparty/hagaki/auth/better-auth";

const hagaki = createHagakiClient({
    github: {
        owner: "morinoparty",
        repo: "wiki-content",
        branch: "main",
        contentPath: "content/article", // 各記事は content/article/<uuid>/index.mdx
        auth: env.HAGAKI_GITHUB_TOKEN, // string または () => Promise<string>
    },
    content: {
        cdnBaseUrl: "https://wiki-content.<subdomain>.workers.dev",
    },
});

const posts = await hagaki.posts.list({ sortBy: "created", order: "desc" });
const post = await hagaki.posts.getBySlug("hello-world");

// 保存 (同時編集を検知する場合は取得時の sha を expectedSha に渡す)
const committer = committerFromBetterAuth(session, {
    defaultEmail: "noreply@example.com",
});
try {
    const result = await hagaki.posts.save(post, {
        committer,
        expectedSha: sha ?? undefined,
    });
} catch (e) {
    if (!(e instanceof SaveConflictError)) throw e;
}
```

### エディタ

```tsx
"use client";
import { HagakiEditor } from "@morinoparty/hagaki/editor";
import { startPending } from "@morinoparty/hagaki/pending-images";
import "@mdxeditor/editor/style.css";

export function MyEditor(props: {
    markdown: string;
    onChange: (m: string) => void;
    committedUrl: (imageId: string) => string;
}) {
    return (
        <HagakiEditor
            markdown={props.markdown}
            onChange={props.onChange}
            onInsertImage={async (file) => {
                const entry = await startPending({ file });
                return {
                    id: entry.id,
                    blurhash: entry.blurhash,
                    width: entry.width,
                    height: entry.height,
                    alt: "",
                };
            }}
            imagePreviewUrlFor={(id) => props.committedUrl(id)}
        >
            <HagakiEditor.Toolbar>
                <HagakiEditor.UndoRedo />
                <HagakiEditor.InsertImage.ComponentButton />
            </HagakiEditor.Toolbar>
            <HagakiEditor.Content className="my-prose" />
        </HagakiEditor>
    );
}
```

MDXEditor はクライアント専用のため、`lazy(() => import(...))` や `next/dynamic` で遅延読み込みする。`onInsertImage` を渡すと貼り付けとドラッグ&ドロップでも `<Image />` を挿入でき、全機能のツールバーは `fullToolbarContents()` を使える。Next.js での配線例は [`docs/nextjs.md`](./docs/nextjs.md) を参照。

### 本文の描画

```tsx
import { HagakiImageConfig } from "@morinoparty/hagaki/react";
import { HagakiMarkdown } from "@morinoparty/hagaki/react/mdx";

<HagakiImageConfig articleId={post.uuid} cdnBaseUrl={cdnBaseUrl}>
    <HagakiMarkdown source={post.body} />
</HagakiImageConfig>;
```

`:::right` のような独自のコンテナは、名前ごとのコンポーネントを `directives` に渡して描画する。渡していない名前は、書いたとおりの文字列で出力する。

```tsx
import type { HagakiDirectiveProps } from "@morinoparty/hagaki/react/mdx";

const directives = {
    right: ({ children }: HagakiDirectiveProps) => (
        <div style={{ textAlign: "right" }}>{children}</div>
    ),
};

<HagakiMarkdown source={post.body} directives={directives} />;
```

エディタで同じ記法を扱うには、MDXEditor の `DirectiveDescriptor` を `HagakiEditor` または `defaultPlugins` の `directiveDescriptors` に渡す。渡さないと、その記法を含む本文をエディタが読み込めない。

## 画像 (`hagaki/pending-images`)

エディタに挿入した画像はブラウザ上で AVIF にエンコードしてタブのメモリに保持し、保存時に本文と同じコミットへまとめる（一時ストレージは不要）。

| 状態       | 意味                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| `encoding` | blurhash と寸法が確定し、AVIF エンコード中（ぼかしプレースホルダを表示） |
| `ready`    | `blob` と `previewUrl` が揃い、コミット可能                              |
| `error`    | エンコード失敗（`error` に原因が入る）                                   |

```ts
// ブラウザ側: 未コミット画像を収集して送信
import {
    clearAll,
    collectPendingImages,
    findUncommittedImageIds,
} from "@morinoparty/hagaki/pending-images";

const ids = findUncommittedImageIds(body, committedBody);
const images = await collectPendingImages(ids); // 失敗・消失時は PendingImageError

const form = new FormData();
form.set("body", body);
for (const { imageId, blob } of images) {
    form.append("imageId", imageId);
    form.append("image", blob);
}
await savePost(form);
setCommittedBody(body); // 再送防止。unmount 時に clearAll() で解放する
```

```ts
// サーバ側: posts.save に渡して 1 コミットにまとめる
const ids = form.getAll("imageId");
const blobs = form.getAll("image");
const images = ids.map((imageId, i) => ({
    imageId: String(imageId),
    content: blobs[i] as Blob,
}));
await hagaki.posts.save(post, {
    committer,
    images,
    removeImageIds,
    checkSlug: true,
});
```

JSON で送る場合は `encodePendingImages(ids)` とサーバ側の `decodeImages(data.images)` を使う。保存ボタンの制御には `subscribe` / `hasActive` / `hasErrors` / `sweepOrphanedErrors` を利用できる。`posts.save` はコミット前に記事・画像の UUID 形式、500 KB 以下の AVIF (`validateAvifUpload`)、記事 `assets/` 配下のパス、`checkSlug: true` 時の公開 slug 重複を検証し、失敗時は何も書かずに例外を投げる。

## Client API

読み取り先は「配信済み (CDN)」と「リポジトリ (GitHub)」の 2 つ。公開ページは CDN を読み、未デプロイのコミットや下書きを扱う編集画面はリポジトリを読む。

| API                                                                                     | 読み先 | 内容                                                                                |
| --------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------- |
| `posts.list(options?)`                                                                  | CDN    | `article.json` の記事一覧 (`sortBy: created \| updated \| title`)                   |
| `posts.getBySlug(slug)`                                                                 | CDN    | `slug-index.json` で uuid を引き、本文と `info.json` を返す                         |
| `posts.getByUuid(uuid)`                                                                 | CDN    | uuid 指定で本文と `info.json` を返す                                                |
| `posts.getFromRepo(uuid, { ref? })`                                                     | GitHub | リポジトリ上の `index.mdx` と blob `sha`                                            |
| `posts.getForEdit({ slug, uuid })`                                                      | 両方   | エディタ loader 用。リポジトリの本文 + CDN の日付と `sha`（無ければ `isNew: true`） |
| `posts.isSlugTaken(slug, { exceptUuid? })`                                              | CDN    | 公開記事の `slug-index.json` 上での重複確認                                         |
| `posts.existsInRepo(uuid)`                                                              | GitHub | 記事本体の存在確認                                                                  |
| `posts.listUuidsInRepo()`                                                               | GitHub | 下書きを含む全記事の uuid 一覧                                                      |
| `posts.listDrafts(options?)`                                                            | 両方   | 下書き (`draft: true`) を `title`, `slug` 順で返す                                  |
| `posts.repoPaths(uuid)`                                                                 | GitHub | 記事ディレクトリ配下の全ファイルパス                                                |
| `posts.history(uuid, options?)`                                                         | GitHub | `index.mdx` のコミット履歴（新しい順、`page` / `perPage`）                          |
| `posts.firstCommit(uuid)`                                                               | GitHub | `index.mdx` の最古コミット（作成コミット）                                          |
| `posts.diff(uuid, base, head)`                                                          | GitHub | 2 コミット間の本文 unified diff                                                     |
| `posts.imagePaths(uuid)`                                                                | -      | 画像のリポジトリディレクトリと CDN URL prefix                                       |
| `posts.save(post, options?)`                                                            | GitHub | frontmatter・本文・画像を 1 コミットで保存                                          |
| `posts.waitForDeploy(uuid, options?)`                                                   | CDN    | `article.json` に uuid が載るまで待機                                               |
| `categories.list()`                                                                     | CDN    | `categories.json`（404 時は `[]`）                                                  |
| `files.get(path, ref?)` / `getBinary(path, ref?)`                                       | GitHub | 任意ファイルのテキスト / バイト列取得                                               |
| `files.exists(path, ref?)` / `list(path, ref?)` / `listRecursive(path, ref?)`           | GitHub | 存在確認・ディレクトリ一覧                                                          |
| `files.firstCommit(path)`                                                               | GitHub | 任意パスの最古コミット                                                              |
| `commits.getWithChecks(sha)` / `status(sha, options?)` / `waitForStatus(sha, options?)` | GitHub | コミットの check runs 取得・集約状態監視                                            |
| `commits.commitFiles(input)`                                                            | GitHub | 複数ファイルの追加・更新・削除を 1 コミットで実行                                   |

- **競合検出**: `posts.getForEdit` / `posts.getFromRepo` の `sha` を `posts.save` の `expectedSha` に渡すと、他者の保存と競合した際に `SaveConflictError` を投げる。
- **ユーザー ID**: `committerFromBetterAuth` は committer 名を `"<name> (<id>)"` とし、`userIdFromCommitterName` / `userIdFromSession` と合わせて履歴や `editor` の ID を統一する。
- **コンテンツ形式**: 下書き (`draft`)、編集者 (`editor`)、任意の frontmatter (`extra`) の仕様は [`sample/README.md`](./sample/README.md) を参照。

## CLI

```sh
# manifest とメタデータを生成 (git 履歴を読むため CI では fetch-depth: 0 が必要)
hagaki generate [--content-dir ./content] [--layout layout.json]

# フラットな markdown と画像を記事ごとのレイアウトへ移行 (sharp が必要)
hagaki migrate --from content/wiki [--dry-run] [--images-dir content/img] \
    [--image-prefix /img/ --image-prefix ../img/] \
    [--content-dir ./content] [--layout layout.json]
```

- `hagaki generate`: `article/<uuid>/info.json`、`article.json`、`slug-index.json`、`categories.json`（`categories/` がある場合のみ）を生成する。
- `hagaki migrate`: 画像を長辺 1920px の AVIF へ変換して `assets/<imageId>.avif` に書き、`<Image />` と `thumbnail`、`modified` へ変換する。エラーが 1 件でもあれば何も書き込まず終了する。

## コンテンツのレイアウト

ディレクトリ名とファイル名は `ContentLayout` で変更できる。変更時は `hagaki generate --layout`、`createHagakiClient`、`createContentApp`、`<HagakiImageConfig>` の 4 か所すべてに同じ値を渡す。

| キー                 | 既定値            | 内容                       |
| -------------------- | ----------------- | -------------------------- |
| `postsDir`           | `article`         | 記事ディレクトリを置く場所 |
| `postFile`           | `index.mdx`       | 記事本体のファイル名       |
| `assetsDir`          | `assets`          | 記事の画像ディレクトリ     |
| `postsManifest`      | `article.json`    | 全記事 manifest            |
| `slugIndex`          | `slug-index.json` | slug → uuid                |
| `categoriesManifest` | `categories.json` | 全カテゴリ manifest        |

```ts
import layout from "./layout.json";

createHagakiClient({ github, content, layout });
createContentApp({ layout }); // runWorkerFirst も ["/<postsDir>/*"] に合わせる
<HagakiImageConfig articleId={post.uuid} cdnBaseUrl={cdnBaseUrl} layout={layout}>
```

## 配信 worker (`hagaki/content-worker`)

Workers Static Assets の前段で下書きへのアクセスを 404 で遮断する Hono アプリ。構成例は [`template/content-worker`](./template/content-worker) にある。

```ts
// src/index.ts
import { createContentApp } from "@morinoparty/hagaki/content-worker";
export default createContentApp();
```

```ts
// cloudflare.config.ts
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
    worker: {
        name: "hagaki-content",
        compatibilityDate: "2026-10-01",
        entrypoint: "src/index.ts",
        workersDev: true,
        assets: { runWorkerFirst: ["/article/*"] },
        env: { ASSETS: bindings.assets() },
    },
});
```

## 検索インデックス (`hagaki/search`)

公開記事から FlexSearch / MiniSearch 向けの検索ドキュメント配列を生成する（`draft: true` は除外）。NFKC 正規化と日本語 bigram による `tokenize` を内蔵し、`{ tokenizer }` で差し替えできる。ビルド時生成の例は [`template/content-worker/scripts/search-index.mjs`](./template/content-worker/scripts/search-index.mjs) を参照。

```ts
import { buildSearchDocuments } from "@morinoparty/hagaki/search";

const posts = await Promise.all(
    (await hagaki.posts.list()).map((p) => hagaki.posts.getByUuid(p.uuid)),
);
const docs = buildSearchDocuments(posts.filter((p) => p !== null));
```

## Entry points

| import path                            | 内容                                                              | 実行環境                             |
| -------------------------------------- | ----------------------------------------------------------------- | ------------------------------------ |
| `@morinoparty/hagaki`                  | `createHagakiClient`、型、`toUrlSlug`、`resolveCdnUrl` など       | どこでも                             |
| `@morinoparty/hagaki/react`            | `<Image>` と `HagakiImageConfig` (SSR 可、エディタなし)           | どこでも                             |
| `@morinoparty/hagaki/react/mdx`        | `<HagakiMarkdown>` / `markdownToReact` (eval なし)                | どこでも                             |
| `@morinoparty/hagaki/editor`           | `HagakiEditor` とツールバー部品                                   | ブラウザ                             |
| `@morinoparty/hagaki/image`            | AVIF エンコード・blurhash (`processImage`)、`validateAvifUpload`  | エンコードはブラウザ、検証はどこでも |
| `@morinoparty/hagaki/markdown`         | `<Image />` 組み立て・抽出、画像パス差分、blurhash ユーティリティ | どこでも                             |
| `@morinoparty/hagaki/pending-images`   | 保存前画像のメモリ上ストア                                        | ブラウザ                             |
| `@morinoparty/hagaki/search`           | `buildSearchDocuments` / `extractPlainText` / `tokenize`          | どこでも                             |
| `@morinoparty/hagaki/auth/better-auth` | `committerFromBetterAuth`、`userIdFromSession`、`mapOAuthProfile` | どこでも                             |
| `@morinoparty/hagaki/content-worker`   | `createContentApp`                                                | Workers                              |

## 開発

Node.js 26.12 以上と pnpm 12 を使用する。

```sh
pnpm install
pnpm run typecheck
pnpm run check
pnpm run build
pnpm test
```

## License

MIT
