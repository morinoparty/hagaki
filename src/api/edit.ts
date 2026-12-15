import { isUuid } from "../uuid.js";
import {
    type ContentFetcherDeps,
    getPostBySlug,
    getPostByUuid,
    parsePostMarkdown,
} from "./content.js";
import { type FilesDeps, getFile } from "./files.js";
import { DEFAULT_CONTENT_LAYOUT } from "./layout.js";
import type { PostDetail } from "./types.js";

/** Which post an editor route opens: `slug` from the path, `uuid` from `?uuid=`. */
export interface PostRef {
    slug?: string;
    uuid?: string;
}

/** What `posts.getForEdit` returns. */
export interface PostForEdit {
    post: PostDetail;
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
export function createEmptyPost(ref: PostRef = {}): PostDetail {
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
    /** Repo directory holding `<uuid>/<postFile>`, without a trailing `/`. */
    contentPath: string;
    /** Post body file name. Defaults to `index.mdx`. */
    postFile?: string;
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
    // Repo paths are case-sensitive; uuids are minted lowercase.
    const knownUuid = isUuid(ref.uuid) ? ref.uuid.toLowerCase() : undefined;
    const readFile = (id: string) =>
        getFile(
            deps.files,
            `${deps.contentPath}/${id}/${deps.postFile ?? DEFAULT_CONTENT_LAYOUT.postFile}`,
        );
    let cdn: Awaited<ReturnType<typeof getPostByUuid>> = null;
    let uuid = knownUuid;
    let file: Awaited<ReturnType<typeof getFile>> = null;
    if (knownUuid) {
        [cdn, file] = await Promise.all([
            getPostByUuid(deps.content, knownUuid),
            readFile(knownUuid),
        ]);
    } else if (ref.slug) {
        cdn = await getPostBySlug(deps.content, ref.slug);
        // slug-index.json is CDN data; check it before it becomes a path.
        uuid = isUuid(cdn?.uuid) ? cdn.uuid : undefined;
        file = uuid ? await readFile(uuid) : null;
    }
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
