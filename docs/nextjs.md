# Next.js (App Router) 統合ガイド

hagaki 本体はフレームワークに依存しない。このガイドは、Next.js 15 以降の App Router を
[OpenNext for Cloudflare](https://opennext.js.org/cloudflare) (`@opennextjs/cloudflare`) で
Workers に載せる構成で、テンプレート (`template/tanstack-workers`) と同じ配線を
組むための例を示す。認証は better-auth を使う。

Next.js 16 の `next build` (既定の Turbopack) は、エディタのページ
(`@jsquash/avif` を読み込む `hagaki/editor` / `hagaki/pending-images`) で
終わらないことがある (16.5.1 で確認)。その場合は `next build --webpack` でビルドする。

コード例のパス (`app/...`、`lib/...`) と、`getAuth` / `canEdit` などアプリ側の
関数は例である。`@morinoparty/hagaki` から import しているものは、すべて実際の export である。

| やること          | テンプレートでの相当               | Next.js での置き場所                               |
| ----------------- | ---------------------------------- | -------------------------------------------------- |
| client の生成     | `app/lib/hagaki.ts`                | `lib/hagaki.ts` (`getCloudflareContext`)           |
| 編集用の読み込み  | `getEditorPostFn`                  | Server Component の `page.tsx`                     |
| 保存              | `commitPostFn`                     | Server Action (`app/posts/[slug]/edit/actions.ts`) |
| エディタ          | `lazy(() => import(...))`          | `next/dynamic({ ssr: false })`                     |
| 画像の配信 (任意) | なし (`<Image>` は CDN を直接読む) | Route Handler `/api/images/[uuid]/[imageId]`       |

## 1. wrangler.jsonc

OpenNext は `wrangler.jsonc` を読む。R2 は 7. の `/api/images` を使う場合だけ要る。
GitHub のトークンは Secrets Store に置く (Worker secret でもよい)。

```jsonc
{
    "$schema": "node_modules/wrangler/config-schema.json",
    "name": "wiki-frontend",
    "main": ".open-next/worker.js",
    "compatibility_date": "2026-10-01",
    "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
    "assets": { "binding": "ASSETS", "directory": ".open-next/assets" },
    "vars": {
        // hagaki generate の生成物を配信するコンテンツ Worker
        "HAGAKI_CDN_BASE_URL": "https://wiki-content.<subdomain>.workers.dev",
        "HAGAKI_GITHUB_OWNER": "morinoparty",
        "HAGAKI_GITHUB_REPO": "wiki-content",
        // 編集を許すユーザー ID のカンマ区切り (3. の isEditor)
        "HAGAKI_EDITOR_IDS": ""
    },
    // 保存直後 (コンテンツの deploy 前) の画像の橋渡し。オブジェクトは
    // 消さないので、images/ に有効期限のライフサイクルルールを付ける (7 日など)。
    "r2_buckets": [
        { "binding": "HAGAKI_IMAGES", "bucket_name": "wiki-images" }
    ],
    // env.HAGAKI_GITHUB_TOKEN.get() で読む (文字列ではない)
    "secrets_store_secrets": [
        {
            "binding": "HAGAKI_GITHUB_TOKEN",
            "store_id": "<store id>",
            "secret_name": "HAGAKI_GITHUB_TOKEN"
        }
    ]
}
```

`env` の型 (`CloudflareEnv`) は OpenNext の手順どおり生成する。
以下の例では `HAGAKI_IMAGES` が `R2Bucket`、`HAGAKI_GITHUB_TOKEN` が
`SecretsStoreSecret` になっている前提で書く。

## 2. client を作る

Server Component・Server Action・Route Handler では `getCloudflareContext()` (同期版) で `env` を読む。
静的に prerender されるページでは使えないので、使うページは動的にする
(`headers()` を読む、または `export const dynamic = "force-dynamic"`)。

```ts
// lib/hagaki.ts
import "server-only";
import { createHagakiClient, type HagakiClient } from "@morinoparty/hagaki";
import { getCloudflareContext } from "@opennextjs/cloudflare";

export function getHagakiClient(): HagakiClient {
    const { env } = getCloudflareContext();
    return createHagakiClient({
        github: {
            owner: env.HAGAKI_GITHUB_OWNER,
            repo: env.HAGAKI_GITHUB_REPO,
            branch: "main",
            contentPath: "content/article",
            // AuthToken は () => Promise<string> も受け付ける。
            // Secrets Store は非同期でしか読めないので関数で渡す。
            auth: () => env.HAGAKI_GITHUB_TOKEN.get(),
        },
        content: { cdnBaseUrl: env.HAGAKI_CDN_BASE_URL },
    });
}
```

## 3. 編集権限 (`isEditor` / `canEdit`)

hagaki は権限を持たないので、アプリが決める。ユーザー ID は
`userIdFromSession(session)` (better-auth の `session.user.id`) で、
frontmatter の `editor` と履歴の `userId` もこの ID で揃う
(DB を持たない構成では README の「ユーザー ID」を参照)。

ソーシャルログインは誰でもサインインできるので、サインインだけでは
書き込みを許さない。`isEditor` でサイト全体の編集者 (この例では許可リスト。
ロールでもよい) に絞ってから、`canEdit` で記事ごとに判定する。
リストが空なら誰も編集できない。

```ts
// lib/can-edit.ts
import "server-only";
import type { HagakiClient, PostDetail } from "@morinoparty/hagaki";
import { getCloudflareContext } from "@opennextjs/cloudflare";

/** サイト全体の編集者か。GitHub を読む前に確かめる。 */
export function isEditor(userId: string): boolean {
    const { env } = getCloudflareContext();
    return env.HAGAKI_EDITOR_IDS.split(",")
        .map((id) => id.trim())
        .includes(userId);
}

/** 例: editor に入っているか、記事を作った人なら編集できる。 */
export async function canEdit(
    client: HagakiClient,
    userId: string,
    post: PostDetail,
): Promise<boolean> {
    if (post.editor?.includes(userId)) return true;
    const creator = (await client.posts.firstCommit(post.uuid))?.userId;
    // まだコミットのない新しい記事は、作ろうとしている編集者が編集できる
    // (isEditor を通った人だけがここに来る)
    return creator === undefined || creator === userId;
}
```

## 4. 読み込み (`posts.getForEdit`)

Server Component でセッションを確かめ、`posts.getForEdit` 1 回で
リポジトリの本文と `sha` を読む。`?uuid=` は保存後・deploy 前の記事と下書きを
見つけるために使う (UUID の形でなければ `getForEdit` が無視する)。

```tsx
// app/posts/[slug]/edit/page.tsx
import { userIdFromSession } from "@morinoparty/hagaki/auth/better-auth";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuth } from "@/lib/auth";
import { canEdit, isEditor } from "@/lib/can-edit";
import { getHagakiClient } from "@/lib/hagaki";
import { PostEditor } from "./post-editor";

export default async function EditPage(props: {
    params: Promise<{ slug: string }>;
    searchParams: Promise<{ uuid?: string }>;
}) {
    const { slug } = await props.params;
    const { uuid } = await props.searchParams;
    const session = await getAuth().api.getSession({
        headers: await headers(),
    });
    const userId = userIdFromSession(session);
    if (!userId) redirect("/sign-in");
    if (!isEditor(userId)) notFound();

    const client = getHagakiClient();
    const { post, isNew, sha } = await client.posts.getForEdit({ slug, uuid });
    if (!(await canEdit(client, userId, post))) notFound();

    return <PostEditor initialPost={post} initialSha={sha} isNew={isNew} />;
}
```

## 5. 保存 (Server Action)

Server Action も直接呼べるエンドポイントなので、ページ側の検証とは別に
ハンドラの先頭でセッションを確かめる。権限はクライアントが送った記事ではなく
コミット済みの記事で判定する (`editor` は書き換えられるため。新しい記事だけ
送られた記事で判定する)。

UUID の確認、AVIF の検証 (`validateAvifUpload`)、パスの組み立ては
`posts.save` が行うので、受け取った値はそのまま `images` / `removeImageIds` に渡す。
エラーのクラスは Server Action の境界を越えないので、`SaveConflictError` は
`{ conflict: true }` として返す。

記事は FormData に JSON で入れず、Server Action の引数として渡す。React の
シリアライズは `Date` などを保つので、`extra` に入った YAML の日時などが
保存のたびに文字列へ変わらない。

```ts
// app/posts/[slug]/edit/actions.ts
"use server";
import {
    isUuid,
    type PostDetail,
    SaveConflictError,
} from "@morinoparty/hagaki";
import {
    committerFromBetterAuth,
    userIdFromSession,
} from "@morinoparty/hagaki/auth/better-auth";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { headers } from "next/headers";
import { getAuth } from "@/lib/auth";
import { canEdit, isEditor } from "@/lib/can-edit";
import { getHagakiClient } from "@/lib/hagaki";

export async function savePostAction(post: PostDetail, form: FormData) {
    const session = await getAuth().api.getSession({
        headers: await headers(),
    });
    const userId = userIdFromSession(session);
    const committer = committerFromBetterAuth(session, {
        defaultEmail: "noreply@example.com",
    });
    if (!userId || !committer) throw new Error("unauthorized");
    if (!isEditor(userId)) throw new Error("forbidden");

    const client = getHagakiClient();
    const committed = isUuid(post.uuid)
        ? await client.posts.getFromRepo(post.uuid)
        : null;
    if (!(await canEdit(client, userId, committed ?? post))) {
        throw new Error("forbidden");
    }

    const ids = form.getAll("imageId");
    const blobs = form.getAll("image");
    if (ids.length !== blobs.length) throw new Error("image mismatch");
    const images = ids.map((imageId, i) => {
        const content = blobs[i];
        if (typeof imageId !== "string" || !(content instanceof Blob)) {
            throw new Error("invalid image");
        }
        return { imageId, content };
    });
    const expectedSha = form.get("expectedSha");

    let result: Awaited<ReturnType<typeof client.posts.save>>;
    try {
        result = await client.posts.save(post, {
            committer,
            images,
            removeImageIds: form.getAll("removeImageId").map(String),
            checkSlug: true,
            expectedSha:
                typeof expectedSha === "string" ? expectedSha : undefined,
        });
    } catch (e) {
        if (e instanceof SaveConflictError) return { conflict: true as const };
        throw e;
    }

    // 7. の /api/images を使う場合だけ: 検証済みの画像を R2 にも置く。
    // posts.save が uuid / imageId と AVIF を確かめた後なので安全。
    // コミットは済んでいるので、失敗しても新しい sha を返す (投げると
    // クライアントが古い sha のまま次の保存で衝突扱いになる)。
    const { env } = getCloudflareContext();
    await Promise.all(
        images.map(({ imageId, content }) =>
            env.HAGAKI_IMAGES.put(
                `images/${post.uuid}/${imageId}.avif`,
                content,
                { httpMetadata: { contentType: "image/avif" } },
            ),
        ),
    ).catch((e) => console.error("R2 copy failed", e));
    return {
        conflict: false as const,
        sha: result.sha,
        commitSha: result.commitSha,
    };
}
```

`posts.save` が受け付ける画像は 1 枚 500 KB までだが、Server Action の
リクエストボディは既定で 1 MB までなので、画像を何枚か入れると超える。
`next.config.ts` で上げる。

```ts
// next.config.ts
import type { NextConfig } from "next";

export default {
    experimental: { serverActions: { bodySizeLimit: "10mb" } },
} satisfies NextConfig;
```

## 6. エディタ (`next/dynamic({ ssr: false })`)

MDXEditor はブラウザ専用なので、`ssr: false` で読み込む。`ssr: false` は
Client Component の中でしか使えない。

```tsx
// app/posts/[slug]/edit/editor.tsx
"use client";
import { HagakiEditor } from "@morinoparty/hagaki/editor";
import { startPending } from "@morinoparty/hagaki/pending-images";
import { apiImageUrl } from "@morinoparty/hagaki/react";
import "@mdxeditor/editor/style.css";

export default function Editor(props: {
    uuid: string;
    markdown: string;
    onChange: (markdown: string) => void;
}) {
    return (
        <HagakiEditor
            markdown={props.markdown}
            onChange={props.onChange}
            // ツールバーのボタンに加えて、画像の貼り付けとドロップもここを通る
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
            // コミット済み画像の表示 URL。保存前の画像は previewUrl で自動的に出る
            imagePreviewUrlFor={(id) =>
                apiImageUrl({ articleId: props.uuid, imageId: id })
            }
            placeholder="本文を書く"
        >
            <HagakiEditor.Toolbar>
                <HagakiEditor.UndoRedo />
                <HagakiEditor.InsertImage.ComponentButton />
            </HagakiEditor.Toolbar>
            <HagakiEditor.Content className="prose" />
        </HagakiEditor>
    );
}
```

`/api/images` を作らない場合は、`imagePreviewUrlFor` で CDN の URL を返す。
page.tsx から `cdnBaseUrl` を渡し、`defaultImageUrl`
(`@morinoparty/hagaki/react`) で
`(id) => defaultImageUrl({ articleId: props.uuid, imageId: id, cdnBaseUrl })` とする。

```tsx
// app/posts/[slug]/edit/post-editor.tsx
"use client";
import type { PostDetail } from "@morinoparty/hagaki";
import { extractImageComponentIds } from "@morinoparty/hagaki/markdown";
import {
    clearAll,
    collectPendingImages,
    findUncommittedImageIds,
    sweepOrphanedErrors,
} from "@morinoparty/hagaki/pending-images";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { savePostAction } from "./actions";

const Editor = dynamic(() => import("./editor"), { ssr: false });

export function PostEditor(props: {
    initialPost: PostDetail;
    initialSha: string | null;
    isNew: boolean;
}) {
    const [post, setPost] = useState(props.initialPost);
    const [sha, setSha] = useState(props.initialSha);
    const [committedBody, setCommittedBody] = useState(props.initialPost.body);

    // エディタを離れたら pending 画像の Blob と object URL を解放する
    useEffect(() => clearAll, []);

    async function save() {
        const { body } = post;
        // PendingImageError (failedIds / missingIds) は呼び出し元で表示する
        const images = await collectPendingImages(
            findUncommittedImageIds(body, committedBody),
        );
        const kept = new Set(extractImageComponentIds(body));
        const form = new FormData();
        if (sha) form.set("expectedSha", sha);
        for (const id of extractImageComponentIds(committedBody)) {
            if (!kept.has(id)) form.append("removeImageId", id);
        }
        for (const { imageId, blob } of images) {
            form.append("imageId", imageId);
            form.append("image", blob);
        }
        const result = await savePostAction(post, form);
        if (result.conflict) {
            alert("読み込んだ後に他の人が保存した。再読み込みする");
            return;
        }
        setSha(result.sha);
        // 次の保存で同じ画像を送らない。pending は消さずに表示に使い続ける
        setCommittedBody(body);
        // deploy 前の再読み込みでも同じ uuid を使うように URL に残す
        history.replaceState(null, "", `?uuid=${post.uuid}`);
    }

    return (
        <>
            <Editor
                uuid={post.uuid}
                markdown={post.body}
                onChange={(body) => {
                    sweepOrphanedErrors(body);
                    setPost((p) => ({ ...p, body }));
                }}
            />
            <button type="button" onClick={save}>
                保存
            </button>
        </>
    );
}
```

保存ボタンを画像のエンコード中・失敗中に止める場合は、`subscribe` と
`hasActive()` / `hasErrors()` を使う (README の「画像」を参照)。

## 7. 画像の Route Handler (`/api/images/[uuid]/[imageId]`、任意)

`<Image>` (`hagaki/react`) の既定の URL は CDN 上のコミット済み画像
(`defaultImageUrl`) で、アプリ側のルートは要らない。ただし保存してから
コンテンツの deploy が終わるまで、CDN の URL は 404 になる。その間も画像を出したい場合だけ、
CDN を先に読み、無ければ 5. の Server Action が R2 に置いたコピーを返すルートを作り、
`urlFor={apiImageUrl}` で使う。

`hagaki/react` は `createContext` を使い、配布物に `"use client"` が付いていない。
Server Component から直接使うとビルドで失敗するので、`"use client"` の
ファイルに置く。

```tsx
// app/posts/[slug]/post-body.tsx
"use client";
import { apiImageUrl, HagakiImageConfig } from "@morinoparty/hagaki/react";
import { HagakiMarkdown } from "@morinoparty/hagaki/react/mdx";

export function PostBody(props: { uuid: string; body: string }) {
    return (
        <HagakiImageConfig articleId={props.uuid} urlFor={apiImageUrl}>
            <HagakiMarkdown source={props.body} />
        </HagakiImageConfig>
    );
}
```

```ts
// app/api/images/[uuid]/[imageId]/route.ts
import { isUuid, resolveCdnUrl } from "@morinoparty/hagaki";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getHagakiClient } from "@/lib/hagaki";

export async function GET(
    _request: Request,
    ctx: { params: Promise<{ uuid: string; imageId: string }> },
) {
    const { uuid, imageId } = await ctx.params;
    // どちらも R2 のキーと URL に入るので、UUID の形以外は拒否する
    if (!isUuid(uuid) || !isUuid(imageId)) {
        return new Response("Not found", { status: 404 });
    }
    const { env } = getCloudflareContext();

    // コミット済みのコピー。imageId は画像ごとに新しく振るので中身は変わらず、
    // ずっとキャッシュしてよい
    const { urlPrefix } = getHagakiClient().posts.imagePaths(uuid);
    const cdn = await fetch(
        resolveCdnUrl(`${urlPrefix}${imageId}.avif`, env.HAGAKI_CDN_BASE_URL),
    );
    if (cdn.ok) {
        return new Response(cdn.body, {
            headers: {
                "content-type": "image/avif",
                "cache-control": "public, max-age=31536000, immutable",
            },
        });
    }

    // deploy 前: R2 のコピー。次のリクエストで CDN を読み直すようにキャッシュしない
    const object = await env.HAGAKI_IMAGES.get(
        `images/${uuid}/${imageId}.avif`,
    );
    if (!object) return new Response("Not found", { status: 404 });
    return new Response(object.body, {
        headers: {
            "content-type": "image/avif",
            "cache-control": "private, no-store",
        },
    });
}
```

注意点:

- コンテンツ Worker は下書きの画像を 404 にするが、このルートは R2 のコピーを
  返すので、ライフサイクルで消えるまで下書きの画像も (uuid と imageId を知っていれば)
  誰でも読める。下書きを隠す必要がある場合は、R2 にフォールバックする前に
  セッションを確かめる。
- R2 を使わない場合は、フォールバック先をリポジトリ
  (`client.posts.imagePaths(uuid).repoDir` と `files.getBinary`) にもできる。
  その場合は GitHub の rate limit と、同じくセッションの確認を考える。
