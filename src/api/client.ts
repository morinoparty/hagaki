import { Octokit } from "octokit";
import type { ImagePathConfig } from "../markdown/images.js";
import {
    type CommitStatus,
    type CommitStatusOptions,
    getCommitStatus,
    getCommitWithChecks,
} from "./commits.js";
import {
    type ContentConfig,
    getPostBySlug as fetchPostBySlug,
    getPostByUuid as fetchPostByUuid,
    findUuidBySlug,
    listCategories,
    listPosts,
    parsePostMarkdown,
    waitForPostOnCdn,
} from "./content.js";
import { type ListDraftsOptions, listDrafts } from "./drafts.js";
import { getPostForEdit, type PostForEdit, type PostRef } from "./edit.js";
import {
    fileExists,
    getBinaryFile,
    getFile,
    getFirstPathCommit,
    getPathDiff,
    listDirectory,
    listFilesRecursive,
    listPathCommits,
    listTreePaths,
    type PathCommit,
    type PathCommitsOptions,
    type RepoEntry,
    type RepoFile,
} from "./files.js";
import { type ContentLayout, resolveContentLayout } from "./layout.js";
import { type PollOptions, pollUntil } from "./poll.js";
import { postImagePaths, type SavePostOptions, savePost } from "./posts.js";
import {
    type CommitFilesInput,
    type CommitFilesResult,
    commitFiles,
} from "./tree-commit.js";
import type {
    ArticleSummary,
    Category,
    CommitWithChecks,
    GetAllPostsOptions,
    PostDetail,
    SaveResult,
} from "./types.js";

export type AuthToken = string | (() => string | Promise<string>);

export interface HagakiConfig {
    github: {
        owner: string;
        repo: string;
        branch?: string;
        /**
         * Repo directory holding the post directories. Defaults to
         * `content/<layout.postsDir>` (`content/article`).
         */
        contentPath?: string;
        auth: AuthToken;
    };
    content?: ContentConfig;
    /**
     * Names inside the content directory, shared with `hagaki generate`,
     * the content worker and `<HagakiImageConfig>`. Unset keys keep the
     * defaults (see {@link ContentLayout}).
     */
    layout?: Partial<ContentLayout>;
    fetch?: typeof fetch;
}

