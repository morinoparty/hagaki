import { describe, expect, it } from "vite-plus/test";
import { allowListPolicy } from "./can-edit";

describe("allowListPolicy", () => {
    const user = { id: "583231", name: "octocat" };

    it("allows a listed id, ignoring spaces", () => {
        expect(allowListPolicy("1, 583231")({ user })).toBe(true);
    });

    it("denies ids that are not listed, and logins", () => {
        expect(allowListPolicy("1,octocat")({ user })).toBe(false);
    });

    it("denies everyone when the list is empty or unset", () => {
        expect(allowListPolicy("")({ user })).toBe(false);
        expect(allowListPolicy(undefined)({ user })).toBe(false);
        expect(allowListPolicy(" , ")({ user: { id: "" } })).toBe(false);
    });
});
