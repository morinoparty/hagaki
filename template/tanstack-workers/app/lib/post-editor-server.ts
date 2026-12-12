import {
    decodeImages,
    type EncodedImage,
    isUuid,
    type WikiPostDetail,
} from "@morinoparty/hagaki";
import { createServerFn } from "@tanstack/react-start";
import { v4 as uuidv4 } from "uuid";
import { requireSession } from "./auth-server";
import { resolveCommitter } from "./committer";
import { getHagakiClient } from "./hagaki";
import { getStringEnv } from "./server-env";

interface CommitPostInput {
    post: WikiPostDetail;
    /**
     * Images referenced by the body that are not committed yet — the AVIF
     * bytes the editor kept in memory, base64-encoded for the JSON payload.
     */
    images: EncodedImage[];
    /** Ids of committed images the body no longer references. */
    removeImageIds?: string[];
}

/**
 * What YAML frontmatter loads into (js-yaml safe schema), spelled out because
 * TanStack's server-fn serializability check rejects
 * `WikiPostDetail.extra`'s `unknown` values.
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
     * uuid carried back in the URL after the first save. Reused for a
     * not-yet-in-manifest post so a reload doesn't mint a fresh uuid and
     * create a duplicate `content/article/<uuid>/` for the same slug.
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
        // A non-uuid `?uuid=` search param must not leak into repo paths —
        // drop it and let emptyPost mint a fresh one instead.
        const knownUuid =
            data.knownUuid && isUuid(data.knownUuid)
                ? data.knownUuid
                : undefined;
        // The CDN is only used to map slug → uuid and for the generated
        // `created` / `updated`. It lags behind commits (content deploy) and
        // never serves drafts, so the body and frontmatter come from the repo
        // — otherwise a reload right after a save would load a stale body and
        // the next save would overwrite the newer commit.
        const cdn = knownUuid
            ? await client.posts.getByUuid(knownUuid)
            : await client.posts.getBySlug(data.slug);
        const uuid = knownUuid ?? cdn?.uuid;
        const fromRepo = uuid ? await client.posts.getFromRepo(uuid) : null;
        // getFromRepo leaves `created` / `updated` null (they live in the
        // generated info.json), so fill them from the CDN copy if any.
        const post: WikiPostDetail = fromRepo
            ? {
                  ...fromRepo,
                  created: cdn?.created ?? fromRepo.created,
                  updated: cdn?.updated ?? fromRepo.updated,
              }
            : {
                  ...emptyPost(data.slug, knownUuid),
                  title: data.seed?.title ?? "",
                  category: data.seed?.category ?? "",
              };
        return {
            post: post as WikiPostDetail & {
                extra?: Record<string, FrontmatterValue>;
            },
            categories: await client.categories.list(),
            cdnBaseUrl: getStringEnv(env, "HAGAKI_CDN_BASE_URL"),
            // Where committed images are served, e.g. `/article/<uuid>/assets/`.
            imageUrlPrefix: client.posts.imagePaths(post.uuid).urlPrefix,
        };
    });

/**
 * A brand-new post gets its uuid minted up front (in the loader) rather than
 * at save time. `knownUuid` lets a reload reuse the uuid carried in the URL
 * (`?uuid=`) so saving twice — once before the CDN manifest catches up — still
 * targets the same `content/article/<uuid>/index.mdx` instead of creating a
 * duplicate directory for the same slug.
 */
function emptyPost(slug: string, knownUuid?: string): WikiPostDetail {
    return {
        title: "",
        slug,
        uuid: knownUuid || uuidv4(),
        description: "",
        category: "",
        thumbnail: null,
        // Derived by the content pipeline (git history) — never authored.
        created: null,
        updated: null,
        body: "",
    };
}

/**
 * Atomic save: the post, its new images and the images it no longer uses
 * land in one commit. `posts.save` validates the uuids and the AVIF bytes,
 * builds every path itself and refuses a slug another published post owns.
 */
export const commitPostFn = createServerFn({ method: "POST" })
    .validator((input: CommitPostInput) => input)
    .handler(async ({ data }) => {
        await requireSession();
        // Committer は userinfo 由来の OIDC sub + preferred_username
        // (session.user.id は DB-less では不安定なため使わない —
        // lib/committer.ts)。sub が hagaki の userId になる。
        const committer = await resolveCommitter();
        const client = await getHagakiClient();
        return client.posts.save(data.post, {
            committer,
            images: decodeImages(data.images),
            removeImageIds: data.removeImageIds,
            checkSlug: true,
        });
    });
