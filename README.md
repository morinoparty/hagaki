# hagaki

GitHub をストレージにする、headless なマークダウンエディタとコンテンツ API のライブラリ。

- **コア API**: Octokit で GitHub を読み書きし、配信済みコンテンツの取得とコミット情報の取得もまとめた client。フレームワークや認証方式には依存しない。
- **エディタ**: `@mdxeditor/editor` を薄く包んだ headless な React コンポーネント。スタイルは持たず、`className` で指定する。
- **画像**: ブラウザで AVIF にエンコードし、保存するまではメモリに置いておく (`hagaki/pending-images`)。保存時に本文と同じコミットへ入れる。
- **CLI / 配信 worker**: コンテンツリポジトリの manifest を生成する `hagaki generate`、フラットな markdown を移行する `hagaki migrate`、下書きを配信しない Hono アプリ。

deploy するものではなく、ライブラリとして使う。利用例は次のとおり。

- [Nlkomaru/hagaki-content](https://github.com/Nlkomaru/hagaki-content): サンプルのコンテンツリポジトリ
- [morinoparty/wiki-content](https://github.com/morinoparty/wiki-content): wiki のコンテンツ (Worker `wiki-content`)
- [morinoparty/wiki-frontend](https://github.com/morinoparty/wiki-frontend): wiki の編集・閲覧 UI (Worker `wiki-frontend`)

## Install

npm (`https://registry.npmjs.org`) に `@morinoparty/hagaki` として公開している。
GitHub Release を publish すると、そのタグ (`v0.2.0` など) の版を Actions が公開する
(`.github/workflows/publish.yml`)。公開には npm の trusted publishing (OIDC) を使うので、
npm のトークンは secret に置いていない。

`.npmrc` の設定やトークンは不要。npm にあるのは 0.4.0 以降で、それより前の版は
GitHub Packages にある。`@morinoparty:registry=https://npm.pkg.github.com` を
設定している場合は GitHub Packages を読むので、
その行を消してから入れる。

```sh
pnpm add @morinoparty/hagaki
# エディタを使う場合 (lexical は @mdxeditor/editor と同じ版にそろえる)
pnpm add @mdxeditor/editor @mdxeditor/gurx lexical@^0.48.0 react react-dom
# 本文を hagaki/react/mdx で描画する場合
pnpm add react rehype-react remark-directive remark-gfm remark-rehype
```

動作環境は Node.js 26.12 以上。

## Quick start

### 1. Client を作る

```ts
import { createHagakiClient } from "@morinoparty/hagaki";

const hagaki = createHagakiClient({
    github: {
        owner: "morinoparty",
        repo: "wiki-content",
        branch: "main",
        contentPath: "content/article", // 各記事は content/article/<uuid>/index.mdx
        auth: env.HAGAKI_GITHUB_TOKEN, // string でも () => Promise<string> でも可
    },
    content: {
        // コンテンツ Worker の配信 URL (<subdomain> はアカウントの workers.dev)
        cdnBaseUrl: "https://wiki-content.<subdomain>.workers.dev",
    },
});

const posts = await hagaki.posts.list({ sortBy: "created", order: "desc" });
const post = await hagaki.posts.getBySlug("hello-world");
```

### 2. 記事を保存する

```ts
import { committerFromBetterAuth } from "@morinoparty/hagaki/auth/better-auth";

// committer 名は "<name> (<session.user.id>)" になる。この ID が履歴の userId
const committer = committerFromBetterAuth(session, {
    defaultEmail: "noreply@example.com",
});

const result = await hagaki.posts.save(post, {
    committer,
    commitMessage: "📝 Update post: hello-world",
});
console.log(result.commitSha, result.commitUrl);
```

同時編集で後から保存した人が上書きしないように、読み込んだ `index.mdx` の blob sha
(`posts.getForEdit` / `posts.getFromRepo` の `sha`) を `expectedSha` に渡す。
リポジトリの `index.mdx` がその sha でなくなっていれば、何も書かずに `SaveConflictError` を投げる。
保存に成功したら `result.sha` (書き込んだ `index.mdx` の blob sha) を次の `expectedSha` にする。
新しい記事 (`sha` が `null`) では省略する。省略すると従来どおり後勝ちで上書きする。

```ts
import { SaveConflictError } from "@morinoparty/hagaki";

try {
    sha = (await hagaki.posts.save(post, { expectedSha: sha ?? undefined }))
        .sha;
} catch (e) {
    // 読み込んだ後に他の人が保存した。再読み込みしてもらう
    if (!(e instanceof SaveConflictError)) throw e;
}
```

### 3. エディタを使う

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

MDXEditor はクライアント専用なので、`lazy(() => import(...))` などで遅延読み込みする。

Next.js (App Router + OpenNext for Cloudflare) での配線 (Server Action での保存、
`next/dynamic` での読み込み、画像の Route Handler、`wrangler.jsonc`) は
[`docs/nextjs.md`](./docs/nextjs.md) にまとめている。

`onInsertImage` を渡すと、画像ファイルの貼り付けとドラッグ&ドロップでも同じ流れで
`<Image />` が入る (ツールバーが無くても動く)。ドロップした画像はドロップした位置に入る。
テキストを含む貼り付けはそのままエディタに任せる。`placeholder` を渡すと、空のときに表示される。

全部入りのツールバーは `fullToolbarContents()` (元に戻す/やり直し、段落種別、装飾、
リスト、リンク、表、コードブロック、Admonition、区切り線) を
`<HagakiEditor.Toolbar>{fullToolbarContents()}</HagakiEditor.Toolbar>` のように使う。
リンクのダイアログとコードブロックのエディタ (CodeMirror) は `HagakiEditor` と
`defaultPlugins()` に最初から入っている。コードブロックの言語は `codeBlockLanguages`
(既定は `defaultCodeBlockLanguages`) で置き換えられる。一覧にない言語のコードブロックも
読み込めるよう、プレーンテキストの `""` は常に追加される。`defaultToolbarContents()` は従来どおり
段落種別・装飾・元に戻すだけを返す。

## 画像 (`hagaki/pending-images`)

エディタに入れた画像は、保存するまでどこにもアップロードしない。
ブラウザで AVIF にエンコードした `Blob` をタブのメモリに保持し、保存時に
本文と一緒にサーバへ送って 1 コミットにまとめる。一時置き場 (R2 など) は要らない。

| 状態       | 意味                                                                                   |
| ---------- | -------------------------------------------------------------------------------------- |
| `encoding` | blurhash と寸法は確定済みで、AVIF エンコード中。エディタはぼかしのプレースホルダを出す |
| `ready`    | `blob` と `previewUrl` (`blob:` の object URL) がある。コミットできる                  |
| `error`    | エンコードに失敗した。`error` に原因が入る                                             |

1. **挿入**: `startPending({ file })` は blurhash が出た時点で resolve するので、すぐに `<Image imageId="…" />` を挿入できる。エンコードはその後メインスレッドで行われ、終わるまで UI は止まる。挿入の直後に 1 タスク譲るので、プレースホルダは多くの場合その前に描画される (保証はしない)。
2. **プレビュー**: 保留中の画像は、エディタが pending エントリの `previewUrl` で自動的に表示する。`imagePreviewUrlFor` にはコミット済み画像の URL を返す関数を渡す (省略するとコミット済み画像は blurhash のプレースホルダだけになる)。
3. **保存ボタンの制御**: `subscribe(fn)` と `hasActive()` / `hasErrors()` を使う。エディタの `onChange` で `sweepOrphanedErrors(body)` を呼ぶと、本文から消えた失敗画像の分のエラーが残らない。
4. **保存 (ブラウザ側)**:

    ```ts
    import {
      collectPendingImages,
      findUncommittedImageIds,
      PendingImageError,
    } from "@morinoparty/hagaki/pending-images";

    // 本文が参照していて、まだコミットされていない画像 (サムネイル等の id は自分で足す)
    const ids = findUncommittedImageIds(body, committedBody);
    // エンコード完了を待って { imageId, blob }[] を得る。失敗した画像や
    // リロードで失われた画像があると PendingImageError (failedIds / missingIds) を投げる
    const images = await collectPendingImages(ids);

    const form = new FormData();
    form.set("body", body);
    for (const { imageId, blob } of images) {
      form.append("imageId", imageId);
      form.append("image", blob);
    }
    await savePost(form); // Server Action / API など

    // 成功後: committedBody を更新して、次の保存で同じ画像を再送しないようにする。
    // コミットした画像の URL は content の deploy が終わるまで 404 になるので、
    // pending エントリは消さずに previewUrl で表示し続ける。
    setCommittedBody(body);
    ```

    エディタを閉じるとき (unmount 時) に `clearAll()` を呼んで、Blob と object URL を解放する。

5. **保存 (サーバ側)**: 受け取った画像を `posts.save` の `images` に、本文から消えた画像の id を `removeImageIds` に渡す。
   `posts.save` が信頼境界になる。コミット前に次を確かめ、どれかに失敗すると何も書かずに例外を投げる。
    - 記事の `uuid` と各 `imageId` が UUID の形か (`../../.github/workflows/x.yml` のような id で記事の外へ書き込まれるのを防ぐ)
    - 各画像が `validateAvifUpload` を通るか (500 KB 以下の AVIF)
    - パスは `<contentPath>/<uuid>/assets/<imageId>.avif` を hagaki が組み立てる。`file.name` は使わない
    - 生の `files` / `deletePaths` も記事の `assets/` の中に限る (`..` や末尾 `/` は拒否)。サーバが組み立てた信頼できるパスだけ、`allowPathsOutsidePost: true` で外せる
    - `checkSlug: true` で、`slug-index.json` 上ほかの公開記事が持つ slug を拒否する (`content` の設定が要る。下書きは対象外。未デプロイのコミットは見えないので `hagaki generate` の重複検出が最後の砦)

    `slug` は `toUrlSlug` で正規化して書く。`category` はそのまま書く。
    `category` / `description` が空なら書かない (カテゴリを持たないブログでも空のキーが残らない)。
    既定のコミットメッセージは `📝 Update post: <slug> (+n images, -m images)`。

    ```ts
    // FormData で受け取る場合 (Blob のまま渡せる)
    const ids = form.getAll("imageId");
    const blobs = form.getAll("image");
    if (ids.length !== blobs.length) throw new Error("imageId / image mismatch");
    const images = ids.map((imageId, i) => {
      const blob = blobs[i];
      if (typeof imageId !== "string" || !(blob instanceof Blob)) {
        throw new Error("invalid image");
      }
      return { imageId, content: blob };
    });
    await hagaki.posts.save(post, { committer, images, removeImageIds, checkSlug: true });
    ```

    JSON で送る場合は、ブラウザで `encodePendingImages(ids)` (`hagaki/pending-images`) が
    `{ imageId, base64 }[]` を返す。サーバでは `decodeImages` (`hagaki`) で戻して `images` に渡す。

    ```ts
    import { decodeImages } from "@morinoparty/hagaki";

    await hagaki.posts.save(post, {
      committer,
      images: decodeImages(data.images),
      removeImageIds: data.removeImageIds,
    });
    ```

画像はタブのメモリにしかないので、保存前にリロードすると失われる
(`collectPendingImages` が `missingIds` で知らせる)。挿入し直してもらう。

## Client API

`createHagakiClient` が返す client の一覧。読み取り先は「配信済み (CDN)」と
「リポジトリ (GitHub)」の 2 つ。一覧や公開ページは CDN を読み、エディタのように
**まだデプロイされていないコミットを見たい**ところはリポジトリを読む。

| API                                      | 読み先 | 内容                                                                                                          |
| ---------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| `posts.list(options?)`                   | CDN    | `article.json` の記事一覧 (`ArticleSummary[]`)。`sortBy: created \| updated \| title`                         |
| `posts.getBySlug(slug)`                  | CDN    | `slug-index.json` で uuid を引き、本文と `info.json` を返す                                                   |
| `posts.getByUuid(uuid)`                  | CDN    | 同上 (uuid を直接指定)                                                                                        |
| `posts.getFromRepo(uuid, { ref })`       | GitHub | リポジトリ上の `index.mdx` と blob の `sha`。`ref` で過去のリビジョン                                         |
| `posts.getForEdit({ slug, uuid })`       | 両方   | エディタの loader 用。リポジトリの本文 + CDN の日付と `sha`、無ければ uuid を振った空の記事 (`isNew`)         |
| `posts.isSlugTaken(slug, options?)`      | CDN    | `slug-index.json` で `exceptUuid` 以外の公開記事が slug を持つか。下書きと未デプロイのコミットは見えない      |
| `posts.existsInRepo(uuid)`               | GitHub | 記事本体があるか                                                                                              |
| `posts.listUuidsInRepo()`                | GitHub | 下書きを含む全記事の uuid                                                                                     |
| `posts.listDrafts(options?)`             | 両方   | 下書き (`draft: true`) を `title`、`slug` の順に並べて返す。CDN にない記事だけを同時実行数を絞って読む        |
| `posts.repoPaths(uuid)`                  | GitHub | 記事ディレクトリ配下の全パス (削除時に `deletePaths` へ渡す)                                                  |
| `posts.history(uuid, { perPage, page })` | GitHub | `index.mdx` に触れたコミット (新しい順)。`page` で古いページを読む                                            |
| `posts.firstCommit(uuid)`                | GitHub | `index.mdx` に触れた最古のコミット (= 作成したコミット)。履歴の長さによらず最大 2 リクエスト。無ければ `null` |
| `posts.diff(uuid, base, head)`           | GitHub | 2 コミット間の本文の unified diff                                                                             |
| `posts.imagePaths(uuid)`                 | -      | 記事の画像のリポジトリ上のディレクトリと CDN の URL prefix (`ImagePathConfig`)                                |
| `posts.save(post, options?)`             | GitHub | frontmatter と本文を保存。`images` / `removeImageIds` で画像も同じコミットに。`expectedSha` で同時編集を検出  |
| `categories.list()`                      | CDN    | `categories.json`。無ければ (404) `[]`                                                                        |
| `files.get(path, ref?)`                  | GitHub | 任意ファイルの内容 (UTF-8)                                                                                    |
| `files.getBinary(path, ref?)`            | GitHub | 任意ファイルのバイト列 (画像など)                                                                             |
| `files.exists(path, ref?)`               | GitHub | 存在確認                                                                                                      |
| `files.list(path, ref?)`                 | GitHub | ディレクトリ 1 階層                                                                                           |
| `files.listRecursive(path, ref?)`        | GitHub | 配下の全ファイルパス                                                                                          |
| `files.firstCommit(path)`                | GitHub | 任意パスに触れた最古のコミット                                                                                |
| `commits.commitFiles(input)`             | GitHub | 複数ファイルの追加・更新・削除を 1 コミットに                                                                 |
| `commits.getWithChecks(sha)`             | GitHub | コミットと check runs                                                                                         |
| `commits.status(sha, { filter })`        | GitHub | check runs と集約した `state` (`pending` / `success` / `failure`)。`filter` で check run を名前などで絞る     |
| `commits.waitForStatus(sha, options?)`   | GitHub | `state` が `pending` でなくなるまで再取得。`intervalMs` / `timeoutMs` / `signal`。タイムアウト時は最後の結果  |
| `posts.waitForDeploy(uuid, options?)`    | CDN    | `article.json` に uuid が載るまで待つ (新しい記事のデプロイ完了)。タイムアウトで `false`。下書きは載らない    |

```ts
// 記事を assets ごと削除する
await hagaki.commits.commitFiles({
    deletePaths: await hagaki.posts.repoPaths(uuid),
    commitMessage: "🔥 Delete post",
});
```

```ts
// 保存したコミットのビルドと、新しい記事の CDN 反映を待つ
const { commitSha } = await hagaki.posts.save(post);
const status = await hagaki.commits.waitForStatus(commitSha, {
    filter: (run) => run.name.startsWith("Workers Builds:"),
    signal: controller.signal,
});
if (status.state === "success") await hagaki.posts.waitForDeploy(post.uuid);
```

check run がまだ 1 つもない間も `state` は `pending` になる (CI が push の少し後に
check run を登録するため)。CI のないリポジトリでは `waitForStatus` は
`timeoutMs` (既定 10 分) まで待つ。汎用の `pollUntil(load, done, options)` も
export している。

認証や権限といったアプリ固有の概念は持たない。コミットの著者だけ
`Committer` (`hagaki/auth/better-auth` の `committerFromBetterAuth`) で渡す。

記事・カテゴリの型は `Post` / `PostDetail` / `Category` / `Thumbnail` /
`HistoryEntry`。旧名の `WikiPost` などは deprecated な別名として残っており、
次の破壊的変更を許すリリースで消す。

### ユーザー ID

hagaki が扱うユーザーの識別子は、認証ライブラリが返す安定したユーザー ID
だけである。better-auth なら `session.user.id` で、`userIdFromSession(session)`
はその値をそのまま返す。ID の中身 (OIDC の `sub`、DB のキー、ゲームの
アカウント ID など) は解釈しない。

- `committerFromBetterAuth` は committer 名を `"<name> (<id>)"` にする
  (`makeCommitter` の既定のフォーマット)。
- `userIdFromCommitterName` はその末尾の括弧の中身を取り出す。フォーマットの
  厳密な逆関数で、`makeCommitter` は括弧・空白・`<`・`>`・制御文字を含む ID を
  拒否する。git は名前から `<` と `>` を取り除くので、これらを含む ID は
  `git log` から同じ値で読み戻せないためである。
  規約外の名前 (hagaki 以外からのコミット、独自の `nameFormat`) は `null` になる。
- 履歴 (`PathCommit.userId`、`info.json` の `history[].userId`)、`article.json`
  の `editors[].userId`、frontmatter の `modified[].userId` と `editor` は、
  すべてこの ID で揃う。
- DB を持たない構成では、ログインのたびに ID が変わらないよう、プロバイダの
  ID を `session.user.id` に使う (`mapOAuthProfile` を参照)。テンプレートのように
  `session.user.id` を使わずプロバイダの ID (GitHub の `id` など) を直接
  committer に渡してもよい。その場合はその ID がユーザー ID になる。

```ts
import { userIdFromSession } from "@morinoparty/hagaki/auth/better-auth";

const userId = userIdFromSession(session);
const creator = (await hagaki.posts.firstCommit(uuid))?.userId ?? null;
const mayEdit =
    userId !== null && (post.editor?.includes(userId) || creator === userId);
```

エディタの loader は `posts.getForEdit({ slug, uuid })` 1 回で足りる。CDN は slug → uuid と
`created` / `updated` にだけ使い、本文と frontmatter はリポジトリから読む (CDN はコミットより遅れ、
下書きも配信しないので、CDN の古い本文を保存すると新しいコミットを上書きしてしまう)。
リポジトリに無ければ `crypto.randomUUID()` で uuid を振った空の記事 (`createEmptyPost`) を
`isNew: true` で返す。`uuid` は URL の `?uuid=` から来るので、UUID の形でなければ無視する。
保存後・デプロイ前の記事や下書きは slug では見つからないので、最初の保存後に `?uuid=` を
URL に残して渡す。`sha` はリポジトリの `index.mdx` の blob sha (新しい記事は `null`)。

```ts
const { post, isNew, sha } = await hagaki.posts.getForEdit({
    slug: params.slug,
    uuid: search.uuid,
});
```

下書きはコンテンツフォーマットの一部 (frontmatter の `draft: true`)。
manifest や slug-index に載らず、`hagaki/content-worker` が `article/<uuid>/`
配下への直接アクセスを 404 にするので、リポジトリ経由
(`posts.getFromRepo` / `posts.listUuidsInRepo`) でしか読めない。

下書きの一覧は `posts.listDrafts` で取る。`posts.list()` の uuid を
`publishedUuids` に渡すと、それ以外の記事だけをリポジトリから読む
(同時実行数は `concurrency`、既定 6)。CDN が読めなかったときは
`cdnLoaded: false` を渡す (`publishedUuids` を省略した場合も同じ)。
全記事が候補になるので、読むのは先頭の `limit` 件 (既定 40) までに絞る。
Workers の subrequest 上限と GitHub の rate limit を超えないためで、
この場合は下書きが欠けることがある。

```ts
let publishedUuids: Set<string> | undefined;
try {
    publishedUuids = new Set((await hagaki.posts.list()).map((p) => p.uuid));
} catch {
    // CDN が落ちていても、下書きは上限つきで読む
}
const drafts = await hagaki.posts.listDrafts({ publishedUuids });
```

frontmatter の `editor` (ユーザー ID の配列) は
`PostDetail.editor` として読み書きする。hagaki は値を正規化して運ぶだけで、
編集権限として扱うかどうかは利用側が決める。同じ正規化は `parseEditorList` で使える。
テンプレート (`template/tanstack-workers`) は保存経路の `canEdit` フックで
編集権限を決める。保存時もフックにはクライアントが送った記事ではなく
コミット済みの記事を渡すので、`editor` で絞るポリシーも書き換えでは
回避できない (新規記事だけは送られた記事で判定する)。

hagaki が知らない frontmatter のキー (`tags`、`lang` など) は
`PostDetail.extra` に入り、`posts.save` で既知のキーの後ろに書き戻される
(既知のキーとぶつかるものは捨てる。同じ絞り込みは `parseExtraFrontmatter`)。
値の型は `unknown` なので、TanStack Start の server fn から `PostDetail` を
返す場合は、テンプレートの `getEditorPostFn` のように `extra` の型を絞る必要がある。

下書き・`editor`・`extra` を含むフォーマットの詳細は [`sample/README.md`](./sample/README.md) を参照。

## CLI

コンテンツリポジトリは hagaki を依存に入れ、CLI で生成物を作る。

```sh
hagaki generate [--content-dir ./content] [--layout layout.json]
```

`article/<uuid>/info.json` / `article.json` / `slug-index.json` /
`categories.json` を生成する。`categories/` が無い (カテゴリを使わない) コンテンツでは
`categories.json` を出さない。編集履歴のマージに git を使うので、
Actions では `fetch-depth: 0` で checkout する。
履歴はリポジトリ全体を 1 回ずつ読む (`git log` と `git diff-tree --stdin`) だけで、
記事ごとに `git log -- article/<uuid>` を実行した場合と同じコミットを返す
(ディレクトリ名は glob ではなく文字どおりに照合する)。

`toUrlSlug` はパーセントエンコード済みの入力を一度デコードしてから正規化する。
そのため、frontmatter の `slug` がエンコード済み (`%E3%81%82` など) の記事は、
以前の `generate` では二重にエンコードされたキー (`%25e3%2581%2582`) になっていたが、
今後は `%E3%81%82` になり、記事の URL が変わる。`posts.getBySlug` は古いキーも
受け付けるので、古いリンクは引き続き同じ記事を返す。

### 移行 (`hagaki migrate`)

`content/wiki/<slug>.md` + `content/img/<file>` のようなフラットな markdown を、
hagaki の記事ごとのレイアウトへ移す。

```sh
pnpm add -D sharp   # 画像の変換に使う (optional な peerDependency)
hagaki migrate --from content/wiki --dry-run
hagaki migrate --from content/wiki [--images-dir content/img] \
    [--image-prefix /img/ --image-prefix ../img/] \
    [--content-dir ./content] [--layout layout.json]
```

- `<from>/<name>.md` を `<postsDir>/<uuid>/<postFile>` (既定は `article/<uuid>/index.mdx`) に書く。
  frontmatter の `uuid` が UUID ならそれを使い、無ければファイル名から uuid v5 を作る。
  `slug` が無ければファイル名を使う。
- `--image-prefix` (既定 `/img/` と `../img/`) で始まる画像を `--images-dir`
  (カレントディレクトリからの相対パス。既定は `<from>/../img`) から読み、sharp で長辺 1920px・quality 50 の AVIF と
  blurhash にして `assets/<imageId>.avif` に書く。本文の `![alt](/img/x.png "title")` は
  `<Image imageId=… blurHash64=… width=… height=… alt=… />` に、
  frontmatter の `image:` は `thumbnail` に書き換える。`imageId` は記事の uuid と
  ファイル名から作る uuid v5 なので、本文とサムネイルで同じ画像は 1 つになる。
  外部 URL の画像 (frontmatter の `image:` を含む) はそのまま残し、空の `![]()` は消す。
  参照形式の `![alt][ref]` や `<img src>` など書き換えられなかったローカル画像はエラーにする。
- frontmatter の `date` は `modified: [{ date }]` に移す (作成日時は `modified[0].date`
  から読むため)。すでに `modified` に項目がある記事では `date` を消すだけにする。
  ほかのキーはそのまま残る。
- MDX では通らない書き方 (`<https://…>` の autolink、タグにならない `<`、式になる `{` / `}`) は
  エスケープなどで書き換える。HTML コメントと `<br>` / `</br>` は、hagaki のレンダラーが
  もともと表示しないので消す。コードブロックとコードスパンの中は変えない。
  それでも MDX として解析できない本文 (`<player>` のように英字で始まる山かっこなど) は、
  ファイル名と行を表示して止まるので、元の markdown を直してから再実行する。
- 画像が見つからない、MDX が壊れている、slug や uuid が移行元どうしで重複している、slug が `--content-dir` にある記事と重複している (slug は `hagaki generate` と同じく正規化して比べる) など、1 件でもエラーがあれば何も書かない。
  uuid の `index.mdx` がすでにある記事は画像を変換する前に飛ばすので、途中で止まっても再実行で続きから書ける。
  移行元のディレクトリは消さない。確認が済んだら手で消し、`hagaki generate` を実行する。
- `--dry-run` は画像を変換せず、ファイルの有無と MDX の解析だけを確かめて、書く予定の記事を表示する。

#### 移行後に利用側で変えるところ

フラットな構造を読んでいたフロントエンド (例: wiki-frontend) では、次を確認する。

- [ ] CDN のベース URL を 1 か所にまとめる。wiki-frontend では `src/lib/content.ts` の
      `CONTENT_BASE_URL` を `src/lib/hagaki.ts` (`cdnBaseUrl`)、`src/lib/getArticleInfo.ts`、
      `src/components/MDXRemoteComponents.tsx`、`src/routes/dashboard/posts/-components/Editor.tsx`
      が読む。ほかのファイルに URL を直書きしていないか検索する。
- [ ] `content/wiki/<slug>.md` / `wiki.json` / `img.json` を読むコードを、
      `posts.getBySlug` / `posts.list` (`slug-index.json` / `article.json`) に置き換える。
- [ ] `/img/<file>` の画像 URL を組み立てるコードを、`<Image>` と
      `HagakiImageConfig` (`article/<uuid>/assets/<imageId>.avif`) に置き換える。
      エディタの `imagePlugin` で旧形式の `![alt](…)` を解決している箇所は、
      移行後のコンテンツには不要になる。
- [ ] frontmatter の `image` / `date` を読んでいる箇所を `thumbnail` / `info.json` の
      `created` に置き換える。
- [ ] 古い URL (`/wiki/<slug>` など) からのリダイレクトが要るか確認する。

## コンテンツのレイアウト

コンテンツディレクトリ内の名前は `ContentLayout` 1 つで決まる。既定値は
これまでと同じで、指定しなければ生成物も URL も変わらない。

| キー                 | 既定値            | 内容                       |
| -------------------- | ----------------- | -------------------------- |
| `postsDir`           | `article`         | 記事ディレクトリを置く場所 |
| `postFile`           | `index.mdx`       | 記事本体のファイル名       |
| `assetsDir`          | `assets`          | 記事の画像ディレクトリ     |
| `postsManifest`      | `article.json`    | 全記事 manifest            |
| `slugIndex`          | `slug-index.json` | slug → uuid                |
| `categoriesManifest` | `categories.json` | 全カテゴリ manifest        |

既定以外にするときは、同じ値を 4 か所すべてに渡す (どれかが既定のままだと、
保存先・生成物・配信・画像 URL が食い違う)。各値は 1 つのパスセグメント
(`[A-Za-z0-9._-]`) に限る。

```ts
// layout.json — hagaki generate --layout layout.json
// { "postsDir": "posts", "postFile": "post.mdx", "assetsDir": "media" }
import layout from "./layout.json";

createHagakiClient({ github, content, layout }); // contentPath の既定は content/<postsDir>
createContentApp({ layout }); // runWorkerFirst も ["/posts/*"] にする
<HagakiImageConfig articleId={post.uuid} cdnBaseUrl={cdnBaseUrl} layout={layout}>
```

`github.contentPath` を指定した場合は、リポジトリ上の記事ディレクトリとして
そのまま使う (ファイル名は `layout` から決まる)。

## 配信 worker (`hagaki/content-worker`)

Workers Static Assets の前段に置く Hono アプリ。下書きの遮断だけを担当し、
それ以外は静的配信にそのまま渡す。

```ts
// src/index.ts
import { createContentApp } from "@morinoparty/hagaki/content-worker";
export default createContentApp();
```

```ts
// cloudflare.config.ts (assets のディレクトリは wrangler.config.ts の assetsDirectory)
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
    worker: {
        name: "hagaki-content",
        compatibilityDate: "2026-10-01",
        entrypoint: "src/index.ts",
        workersDev: true,
        // layout.postsDir と合わせる。ここに入らないパスは worker を通らず、
        // 下書きもそのまま配信される。
        assets: { runWorkerFirst: ["/article/*"] },
        env: { ASSETS: bindings.assets() },
    },
});
```

一式は [`template/content-worker`](./template/content-worker) にある。

## 検索インデックス (`hagaki/search`)

`posts.list()` / `posts.getByUuid()` の結果から、FlexSearch / MiniSearch に
そのまま渡せる検索ドキュメントの配列を作る。どこでも動くので、ビルド時に
JSON を書き出して CDN で配信できる。

```ts
import { buildSearchDocuments, tokenize } from "@morinoparty/hagaki/search";

const posts = await Promise.all(
    (await hagaki.posts.list()).map((p) => hagaki.posts.getByUuid(p.uuid)),
);
const docs = buildSearchDocuments(posts.filter((p) => p !== null));
// [{ id: uuid, slug, title, description?, category?, updated, body, terms }]
```

- `body` は本文のプレーンテキスト (`extractPlainText`)。マークダウン記法、
  `<Image />` などの JSX、`{式}`、生 HTML、`:::note` / `::img{…}` などの
  directive の記法を落とし、中の文字は残す。MDX として読めない本文は
  プレーンなマークダウンとして読む。
- `terms` はタイトル・説明・本文をトークナイズした語を空白でつないだもの。
  検索ライブラリでは `terms` を空白区切りで索引し、検索語も同じトークナイザ
  (`tokenize`) で分割する。
- 既定の `tokenize` は辞書なし。NFKC 正規化と小文字化のあと文字種
  (漢字 / ひらがな / カタカナ / 英数字) で区切り、日本語は 2 文字ずつ
  (bigram) に分ける。1 文字の検索語は 1 文字だけの語にしか当たらない
  (`猫` で `子猫` は見つからない)。TinySegmenter などを使うなら
  `{ tokenizer }` で差し替える。
- `draft: true` の記事は含めない。

ビルド時に `search-index.json` を作る例は
[`template/content-worker/scripts/search-index.mjs`](./template/content-worker/scripts/search-index.mjs)。

## 本文の画像 URL (`hagaki/react`)

`<Image>` の既定の URL は CDN 上のコミット済みの画像
`<cdnBaseUrl>/article/<articleId>/assets/<imageId>.avif` (`defaultImageUrl`)。
`cdnBaseUrl` は `HagakiImageConfig` に渡す (省略時はルート相対)。
既定以外のレイアウトでは `layout` も渡す。

```tsx
<HagakiImageConfig articleId={post.uuid} cdnBaseUrl={cdnBaseUrl}>
    <HagakiMarkdown source={post.body} />
</HagakiImageConfig>;
```

以前の既定だった `/api/images/<articleId>/<imageId>` (アプリ側のルートが必要) を
使う場合は `urlFor={apiImageUrl}` を渡す。

## Entry points

| import path               | 内容                                                                   | 実行環境                             |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------ |
| `hagaki`                  | `createHagakiClient`、型、`toUrlSlug`、`resolveCdnUrl` など            | どこでも                             |
| `hagaki/react`            | `<Image>` と `HagakiImageConfig` (SSR 可、エディタなし)                | どこでも                             |
| `hagaki/react/mdx`        | `<HagakiMarkdown>` / `markdownToReact` (本文 MDX → React、eval なし)   | どこでも                             |
| `hagaki/editor`           | `HagakiEditor` とツールバー部品                                        | ブラウザ                             |
| `hagaki/image`            | AVIF エンコードと blurhash (`processImage` など)、`validateAvifUpload` | エンコードはブラウザ、検証はどこでも |
| `hagaki/markdown`         | `<Image />` の組み立て・抽出、画像パスの差分、blurhash ユーティリティ  | どこでも                             |
| `hagaki/pending-images`   | 保存前の画像を置くメモリ上のストア                                     | ブラウザ                             |
| `hagaki/search`           | `buildSearchDocuments` / `extractPlainText` / `tokenize` (検索用)      | どこでも                             |
| `hagaki/auth/better-auth` | `committerFromBetterAuth`、`userIdFromSession`、`mapOAuthProfile`      | どこでも                             |
| `hagaki/content-worker`   | `createContentApp`                                                     | Workers                              |

## 破壊的変更: `userId` への改名

hagaki 0.3 までは、編集者の ID を Minecraft のプレイヤー前提で `player` と
呼んでいた。認証方式に依存しないよう、次のリリースからすべて `userId` に改名した。
古いキーは読まない (フォールバックしない)。

| 0.3 まで                                                      | 改名後                                      |
| ------------------------------------------------------------- | ------------------------------------------- |
| `PathCommit.player`                                           | `PathCommit.userId`                         |
| `WikiHistoryEntry.player` (`info.json` の `history[].player`) | `HistoryEntry.userId`                       |
| `EditorSummary.player` (`article.json` の `editors[].player`) | `EditorSummary.userId`                      |
| `ImportedEdit.player` (frontmatter の `modified[].player`)    | `ImportedEdit.userId` (`modified[].userId`) |
| `playerFromCommitterName`                                     | `userIdFromCommitterName`                   |

あわせて以下も変わった。

- `userIdFromCommitterName` は 36 文字の UUID に限らず、末尾の括弧の中の任意の
  ID (括弧・空白・`<`・`>`・制御文字を含まないもの) を取り出す。
- `makeCommitter` の既定のフォーマットは、括弧・空白・`<`・`>`・制御文字を含む
  ID を渡すと例外を投げる。
- `posts.history` / `posts.firstCommit` は、リポジトリの既定ブランチではなく
  `github.branch` で設定したブランチの履歴を読む。
- `posts.firstCommit` / `files.firstCommit` と、`posts.history` の `page` を追加した。

コンテンツリポジトリは、hagaki を上げるのと同じ変更で frontmatter の
`modified[].player:` を `modified[].userId:` に書き換え、`hagaki generate`
し直す。生成物 (`info.json` / `article.json`) を読むアプリは、配信中のコンテンツが
入れ替わるまで `userId ?? player` のように両方を読む。

記事を保存するアプリは、コンテンツの書き換えと hagaki の更新を同時に行う。
`modified` を読み戻せない組み合わせで `getFromRepo` → `save` すると、
`modified` が丸ごと消えるためである。改名後の hagaki で `player` のままの記事を
保存しても、0.3 の hagaki で `userId` に書き換え済みの記事を保存しても同じことが起きる。

## 開発

```sh
pnpm install
pnpm run typecheck
pnpm run check      # biome (書き込みあり。CI は check:ci)
pnpm run build      # tsdown → dist/
```

Node.js 26.12 以上 (`.node-version`) と pnpm 12 (`packageManager`) を使う。
main への push と PR では、CI (`.github/workflows/ci.yml`) が typecheck、biome check (`check:ci`)、build を実行する。
npm への公開は、GitHub Release を publish したときだけ `.github/workflows/publish.yml` が行う。

## License

MIT
