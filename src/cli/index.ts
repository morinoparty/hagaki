import { promises as fs } from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { generateManifests } from "./generate.js";
import { checkOnlyConvert, migrateContent, sharpConvert } from "./migrate.js";

const USAGE = `Usage: hagaki <command>

Commands:
  generate [--content-dir <path>] [--layout <file.json>]
      Generate article.json / slug-index.json / categories.json /
      article/*/info.json for a hagaki content directory (default ./content).
      --layout reads a JSON ContentLayout (e.g. {"postsDir":"posts"}) whose
      names replace the defaults above.

  migrate --from <dir> [--images-dir <dir>] [--image-prefix <prefix>]...
          [--content-dir <path>] [--layout <file.json>] [--dry-run]
      Move flat <dir>/<slug>.md posts to <postsDir>/<uuid>/<postFile>,
      converting images under --image-prefix (default /img/ and ../img/,
      read from --images-dir, default <dir>/../img) to AVIF + blurhash
      <Image /> components. Needs sharp unless --dry-run. Writes nothing
      if any post fails.
`;

async function readLayout(file: string | undefined) {
    // `!== undefined`: an empty `--layout ""` must fail, not fall back.
    const layout =
        file !== undefined
            ? JSON.parse(await fs.readFile(file, "utf-8"))
            : undefined;
    if (
        layout !== undefined &&
        (typeof layout !== "object" || layout === null || Array.isArray(layout))
    ) {
        throw new Error("hagaki: --layout must be a JSON object");
    }
    return layout;
}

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
            await generateManifests(
                path.resolve(process.cwd(), values["content-dir"]),
                await readLayout(values.layout),
            );
            return;
        }
        case "migrate": {
            const { values } = parseArgs({
                args: rest,
                options: {
                    from: { type: "string" },
                    "images-dir": { type: "string" },
                    "image-prefix": { type: "string", multiple: true },
                    "content-dir": { type: "string", default: "./content" },
                    layout: { type: "string" },
                    "dry-run": { type: "boolean", default: false },
                },
            });
            if (!values.from) {
                throw new Error("hagaki migrate: --from <dir> is required");
            }
            const sourceDir = path.resolve(process.cwd(), values.from);
            const dryRun = values["dry-run"];
            await migrateContent({
                sourceDir,
                // An explicit dir is cwd-relative like the others.
                imagesDir: values["images-dir"]
                    ? path.resolve(process.cwd(), values["images-dir"])
                    : path.resolve(sourceDir, "../img"),
                imagePrefixes: values["image-prefix"] ?? ["/img/", "../img/"],
                contentDir: path.resolve(process.cwd(), values["content-dir"]),
                layout: await readLayout(values.layout),
                dryRun,
                convert: dryRun ? checkOnlyConvert : await sharpConvert(),
            });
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
