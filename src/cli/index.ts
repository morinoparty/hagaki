import { promises as fs } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { generateManifests } from "./generate.js";

const USAGE = `Usage: hagaki <command>

Commands:
  generate [--content-dir <path>] [--layout <file.json>]
      Generate article.json / slug-index.json / categories.json /
      article/*/info.json for a hagaki content directory (default ./content).
      --layout reads a JSON ContentLayout (e.g. {"postsDir":"posts"}) whose
      names replace the defaults above.
`;

async function main() {
    const [command, ...rest] = process.argv.slice(2);
    switch (command) {
        case "generate": {
            const { values } = parseArgs({
                args: rest,
                options: {
                    "content-dir": { type: "string", default: "./content" },
                    layout: { type: "string" },
                },
            });
            // `!== undefined`: an empty `--layout ""` must fail, not fall back.
            const layout =
                values.layout !== undefined
                    ? JSON.parse(await fs.readFile(values.layout, "utf-8"))
                    : undefined;
            if (
                layout !== undefined &&
                (typeof layout !== "object" ||
                    layout === null ||
                    Array.isArray(layout))
            ) {
                throw new Error("hagaki: --layout must be a JSON object");
            }
            await generateManifests(
                path.resolve(process.cwd(), values["content-dir"]),
                layout,
            );
            return;
        }
        case undefined:
        case "help":
        case "--help":
        case "-h":
            process.stdout.write(USAGE);
            return;
        default:
            process.stderr.write(`hagaki: unknown command "${command}"\n\n`);
            process.stderr.write(USAGE);
            process.exit(2);
    }
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
