import type { WikiPostDetail } from "@morinoparty/hagaki";
import { parseExtraFrontmatter, toUrlSlug } from "@morinoparty/hagaki";
import { v4 as uuidv4 } from "uuid";

/**
 * A brand-new post gets its uuid minted up front (in the loader) rather than
 * at save time. `knownUuid` lets a reload reuse the uuid carried in the URL
 * (`?uuid=`) so saving twice — once before the CDN manifest catches up — still
 * targets the same `content/article/<uuid>/index.mdx` instead of creating a
 * duplicate directory for the same slug.
 */
export function emptyPost(slug: string, knownUuid?: string): WikiPostDetail {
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

export function postFrontmatter(post: WikiPostDetail) {
    return {
        title: post.title,
        slug: post.slug,
        uuid: post.uuid,
        // The editor's category field is free-text; pin it to a slug so it
        // always matches a `content/categories/<slug>.json` entry.
        category: post.category ? toUrlSlug(post.category) : "",
        description: post.description,
        // Optional fields are omitted from the frontmatter, not written
        // as null/empty.
        ...(post.thumbnail ? { thumbnail: post.thumbnail } : {}),
        ...(post.modified && post.modified.length > 0
            ? { modified: post.modified }
            : {}),
        ...(post.draft ? { draft: true } : {}),
        // Keep the editor list on save; dropping it here would silently
        // clear it from the frontmatter.
        ...(post.editor && post.editor.length > 0
            ? { editor: post.editor }
            : {}),
        // Keep the category option values on save, matching savePost;
        // dropping them here would silently clear them from the frontmatter.
        ...(post.option && Object.keys(post.option).length > 0
            ? { option: post.option }
            : {}),
        // Keep frontmatter keys hagaki has no field for, after the known
        // ones (known keys are filtered out, so they win), matching savePost.
        ...parseExtraFrontmatter(post.extra),
    };
}
