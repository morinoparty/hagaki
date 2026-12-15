import type { PostDetail } from "@morinoparty/hagaki";
import type { MappedOAuthUser } from "@morinoparty/hagaki/auth/better-auth";

/**
 * The signed-in user a {@link CanEdit} policy decides on: the provider
 * profile mapped by `lib/committer.ts`. `roles` is unset for GitHub; an OIDC
 * provider that returns a `roles` claim from userinfo can fill it in
 * (see the template README).
 */
export interface EditorUser extends MappedOAuthUser {
    roles?: readonly string[];
}

export interface CanEditInput {
    /**
     * The post being opened or saved. On save it is the client-sent post, so
     * a policy that trusts its fields (e.g. `category`) must re-read the
     * committed post itself. Unset for writes not tied to a post
     * (categories).
     */
    post?: PostDetail;
    user: EditorUser;
}

/**
 * Authorization hook for the editor's read-for-edit and save paths
 * (`lib/auth-server.ts` `requireEditor`, configured in `lib/auth.ts`). `false` becomes a 403 JSON
 * response, distinct from the 401 for a missing session.
 */
export type CanEdit = (input: CanEditInput) => boolean | Promise<boolean>;

/**
 * Example policy: allow the users whose provider id is in a comma-separated
 * list (GitHub numeric ids for the template). Ids, not logins, because a
 * GitHub login can be renamed and then claimed by someone else. An empty
 * list lets nobody edit, since any GitHub account can sign in.
 */
export function allowListPolicy(allowedIds: string | undefined): CanEdit {
    const allowed = new Set(
        (allowedIds ?? "")
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean),
    );
    return ({ user }) => allowed.has(user.id);
}
