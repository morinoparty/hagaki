# 推奨される書き方

## ライブラリの設計

- コア API (`hagaki`) はフレームワークや認証方式に依存させないでください。認証や権限といったアプリ固有の概念は持たず、コミットの著者だけ `Committer` で受け取ります。
- エディタは headless に保ち、スタイルを持たせないでください。見た目は利用側が `className` で指定します。
- 実行環境 (ブラウザ / Node.js / Workers / どこでも) を entry point ごとに守ってください。ブラウザ専用のコード (エディタ、AVIF エンコード、pending-images) を「どこでも」の entry point から import しないでください。Node.js の API (`fs`, `child_process` など) は CLI (`src/cli/`) でのみ使ってください。
- 配信 worker の型は `@cloudflare/workers-types` に依存させず、必要な形だけを構造的に定義してください (例: `AssetsFetcher`)。

## 依存関係

- `dependencies` / `peerDependencies` に入れたものはバンドルされません (tsdown の既定)。
- `lexical` は利用側の (`@mdxeditor/editor` と同じ) インスタンスを使う必要があるので、必ず external のままにしてください (`deps.neverBundle`)。`@jsquash/avif` も WASM を利用側の node_modules から読むので external のままにしてください。
- React / `@mdxeditor/editor` / `@mdxeditor/gurx` / lexical は optional な peerDependencies です。エディタを使わない利用者が入れなくて済むようにしてください。
- sharp も optional な peerDependency です。`hagaki migrate` の中で動的に `import()` し、ほかのコードから import しないでください (Workers の利用者に libvips を入れさせないため)。

## セキュリティ

- コミットするパスはサーバ側で組み立ててください。クライアントが送るファイル名や id は信用せず、記事の `uuid` と各 `imageId` が UUID の形かを確かめてから使ってください (記事の外へ書き込まれるのを防ぐため)。
- アップロードされた画像は `validateAvifUpload` で検証してください。
- エディタからの保存は `posts.save` の `images` / `removeImageIds` を使ってください。上の 2 つ (UUID の確認、AVIF の検証、パスの組み立て) と `files` / `deletePaths` の `assets/` 外への書き込み拒否を `savePost` が行います。この検証を利用側に戻したり、`allowPathsOutsidePost` をクライアント由来のパスに使ったりしないでください。
- 配信 worker は fail-closed にしてください。`slug-index.json` が読めないときは `article/` 配下 (layout の `postsDir`) を配信しません (下書きを漏らさないため)。
- `ContentLayout` の各値はパス・URL・git pathspec・ルートパターンになるので、`resolveContentLayout` で 1 セグメントの安全な名前か確かめてから使ってください。
- `.npmrc` や `.env` などのトークンを含むファイルの内容を、コードやドキュメント、コミットに含めないでください。

## Test

- テストは vite-plus の Vitest (`pnpm test` = `vp test run`) で、対象ファイルの隣に `*.test.ts` を置きます (`import { describe, expect, it } from "vite-plus/test"`)。
- テンプレートのテストは `@morinoparty/hagaki` を `dist/` から読むので、`pnpm test` の前に `pnpm run build` を実行してください (CI と同じ順序です)。
- テストはあまり大量にせず、関数の主要な分岐点をカバーする程度に留めることが推奨されます。
