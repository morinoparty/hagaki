import {
    decodeImages,
    type EncodedImage,
    type PostDetail,
    SaveConflictError,
} from "@morinoparty/hagaki";
import { createServerFn } from "@tanstack/react-start";
import { requireEditor, requireSession } from "./auth-server";
import { resolveCommitter } from "./committer";
import { getHagakiClient } from "./hagaki";
import { getStringEnv } from "./server-env";

interface CommitPostInput {
    post: PostDetail;
    /**
     * Images referenced by the body that are not committed yet — the AVIF
     * bytes the editor kept in memory, base64-encoded for the JSON payload.
     */
    images: EncodedImage[];
    /** Ids of committed images the body no longer references. */
    removeImageIds?: string[];
    /**
     * Blob sha of `index.mdx` this editor last loaded or saved; omitted for a
     * new post. A newer commit by someone else turns the save into a conflict.
     */
    expectedSha?: string;
}

/**
 * What YAML frontmatter loads into (js-yaml safe schema), spelled out because
 * TanStack's server-fn serializability check rejects
 * `PostDetail.extra`'s `unknown` values.
 */
type FrontmatterValue =
    | string
    | number
    | boolean
    | null
    | Date
    | FrontmatterValue[]
    | { [key: string]: FrontmatterValue };

interface GetEditorPostInput {
    slug: string;
    /** Seed values for a brand-new post (from the `/posts/new` form). */
    seed?: { title?: string; category?: string };
    /**
     * uuid carried back in the URL after the first save, so a reload before
     * the CDN catches up (or of a draft) still finds the post in the repo.
     */
    knownUuid?: string;
}

export const getEditorPostFn = createServerFn({ method: "GET" })
    .validator((input: GetEditorPostInput) => input)
    .handler(async ({ data }) => {
        // エンドポイント単位の保護: server fn は直接叩ける RPC なので、
        // レイアウト側の beforeLoad ではなくここで検証する(未認証 401)。
        await requireSession();
        const { env } = await import("cloudflare:workers");
        const client = await getHagakiClient();
        // Repo body + CDN dates, or an empty post with a minted uuid. An
        // invalid `?uuid=` is ignored by getForEdit.
        const {
            post: loaded,
            isNew,
            sha,
        } = await client.posts.getForEdit({
            slug: data.slug,
            uuid: data.knownUuid,
        });
        const post: PostDetail = isNew
            ? {
                  ...loaded,
                  title: data.seed?.title ?? "",
                  category: data.seed?.category ?? "",
              }
            : loaded;
        // 権限は読み込んだ記事で判定する (記事ごとのポリシーのため)。
        await requireEditor(post);
        return {
            post: post as PostDetail & {
                extra?: Record<string, FrontmatterValue>;
            },
            sha,
            categories: await client.categories.list(),
            cdnBaseUrl: getStringEnv(env, "HAGAKI_CDN_BASE_URL"),
            // Where committed images are served, e.g. `/article/<uuid>/assets/`.
            imageUrlPrefix: client.posts.imagePaths(post.uuid).urlPrefix,
        };
    });

/**
 * Atomic save: the post, its new images and the images it no longer uses
 * land in one commit. `posts.save` validates the uuids and the AVIF bytes,
 * builds every path itself and refuses a slug another published post owns.
 */
export const commitPostFn = createServerFn({ method: "POST" })
    .validator((input: CommitPostInput) => input)
    .handler(async ({ data }) => {
        await requireSession();
        await requireEditor(data.post);
        // Committer はプロバイダのプロフィール由来の ID + 表示名
        // (session.user.id は DB-less では不安定なため使わない —
        // lib/committer.ts)。その ID が hagaki の userId になる。
        const committer = await resolveCommitter();
        const client = await getHagakiClient();
        try {
            const result = await client.posts.save(data.post, {
                committer,
                images: decodeImages(data.images),
                removeImageIds: data.removeImageIds,
                checkSlug: true,
                expectedSha: data.expectedSha,
            });
            return { conflict: false as const, ...result };
        } catch (e) {
            // Error classes don't survive the server-fn boundary, so the
            // conflict comes back as a tagged result for the editor.
            if (e instanceof SaveConflictError) {
                return { conflict: true as const };
            }
            throw e;
        }
    });