export interface HagakiClient {
    posts: {
        list(options?: GetAllPostsOptions): Promise<ArticleSummary[]>;
        getBySlug(slug: string): Promise<PostDetail | null>;
        getByUuid(uuid: string): Promise<PostDetail | null>;
        /**
         * Read a post from the repository instead of the CDN, so an editor
         * sees commits that have not been deployed yet. Pass `ref` to read an
         * older revision. `created` / `updated` are `null` here — they come
         * from the generated `info.json`, which only the CDN has. `sha` is the
         * blob sha of `index.mdx`, for `posts.save`'s `expectedSha`.
         */
        getFromRepo(
            uuid: string,
            options?: { ref?: string },
        ): Promise<(PostDetail & { sha: string }) | null>;
        /**
         * Everything an editor loader needs: the repository copy of the post
         * with the CDN's `created` / `updated`, or an empty post with a
         * freshly minted uuid when the repository has none. An invalid
         * `uuid` is ignored. See {@link PostForEdit}.
         */
        getForEdit(ref: PostRef): Promise<PostForEdit>;
        /**
         * Whether a published post other than `exceptUuid` owns `slug` in
         * `slug-index.json`. Only deployed, published posts are in the index:
         * drafts and commits not deployed yet are not seen, so
         * `hagaki generate` stays the backstop for duplicates.
         */
        isSlugTaken(
            slug: string,
            options?: { exceptUuid?: string },
        ): Promise<boolean>;
        /** Whether the post's `index.mdx` exists in the repository. */
        existsInRepo(uuid: string): Promise<boolean>;
        /**
         * Uuid of every post in the repository, drafts included, from a
         * single git-tree listing. Diff against the CDN manifest to find
         * posts the CDN doesn't serve (drafts, not-yet-deployed).
         */
        listUuidsInRepo(): Promise<string[]>;
        /**
         * Drafts (`draft: true`) in the repository, sorted by `title`, then
         * `slug`. Reads each post the CDN does not serve with bounded
         * concurrency, and caps the reads when the CDN manifest did not load
         * (see {@link ListDraftsOptions}).
         */
        listDrafts(options?: ListDraftsOptions): Promise<PostDetail[]>;
        /** Every repository path belonging to a post (body + assets). */
        repoPaths(uuid: string): Promise<string[]>;
        /**
         * Commits that touched the post's `index.mdx`, newest first. Pass
         * `page` to read further back than one page (`perPage`, max 100).
         */
        history(
            uuid: string,
            options?: PathCommitsOptions,
        ): Promise<PathCommit[]>;
        /**
         * The oldest commit that touched the post's `index.mdx` — the one
         * that created it — in at most two requests however long the
         * history is. `null` when there is no commit (the post was never
         * saved). Its `userId` is the post's creator, when recoverable.
         */
        firstCommit(uuid: string): Promise<PathCommit | null>;
        /** Unified diff of the post body between two commits. */
        diff(uuid: string, base: string, head: string): Promise<string | null>;
        /**
         * Repository directory and CDN URL prefix of the post's images.
         * Throws when `uuid` is not a uuid.
         */
        imagePaths(uuid: string): ImagePathConfig;
        /**
         * Commit the post, plus its new / removed images, in one commit.
         * Validates every id, image and path first (see
         * {@link SavePostOptions}) and normalizes `slug` with `toUrlSlug`.
         */
        save(post: PostDetail, options?: SavePostOptions): Promise<SaveResult>;
        /**
         * Poll the CDN's `article.json` until it lists `uuid` (a new post's
         * commit is deployed). `false` on timeout. Drafts never appear.
         */
        waitForDeploy(uuid: string, options?: PollOptions): Promise<boolean>;
    };
    categories: { list(): Promise<Category[]> };
    /** Raw repository reads, for anything the CDN doesn't serve. */
    files: {
        get(path: string, ref?: string): Promise<RepoFile | null>;
        /** Raw bytes — for binary files (images) UTF-8 decoding would corrupt. */
        getBinary(path: string, ref?: string): Promise<Uint8Array | null>;
        exists(path: string, ref?: string): Promise<boolean>;
        list(path: string, ref?: string): Promise<RepoEntry[]>;
        listRecursive(path: string, ref?: string): Promise<string[]>;
        /** Oldest commit that touched `path` (see `posts.firstCommit`). */
        firstCommit(path: string): Promise<PathCommit | null>;
    };
    commits: {
        getWithChecks(sha: string): Promise<CommitWithChecks>;
        /** Check runs of a commit, optionally filtered, and their state. */
        status(
            sha: string,
            options?: CommitStatusOptions,
        ): Promise<CommitStatus>;
        /**
         * Refetch `status` until its state leaves `pending`. On timeout it
         * resolves with the last, still pending, status.
         */
        waitForStatus(
            sha: string,
            options?: CommitStatusOptions & PollOptions,
        ): Promise<CommitStatus>;
        commitFiles(input: CommitFilesInput): Promise<CommitFilesResult>;
    };
}

async function resolveAuth(auth: AuthToken): Promise<string> {
    return typeof auth === "function" ? await auth() : auth;
}

