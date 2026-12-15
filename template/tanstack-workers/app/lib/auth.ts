import { env } from "cloudflare:workers";
import { getRequest } from "@tanstack/react-start/server";
import { betterAuth } from "better-auth";
import { tanstackStartCookies } from "better-auth/tanstack-start";

// baseURL(= リクエストの origin)ごとに BetterAuth インスタンスをメモ化する。
// 固定の redirect URL を持たないことで、production / preview バージョン /
// ローカル開発のどの origin でもそのまま動く(moripath と同じパターン)。
const authCache = new Map<string, Promise<Auth>>();

async function buildAuth(baseURL: string) {
    // AUTH_SECRET は Worker secret (`.dev.vars` / `cf deploy --secrets-file`)。
    const secret = env.AUTH_SECRET;

    return betterAuth({
        baseURL,
        secret,
        session: {
            cookieCache: {
                enabled: true,
                // DB-less 構成では session の実体がこの暗号化 Cookie に載る。
                // 既定 (300s) のままだと失効時のフォールバック先(メモリ
                // アダプタ)が Workers では isolate ごとに空なので、実効
                // セッション寿命が約 5 分になってしまう。明示的に延ばす。
                // 推奨: 1〜8 時間。長くするほどサインアウト・権限変更の
                // 反映が遅れる点とのトレードオフ。
                maxAge: 60 * 60 * 4,
            },
        },
        // 例として GitHub OAuth App を使う (callback:
        // `<origin>/api/auth/callback/github`)。他のプロバイダに替える
        // 場合は、ここと lib/committer.ts のプロフィール取得を差し替える。
        // GitHub の数値 ID は committer 解決に使い、hagaki の userId になる
        // (session.user.id は DB-less では不安定なので git committer の
        // キーにしない — lib/committer.ts)。
        socialProviders: {
            github: {
                clientId: env.AUTH_GITHUB_CLIENT_ID,
                clientSecret: env.AUTH_GITHUB_CLIENT_SECRET,
            },
        },
        plugins: [
            // Better Auth 公式の TanStack Start 向けクッキープラグイン(最後に置く)
            tanstackStartCookies(),
        ],
    });
}

// プラグイン(tanstackStartCookies)のエンドポイント型を
// 保つため、明示アノテーションではなく buildAuth の推論結果を使う。
type Auth = Awaited<ReturnType<typeof buildAuth>>;

/**
 * 現在のリクエストの origin を baseURL としたメモ化済み BetterAuth
 * インスタンスを返す。リクエストコンテキスト内(サーバー関数・ルート
 * ハンドラー)からのみ呼び出せる。
 */
export function getAuth(): Promise<Auth> {
    const origin = new URL(getRequest().url).origin;
    let auth = authCache.get(origin);
    if (!auth) {
        auth = buildAuth(origin);
        authCache.set(origin, auth);
    }
    return auth;
}

/**
 * `AUTH_GITHUB_ALLOWED_IDS` (GitHub の数値 ID のカンマ区切り) に `id` が
 * 載っているか。GitHub アカウントは誰でも作れるので、編集はこの許可
 * リストで絞る (lib/auth-server.ts)。空なら誰も編集できない。
 */
export function isAllowedEditor(id: string): boolean {
    return (env.AUTH_GITHUB_ALLOWED_IDS ?? "")
        .split(",")
        .some((allowed: string) => allowed.trim() === id);
}
