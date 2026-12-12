import { isUuid } from "../uuid.js";
import {
    type ContentFetcherDeps,
    getPostBySlug,
    getPostByUuid,
    parsePostMarkdown,
} from "./content.js";
import { type FilesDeps, getFile } from "./files.js";
import type { WikiPostDetail } from "./types.js";

/** Which post an editor route opens: `slug` from the path, `uuid` from `?uuid=`. */
export interface PostRef {
    slug?: string;
    uuid?: string;
}

/** What `posts.getForEdit` returns. */
export interface PostForEdit {
    post: WikiPostDetail;
    /** No `index.mdx` in the repository yet: `post` is an empty new post. */
    isNew: boolean;
    /** Blob sha of the repository `index.mdx`; `null` for a new post. */
    sha: string | null;
}

/**
 * An empty post for the editor. Its uuid is minted up front (unless given)
 * so every save of the new post targets the same `<uuid>/` directory.
 * Throws when `uuid` is given but is not a uuid.
 */
export function createEmptyPost(ref: PostRef = {}): WikiPostDetail {
    if (ref.uuid !== undefined && !isUuid(ref.uuid)) {
        throw new Error(`createEmptyPost: invalid uuid "${ref.uuid}"`);
    }
    return {
        title: "",
        slug: ref.slug ?? "",
        uuid: ref.uuid ?? crypto.randomUUID(),
        description: "",
        category: "",
        thumbnail: null,
        // Derived by the content pipeline (git history) — never authored.
        created: null,
        updated: null,
        body: "",
    };
}

export interface GetForEditDeps {
    content: ContentFetcherDeps;
    files: FilesDeps;
    /** Repo directory holding `<uuid>/index.mdx`, without a trailing `/`. */
    contentPath: string;
}

/**
 * Load a post for an editor. The CDN only maps slug → uuid and supplies the
 * generated `created` / `updated`; the body and frontmatter come from the
 * repository, because the CDN lags behind commits and never serves drafts
 * (saving a stale CDN copy would overwrite the newer commit).
 *
 * A `uuid` that is not a uuid is ignored, as it comes from the URL and would
 * otherwise become a repository path segment. Pass the uuid of a post saved
 * but not deployed yet (or a draft): the slug alone cannot find it.
 */
export async function getPostForEdit(
    deps: GetForEditDeps,
    ref: PostRef,
): Promise<PostForEdit> {
    const knownUuid = isUuid(ref.uuid) ? ref.uuid : undefined;
    const cdn = knownUuid
        ? await getPostByUuid(deps.content, knownUuid)
        : ref.slug
          ? await getPostBySlug(deps.content, ref.slug)
          : null;
    const uuid = knownUuid ?? cdn?.uuid;
    const file = uuid
        ? await getFile(deps.files, `${deps.contentPath}/${uuid}/index.mdx`)
        : null;
    if (uuid && file) {
        return {
            post: parsePostMarkdown(file.text, uuid, {
                created: cdn?.created,
                updated: cdn?.updated,
            }),
            isNew: false,
            sha: file.sha,
        };
    }
    return {
        post: createEmptyPost({ slug: ref.slug, uuid }),
        isNew: true,
        sha: null,
    };
}
