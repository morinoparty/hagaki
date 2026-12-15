import type { Octokit } from "octokit";
import type { Committer } from "../auth/index.js";
import { validateAvifUpload } from "../image/validation.js";
import type { ImagePathConfig } from "../markdown/images.js";
import { isUuid } from "../uuid.js";
import { parseEditorList, parseExtraFrontmatter } from "./content.js";
import { stringifyFrontmatter } from "./frontmatter.js";
import {
    type ContentLayout,
    DEFAULT_CONTENT_LAYOUT,
    postAssetsUrlPrefix,
} from "./layout.js";
import { safeDecode, toUrlSlug } from "./slug.js";
import {
    base64ToBytes,
    bytesToBase64,
    type CommitFile,
    commitFiles,
    SaveConflictError,
} from "./tree-commit.js";
import type { PostDetail, SaveResult } from "./types.js";

export { isUuid };

export interface GitHubRepoConfig {
    owner: string;
    repo: string;
    branch: string;
    /**
     * Repo directory holding post subdirectories. Each post lives at
     * `${contentPath}/<uuid>/<layout.postFile>`.
     */
    contentPath: string;
    /** File names inside a post directory. Defaults to the default layout. */
    layout?: ContentLayout;
}

function assertUuid(value: unknown, what: string): asserts value is string {
    if (!isUuid(value)) {
        throw new Error(`savePost: invalid ${what} "${String(value)}"`);
    }
}

/**
 * Where a post's images live: `<contentPath>/<uuid>/<assetsDir>/` in the
 * repository and `/<postsDir>/<uuid>/<assetsDir>/` on the CDN. Feed it to
 * `extractRepoImagePaths` / `diffRemovedImagePaths` from `hagaki/markdown`.
 */
export function postImagePaths(
    contentPath: string,
    uuid: string,
    layout: ContentLayout = DEFAULT_CONTENT_LAYOUT,
): ImagePathConfig {
    assertUuid(uuid, "post uuid");
    return {
        urlPrefix: postAssetsUrlPrefix(layout, uuid),
        repoDir: `${trimSlash(contentPath)}/${uuid}/${layout.assetsDir}/`,
    };
}

/** One new image to commit with a post, stored as `assets/<imageId>.avif`. */
export interface SavePostImage {
    /** uuid of the image; becomes its file name. */
    imageId: string;
    /** AVIF bytes, e.g. a `File` taken from `FormData`. */
    content: Uint8Array | Blob;
}

/**
 * A {@link SavePostImage} with its bytes base64-encoded, for JSON payloads.
 * `encodePendingImages` from `hagaki/pending-images` produces it in the
 * browser; {@link decodeImages} turns it back on the server.
 */
export interface EncodedImage {
    imageId: string;
    base64: string;
}

/**
 * Decode images sent as base64 (see {@link EncodedImage}) for the `images`
 * option of `posts.save`, which still validates the ids and the bytes.
 */
export function decodeImages(
    images: EncodedImage[],
): { imageId: string; content: Uint8Array }[] {
    return images.map(({ imageId, base64 }) => ({
        imageId,
        content: base64ToBytes(base64),
    }));
}

export interface SavePostOptions {
    committer?: Committer;
    /**
     * Defaults to `📝 Update post: <slug> (+n images, -m images)`, the
     * counts covering every asset added or removed in the commit.
     */
    commitMessage?: string;
    /**
     * New images to commit with the post — typically the images inserted
     * while the post was being written (`collectPendingImages` /
     * `encodePendingImages` from `hagaki/pending-images`). Each `imageId`
     * must be a uuid and each body must pass `validateAvifUpload`; the path
     * `<contentPath>/<uuid>/assets/<imageId>.avif` is built here.
     */
    images?: SavePostImage[];
    /** Image uuids whose `assets/<imageId>.avif` this commit removes. */
    removeImageIds?: string[];
    /**
     * Raw extra files to write in the same commit, for anything
     * {@link images} does not cover. Paths must stay inside the post's
     * `assets/` directory unless {@link allowPathsOutsidePost} is set.
     * Their content is not validated.
     */
    files?: CommitFile[];
    /**
     * Raw repository paths to remove in the same commit. Same ownership
     * rule as {@link files}.
     */
    deletePaths?: string[];
    /**
     * Let {@link files} / {@link deletePaths} reach outside
     * `<contentPath>/<uuid>/assets/`. Only for trusted server-side paths —
     * never for paths a client sent.
     */
    allowPathsOutsidePost?: boolean;
    /**
     * Refuse the save when another published post already owns the slug in
     * `slug-index.json` (`hagaki generate` would fail the content build on
     * the duplicate). Needs the client's `content` config. Skipped for
     * drafts, which have no slug-index entry. The CDN cannot see commits
     * that are not deployed yet, so `generate` stays the backstop.
     */
    checkSlug?: boolean;
    /**
     * Blob sha of `index.mdx` the editor loaded (`posts.getForEdit`'s `sha`,
     * then each save's `SaveResult.sha`). When set, the save throws a
     * {@link SaveConflictError} instead of overwriting a newer commit by
     * someone else. Omit it for a new post or to keep last-writer-wins.
     */
    expectedSha?: string;
}

