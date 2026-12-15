import type { PostDetail } from "@morinoparty/hagaki";
import { getRequest } from "@tanstack/react-start/server";
import { canEdit, getAuth } from "./auth";
import type { CanEditInput, EditorUser } from "./can-edit";
import { resolveGitHubUser } from "./committer";

function jsonError(status: number, error: string, message: string) {
    return new Response(JSON.stringify({ error, message }), {
        status,
        headers: { "content-type": "application/json" },
    });
}

/**
 * エンドポイント単位のセッション検証。
 *
 * TanStack Start の createServerFn は独立した RPC エンドポイントとして
 * 直接叩けるため、レイアウトの beforeLoad(moripath の `_signed_in`
 * パターン)ではサーバー関数は守れない。書き込み系・編集系のサーバー
 * 関数は必ずハンドラ冒頭でこれを呼び、続けて {@link requireEditor} で
 * 権限を確かめること。
 *
 * 未認証は 401 JSON を返す(ページ遷移前提の redirect にはしない —
 * fetch 呼び出し元がハンドリングする)。
 */
export async function requireSession() {
    const auth = await getAuth();
    const session = await auth.api.getSession({
        headers: getRequest().headers,
    });
    if (!session) {
        throw jsonError(
            401,
            "unauthorized",
            "サインインが必要です (/auth/sign-in)",
        );
    }
    return session;
}

/**
 * サインイン中のユーザーを解決し、記事を指定せずに {@link canEdit} で
 * 編集者かどうかを確かめる。できなければ 403 JSON を返す (401 の認証切れ
 * と区別する)。{@link requireSession} の後、リポジトリを読む前に呼ぶ
 * (拒否されるユーザーにアプリのトークンで GitHub を読ませないため)。
 * 記事ごとの判定は、続けて {@link requirePostEditor} で行う。
 */
export async function requireEditor(): Promise<EditorUser> {
    const user = await resolveGitHubUser();
    await assertCanEdit({ user });
    return user;
}

/**
 * {@link requireEditor} が返したユーザーが `post` を編集できるかを
 * 確かめる。`post` はリポジトリから読んだ記事 (信用できる値) を渡す。
 */
export async function requirePostEditor(
    user: EditorUser,
    post: PostDetail,
): Promise<void> {
    await assertCanEdit({ post, user });
}

async function assertCanEdit(input: CanEditInput): Promise<void> {
    if (!(await canEdit(input))) {
        throw jsonError(
            403,
            "forbidden",
            "このアカウントには編集権限がありません",
        );
    }
}
