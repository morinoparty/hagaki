import { HagakiImageConfig } from "@morinoparty/hagaki/react";
import {
    type HagakiAdmonitionProps,
    HagakiMarkdown,
} from "@morinoparty/hagaki/react/mdx";
import { useMemo } from "react";
import { committedImageUrl } from "../lib/post-editor-images";

/**
 * 記事本文 (MDX) の描画。パースと `<Image>` / `:::note` のマッピングは
 * hagaki/react/mdx が持つので、ここでは見た目と画像 URL だけを決める。
 */

const ADMONITION_STYLES: Record<string, string> = {
    note: "border-l-sky-400 bg-sky-50/60",
    tip: "border-l-emerald-400 bg-emerald-50/60",
    info: "border-l-sky-400 bg-sky-50/60",
    caution: "border-l-amber-400 bg-amber-50/60",
    danger: "border-l-red-400 bg-red-50/60",
};

function Admonition({ kind, children }: HagakiAdmonitionProps) {
    return (
        <aside
            data-admonition={kind}
            className={`my-4 rounded-md border border-l-4 px-4 py-2 text-sm ${ADMONITION_STYLES[kind]}`}
        >
            {children}
        </aside>
    );
}

export interface PostBodyProps {
    markdown: string;
    /** 記事 uuid — `<Image>` の URL 解決(articleId)に使う。 */
    articleId: string;
    cdnBaseUrl: string;
    className?: string;
}

export function PostBody(props: PostBodyProps) {
    const { markdown, articleId, cdnBaseUrl, className } = props;
    // <Image /> の imageId (uuid) → コミット済み CDN URL(`<id>.avif`)。
    const urlFor = useMemo(
        () =>
            ({
                articleId: id,
                imageId,
            }: {
                articleId: string;
                imageId: string;
            }) =>
                committedImageUrl(imageId, id, cdnBaseUrl),
        [cdnBaseUrl],
    );
    return (
        <div className={className}>
            <HagakiImageConfig articleId={articleId} urlFor={urlFor}>
                <HagakiMarkdown source={markdown} admonition={Admonition} />
            </HagakiImageConfig>
        </div>
    );
}
