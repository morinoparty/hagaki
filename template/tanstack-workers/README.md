# tanstack-workers (hagaki template)

TanStack Start + Cloudflare Workers + [hagaki](../../) の編集・閲覧 UI。
記事の配信元は隣の [`../content-worker`](../content-worker)。

- `/posts`: `hagaki.posts.list()` で記事一覧
- `/posts/$slug/edit`: `HagakiEditor` での編集。保存は server function から本文と画像を 1 コミットで GitHub へ
- 認証は better-auth + GitHub OAuth。DB は持たない
- GitHub は例で、コミットの著者には GitHub の `id` と `login` だけを使う (`app/lib/committer.ts`、`mapOAuthProfile`)。`id` が hagaki のユーザー ID (履歴の `userId`、frontmatter の `editor`) になる。他のプロバイダにするときは `lib/auth.ts` の設定と `lib/committer.ts` のプロフィール URL・クレーム名を差し替える

## 構成

| ファイル                        | 内容                                                                                          |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `cloudflare.config.ts`          | Worker の定義。公開してよい設定値 (`HAGAKI_*`, `AUTH_GITHUB_CLIENT_ID` など) と secret の宣言 |
| `vite.config.ts`                | Vite + `@cloudflare/vite-plugin` (beta)。Vite+ (`vp`) で開発・ビルドする                      |
| `app/lib/post-editor-images.ts` | 画像の挿入とプレビュー、保存時の画像収集 (`hagaki/pending-images`)                            |
| `app/lib/post-editor-server.ts` | 保存用の server function。画像を検証して本文と一緒にコミットする                              |

画像は保存までブラウザのメモリ (`Blob`) に置き、プレビューは object URL で出す。
一時置き場のストレージ (R2 など) は使わない。

## 設定

公開してよい値は `cloudflare.config.ts` の `env` に書く
(`HAGAKI_CDN_BASE_URL` は content-worker の URL に合わせる)。
GitHub アカウントは誰でも作れてサインインできるので、編集・保存は
`AUTH_GITHUB_ALLOWED_IDS` に書いた GitHub の数値 ID
(カンマ区切り、`https://api.github.com/users/<login>` の `id`) のユーザー
だけに許す。空のままだと誰も編集できない (「編集権限」を参照)。
secret は 3 つある。

| secret                      | 内容                                                                      |
| --------------------------- | ------------------------------------------------------------------------- |
| `HAGAKI_GITHUB_TOKEN`       | コンテンツリポジトリの Contents を Read and write できる fine-grained PAT |
| `AUTH_SECRET`               | better-auth の暗号鍵 (`openssl rand -base64 32` など)                     |
| `AUTH_GITHUB_CLIENT_SECRET` | サインインに使う GitHub OAuth App の client secret                        |

ローカルでは `.dev.vars` に書く。

```sh
cp .dev.vars.example .dev.vars
```

本番では `cf deploy --secrets-file <file>` で渡すか、ダッシュボードで設定する。

## 編集権限

書き込み系の server function (`getEditorPostFn` / `commitPostFn` /
`commitCategoryFn`) は、まず `requireSession` でサインインを確かめ (なければ
401 JSON)、次に `requireEditor` で記事を指定せずに `canEdit({ user })` を
呼ぶ。この判定はリポジトリを読む前に行うので、拒否されるユーザーにアプリの
トークンで GitHub を読ませない。記事を開く・保存するときは、続けて
リポジトリから読んだ記事で `canEdit({ post, user })` を呼ぶ。どちらかが
`false` なら 403 JSON (`{ "error": "forbidden" }`) を返す。画像は本文と同じ
`commitPostFn` で保存するので、同じ判定を通る。

- `post`: 開く・保存する記事。保存でもコミット済みの記事を読み直して渡す
  (クライアントが送った `editor` などは書き換えられるため)。まだコミット
  されていない新規記事だけは送られた記事になる。記事を指定しない最初の
  判定とカテゴリの保存では省く。記事ごとに絞るポリシーは、`post` がない
  ときは編集者になりうるユーザーに `true` を返し、記事ごとの判定は `post`
  があるときに行う
- `user`: `lib/committer.ts` が解決したユーザー (`id` / `name`、任意で `roles`)

ポリシーは `app/lib/auth.ts` の `canEdit` で決める。既定は
`allowListPolicy(env.AUTH_GITHUB_ALLOWED_IDS)` (`app/lib/can-edit.ts`) で、
GitHub の数値 ID の許可リスト。login は改名後に他人が取れるので使わない。

### roles で判定する (OIDC)

MineAuth のような OIDC プロバイダでは、ロールは session に入らず、
`getAccessToken()` で得たトークンで userinfo を引いたときだけ返る。
`lib/committer.ts` の `PROFILE_URL` を userinfo のエンドポイントにし、
`fetchUser` で `roles` クレームを `EditorUser` に載せる。

```ts
// lib/committer.ts (fetchUser)
const profile = (await response.json()) as OAuthProfile;
const user: EditorUser = {
    ...mapOAuthProfile(profile, { idClaims: ["sub"] }),
    roles: Array.isArray(profile.roles) ? profile.roles : [],
};

// lib/auth.ts
export const canEdit: CanEdit = ({ user }) =>
    user.roles?.includes("wiki-editor") ?? false;
```

## ローカル開発

```sh
pnpm install
pnpm run dev        # vp dev (Vite+ + @cloudflare/vite-plugin)
pnpm run typecheck  # cf workers types && tsc
```

## deploy

`.env` (git 管理外) に Cloudflare の認証情報を入れる。cf は `.env` から
`CLOUDFLARE_*` を読む。

```sh
cp .env.example .env   # CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN を埋める
pnpm run build
pnpm exec cf deploy --prebuilt --mode production
```

配信 URL は `https://hagaki-template.<subdomain>.workers.dev`。
GitHub OAuth App には `<origin>/api/auth/callback/github` を callback URL として登録する。

## 外に持ち出すとき

- `package.json` の `"@morinoparty/hagaki": "workspace:*"` を公開版 (`"^0.4.1"` など) にする (npm にあるので `.npmrc` の設定は要らない)
- `biome.json` の `"root": false` と `"extends": "//"` を消して単独の設定にする