export interface SavePostDeps {
    octokit: Octokit;
    repo: GitHubRepoConfig;
    /** Uuid of the published post owning a slug; needed by `checkSlug`. */
    findSlugOwner?: (slug: string) => Promise<string | null>;
}

export async function savePost(
    deps: SavePostDeps,
    form: PostDetail,
    options?: SavePostOptions,
): Promise<SaveResult> {
    const { octokit, repo } = deps;
    if (!form.uuid) {
        throw new Error(
            "savePost: PostDetail.uuid is required — generate one before saving",
        );
    }
    // Everything below is checked before the first GitHub request, so a
    // rejected save writes nothing.
    assertUuid(form.uuid, "post uuid");
    const postDir = `${trimSlash(repo.contentPath)}/${form.uuid}`;
    const layout = repo.layout ?? DEFAULT_CONTENT_LAYOUT;
    const filePath = `${postDir}/${layout.postFile}`;
    const assetsDir = `${postDir}/${layout.assetsDir}/`;
    // Same normalization as `hagaki generate`, so the stored slug is the
    // slug-index key.
    const slug = toUrlSlug(form.slug);

    const assetFiles: CommitFile[] = [];
    for (const { imageId, content } of options?.images ?? []) {
        assertUuid(imageId, "image id");
        const bytes =
            content instanceof Uint8Array
                ? content
                : new Uint8Array(await content.arrayBuffer());
        // Size + `ftyp` AVIF check — never commit arbitrary bytes.
        validateAvifUpload(bytes);
        assetFiles.push({
            path: `${assetsDir}${imageId}.avif`,
            content: bytes,
        });
    }
    const deletePaths = (options?.removeImageIds ?? []).map((imageId) => {
        assertUuid(imageId, "image id");
        if (options?.images?.some((image) => image.imageId === imageId)) {
            throw new Error(
                `savePost: image id "${imageId}" is both added and removed`,
            );
        }
        return `${assetsDir}${imageId}.avif`;
    });
    const rawFiles = options?.files ?? [];
    const rawDeletePaths = options?.deletePaths ?? [];
    if (!options?.allowPathsOutsidePost) {
        for (const f of rawFiles) assertInside(f.path, assetsDir, "write");
        for (const p of rawDeletePaths) assertInside(p, assetsDir, "delete");
    }
    assetFiles.push(...rawFiles);
    deletePaths.push(...rawDeletePaths);

    if (options?.checkSlug && !form.draft) {
        if (!deps.findSlugOwner) {
            throw new Error("savePost: checkSlug needs the `content` config");
        }
        const owner = await deps.findSlugOwner(slug);
        if (owner && owner !== form.uuid) {
            throw new Error(
                `savePost: slug "${slug}" is already used by ${owner}`,
            );
        }
    }
    const commitMessage =
        options?.commitMessage ??
        defaultCommitMessage(
            safeDecode(slug),
            assetFiles.length,
            new Set(deletePaths).size,
        );

    // Normalized the same way as on read, so the stored list stays clean.
    const editor = parseEditorList(form.editor);
    const content = stringifyFrontmatter(form.body || "", {
        title: form.title,
        slug,
        uuid: form.uuid,
        // Optional fields are omitted, not written as null/empty.
        ...(form.category ? { category: form.category } : {}),
        ...(form.description ? { description: form.description } : {}),
        ...(form.thumbnail ? { thumbnail: form.thumbnail } : {}),
        ...(form.option && Object.keys(form.option).length > 0
            ? { option: form.option }
            : {}),
        ...(form.modified && form.modified.length > 0
            ? { modified: form.modified }
            : {}),
        ...(form.draft ? { draft: true } : {}),
        ...(editor ? { editor } : {}),
        // Unknown keys go last; known keys were filtered out so they win.
        ...parseExtraFrontmatter(form.extra),
    });

    // Assets to add or remove alongside the post can only be expressed as a
    // tree commit; the contents API writes one path at a time.
    if (assetFiles.length > 0 || deletePaths.length > 0) {
        const result = await commitFiles(
            {
                octokit,
                owner: repo.owner,
                repo: repo.repo,
                branch: repo.branch,
            },
            {
                files: [...assetFiles, { path: filePath, content }],
                deletePaths,
                committer: options?.committer,
                commitMessage,
                ...(options?.expectedSha !== undefined && {
                    expected: { path: filePath, sha: options.expectedSha },
                }),
            },
        );
        return {
            commitSha: result.commitSha,
            commitUrl: result.commitUrl,
            path: filePath,
            // index.mdx is the last file passed above.
            sha: result.blobShas.at(-1) ?? "",
        };
    }

    const contentEncoded = bytesToBase64(new TextEncoder().encode(content));

    const expectedSha = options?.expectedSha;
    let fileSha = expectedSha;
    // Without an expected sha, read the current one: last writer wins.
    if (expectedSha === undefined) {
        try {
            const { data: fileData } = await octokit.rest.repos.getContent({
                owner: repo.owner,
                repo: repo.repo,
                path: filePath,
                ref: repo.branch,
            });
            if (!Array.isArray(fileData) && "sha" in fileData && fileData.sha) {
                fileSha = fileData.sha;
            }
        } catch (e) {
            if (
                typeof e === "object" &&
                e !== null &&
                "status" in e &&
                (e as { status?: number }).status !== 404
            ) {
                throw e;
            }
        }
    }

    const committer = options?.committer;
    let commitData: Awaited<
        ReturnType<typeof octokit.rest.repos.createOrUpdateFileContents>
    >["data"];
    try {
        ({ data: commitData } =
            await octokit.rest.repos.createOrUpdateFileContents({
                owner: repo.owner,
                repo: repo.repo,
                path: filePath,
                message: commitMessage,
                content: contentEncoded,
                branch: repo.branch,
                sha: fileSha,
                ...(committer && { committer, author: committer }),
                // A 409 is the conflict answer; Octokit would retry it.
                ...(expectedSha !== undefined && {
                    request: { retries: 0 },
                }),
            }));
    } catch (e) {
        // GitHub answers 409 when `sha` is not the file's current blob.
        if (
            expectedSha !== undefined &&
            (e as { status?: number } | null)?.status === 409
        ) {
            throw new SaveConflictError(filePath, expectedSha, null);
        }
        throw e;
    }

    return {
        commitSha: commitData.commit.sha ?? "",
        commitUrl: commitData.commit.html_url ?? "",
        path: filePath,
        sha: commitData.content?.sha ?? "",
    };
}

function trimSlash(path: string): string {
    return path.replace(/\/$/, "");
}

/**
 * A post only owns its own `assets/` directory: refuse any path outside it,
 * including `..` / `.` / empty segments and directory-like trailing `/`.
 */
function assertInside(path: string, dir: string, action: string): void {
    const segments = path.startsWith(dir)
        ? path.slice(dir.length).split("/")
        : [""];
    if (segments.some((s) => s === "" || s === "." || s === "..")) {
        throw new Error(
            `savePost: refusing to ${action} "${path}" — outside ${dir}`,
        );
    }
}

// gitmoji: 📝 = add/update content.
function defaultCommitMessage(
    slug: string,
    added: number,
    removed: number,
): string {
    const counts: string[] = [];
    if (added > 0) counts.push(`+${added} image${added === 1 ? "" : "s"}`);
    if (removed > 0)
        counts.push(`-${removed} image${removed === 1 ? "" : "s"}`);
    return counts.length === 0
        ? `📝 Update post: ${slug}`
        : `📝 Update post: ${slug} (${counts.join(", ")})`;
}
