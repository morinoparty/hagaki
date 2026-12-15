import type { Committer } from "@morinoparty/hagaki";
import {
    committerFromBetterAuth,
    type MappedOAuthUser,
    mapOAuthProfile,
    type OAuthProfile,
} from "@morinoparty/hagaki/auth/better-auth";
import { getRequest } from "@tanstack/react-start/server";
import { getAuth } from "./auth";

/**
 * git Committer の解決。
 *
 * DB-less 構成の better-auth では `session.user.id` は内部生成 ID で、
 * isolate が変わるたびに別ユーザー扱いになる。そのため Committer の
 * キーには使わず、プロバイダのプロフィールから得た安定した ID を使う。
 * このテンプレートの例 (GitHub) では数値の `id` と `login` で、`id` が
 * そのまま hagaki のユーザー ID (履歴の `userId`、frontmatter の `editor`)
 * になる:
 *
 *   getAccessToken()
 *     → GET https://api.github.com/user (Bearer)
 *     → mapOAuthProfile(profile, { idClaims: ["id"], nameClaims: ["login"] })
 *     → committer "<login> (<id>)" <<id>+<login>@users.noreply.github.com>
 *
 * プロバイダを替える場合は lib/auth.ts の設定と、ここの PROFILE_URL /
 * mapOAuthProfile のクレーム名を差し替える。
 */

const PROFILE_URL = "https://api.github.com/user";

// プロフィール fetch の結果キャッシュ(isolate ローカル)。アクセス
// トークンをキーにすることで、同一セッションからの連続保存で毎回
// fetch が走るのを避ける。
const profileCache = new Map<
    string,
    { user: MappedOAuthUser; expiresAt: number }
>();
const PROFILE_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * `user` (lib/auth-server.ts の `requireEditor` が解決したユーザー) の
 * git Committer。
 */
export function resolveCommitter(user: MappedOAuthUser): Committer {
    // プロバイダの ID を session.user.id の代わりに渡す。committer 名は
    // "<name> (<id>)" になり、hagaki が履歴から userId として読み戻す。
    const committer = committerFromBetterAuth(
        { user: { id: user.id, name: user.name } },
        {
            defaultEmail: `${user.id}+${user.name}@users.noreply.github.com`,
        },
    );
    if (!committer) {
        throw new Error("committer: could not build committer from profile");
    }
    return committer;
}

/**
 * サインイン中の GitHub ユーザー (`id` / `login`)。lib/auth-server.ts の
 * `requireEditor` が解決し、権限の判定と Committer に使う。
 */
export async function resolveGitHubUser(): Promise<MappedOAuthUser> {
    const auth = await getAuth();
    const tokenResult = await auth.api.getAccessToken({
        // DB-less: the linked account lives in the account cookie.
        body: { useAccountCookie: true },
        headers: getRequest().headers,
    });
    const accessToken = tokenResult.accessToken;
    if (!accessToken) {
        throw new Error("committer: OAuth access token unavailable");
    }

    return fetchUser(accessToken);
}

async function fetchUser(accessToken: string): Promise<MappedOAuthUser> {
    const now = Date.now();
    const cached = profileCache.get(accessToken);
    if (cached && cached.expiresAt > now) return cached.user;

    const response = await fetch(PROFILE_URL, {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/vnd.github+json",
            // The GitHub API rejects requests without a User-Agent.
            "User-Agent": "hagaki-template",
        },
    });
    if (!response.ok) {
        throw new Error(`committer: profile fetch failed (${response.status})`);
    }
    const user = mapOAuthProfile((await response.json()) as OAuthProfile, {
        idClaims: ["id"],
        nameClaims: ["login"],
    });
    if (!user.id || !user.name) {
        throw new Error("committer: profile is missing id / login");
    }

    for (const [key, value] of profileCache) {
        if (value.expiresAt <= now) profileCache.delete(key);
    }
    profileCache.set(accessToken, {
        user,
        expiresAt: now + PROFILE_CACHE_TTL_MS,
    });
    return user;
}