export function createHagakiClient(config: HagakiConfig): HagakiClient {
    const branch = config.github.branch ?? "main";
    const layout = resolveContentLayout(config.layout);
    const contentPath = (
        config.github.contentPath ?? `content/${layout.postsDir}`
    ).replace(/\/$/, "");
    const fetchImpl: typeof fetch =
        config.fetch ?? globalThis.fetch.bind(globalThis);

    async function getOctokit(): Promise<Octokit> {
        const token = await resolveAuth(config.github.auth);
        return new Octokit({ auth: token });
    }

    /** Repository path of a post's body. */
    function postPath(uuid: string): string {
        return `${contentPath}/${uuid}/${layout.postFile}`;
    }

    async function filesDeps() {
        return {
            octokit: await getOctokit(),
            owner: config.github.owner,
            repo: config.github.repo,
            branch,
        };
    }

    async function commitsDeps() {
        return {
            octokit: await getOctokit(),
            owner: config.github.owner,
            repo: config.github.repo,
        };
    }

    function requireContent(): ContentConfig {
        if (!config.content) {
            throw new Error(
                "hagaki: `content` config is required for content fetching",
            );
        }
        return config.content;
    }

    async function getFromRepo(
        uuid: string,
        options?: { ref?: string },
    ): Promise<(PostDetail & { sha: string }) | null> {
        const file = await getFile(
            await filesDeps(),
            postPath(uuid),
            options?.ref,
        );
        return file
            ? { ...parsePostMarkdown(file.text, uuid), sha: file.sha }
            : null;
    }

    async function listUuidsInRepo(): Promise<string[]> {
        const prefix = `${contentPath}/`;
        const paths = await listTreePaths(await filesDeps());
        const uuids: string[] = [];
        for (const p of paths) {
            if (!p.startsWith(prefix)) continue;
            const [dir, file, ...deeper] = p.slice(prefix.length).split("/");
            if (dir && file === layout.postFile && deeper.length === 0) {
                uuids.push(dir);
            }
        }
        return uuids;
    }

    return {
        posts: {
            async list(options) {
                return listPosts(
                    { config: requireContent(), fetchImpl, layout },
                    options,
                );
            },
            async getBySlug(slug) {
                return fetchPostBySlug(
                    { config: requireContent(), fetchImpl, layout },
                    slug,
                );
            },
            async getByUuid(uuid) {
                return fetchPostByUuid(
                    { config: requireContent(), fetchImpl, layout },
                    uuid,
                );
            },
            getFromRepo,
            async getForEdit(ref) {
                return getPostForEdit(
                    {
                        content: {
                            config: requireContent(),
                            fetchImpl,
                            layout,
                        },
                        files: await filesDeps(),
                        contentPath,
                    },
                    ref,
                );
            },
            async isSlugTaken(slug, options) {
                const owner = await findUuidBySlug(
                    { config: requireContent(), fetchImpl, layout },
                    slug,
                );
                return (
                    owner !== null &&
                    owner !== options?.exceptUuid?.toLowerCase()
                );
            },
            async existsInRepo(uuid) {
                return fileExists(await filesDeps(), postPath(uuid));
            },
            listUuidsInRepo,
            async listDrafts(options) {
                return listDrafts(
                    {
                        listUuids: listUuidsInRepo,
                        getPost: (uuid) => getFromRepo(uuid),
                    },
                    options,
                );
            },
            async repoPaths(uuid) {
                return listFilesRecursive(
                    await filesDeps(),
                    `${contentPath}/${uuid}`,
                );
            },
            async history(uuid, options) {
                return listPathCommits(
                    await filesDeps(),
                    postPath(uuid),
                    options,
                );
            },
            async firstCommit(uuid) {
                return getFirstPathCommit(await filesDeps(), postPath(uuid));
            },
            async diff(uuid, base, head) {
                return getPathDiff(
                    await filesDeps(),
                    postPath(uuid),
                    base,
                    head,
                );
            },
            imagePaths(uuid) {
                return postImagePaths(contentPath, uuid, layout);
            },
            async save(post, options) {
                const octokit = await getOctokit();
                return savePost(
                    {
                        octokit,
                        repo: {
                            owner: config.github.owner,
                            repo: config.github.repo,
                            branch,
                            contentPath,
                            layout,
                        },
                        findSlugOwner: async (slug) =>
                            findUuidBySlug(
                                { config: requireContent(), fetchImpl, layout },
                                slug,
                            ),
                    },
                    post,
                    options,
                );
            },
            async waitForDeploy(uuid, options) {
                return waitForPostOnCdn(
                    { config: requireContent(), fetchImpl },
                    uuid,
                    options,
                );
            },
        },
        categories: {
            async list() {
                return listCategories({
                    config: requireContent(),
                    fetchImpl,
                    layout,
                });
            },
        },
        files: {
            async get(path, ref) {
                return getFile(await filesDeps(), path, ref);
            },
            async getBinary(path, ref) {
                return getBinaryFile(await filesDeps(), path, ref);
            },
            async exists(path, ref) {
                return fileExists(await filesDeps(), path, ref);
            },
            async list(path, ref) {
                return listDirectory(await filesDeps(), path, ref);
            },
            async listRecursive(path, ref) {
                return listFilesRecursive(await filesDeps(), path, ref);
            },
            async firstCommit(path) {
                return getFirstPathCommit(await filesDeps(), path);
            },
        },
        commits: {
            async getWithChecks(sha) {
                const octokit = await getOctokit();
                return getCommitWithChecks(
                    {
                        octokit,
                        owner: config.github.owner,
                        repo: config.github.repo,
                    },
                    sha,
                );
            },
            async status(sha, options) {
                return getCommitStatus(await commitsDeps(), sha, options);
            },
            async waitForStatus(sha, options) {
                const deps = await commitsDeps();
                return pollUntil(
                    () => getCommitStatus(deps, sha, options),
                    (s) => s.state !== "pending",
                    options,
                );
            },
            async commitFiles(input) {
                const octokit = await getOctokit();
                return commitFiles(
                    {
                        octokit,
                        owner: config.github.owner,
                        repo: config.github.repo,
                        branch,
                    },
                    input,
                );
            },
        },
    };
}
