// Builds the distributable CLI package: compiled JavaScript with the same layout
// as the checkout, plus the dashboard export. Node cannot run TypeScript from
// node_modules, so the source tree is never published directly.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const build = join(root, "build");
const stage = join(build, "package");
const dashboard = join(root, "dashboard");
const run = (command, args, cwd = root, stdio = "inherit") =>
  execFileSync(command, args, { cwd, stdio, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const pnpm = (args, stdio) => run("corepack", ["pnpm@9.15.9", ...args], dashboard, stdio);

rmSync(build, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

pnpm(["build"]);
if (!existsSync(join(dashboard, "out", "index.html"))) throw new Error("Dashboard export is missing.");
run(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json", "--outDir", stage]);

for (const path of ["runtime/run-worker.sh", "runtime/container", "workflow", ".dockerignore",
  "docs/architecture.md", "docs/dashboard.md", "docs/execution.md", "docs/guarantees.md", "docs/implementation-plan.md",
  "dashboard/out", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "README.md", "SECURITY.md", "CHANGELOG.md"]) {
  cpSync(join(root, path), join(stage, path), { recursive: true });
}

mkdirSync(join(stage, "bin"));
const bin = readFileSync(join(root, "bin", "force"), "utf8").replace("../src/cli/index.ts", "../src/cli/index.js");
writeFileSync(join(stage, "bin", "force"), bin);
chmodSync(join(stage, "bin", "force"), 0o755);

// Licences of everything that can end up inside the compiled dashboard.
const listed = JSON.parse(pnpm(["licenses", "list", "--prod", "--json"], "pipe"));
const notices = Object.entries(listed).flatMap(([license, packages]) => packages.flatMap((pkg) =>
  (pkg.paths ?? []).slice(0, 1).map((path) => {
    const file = readdirSync(path).find((name) => /^(licen[sc]e|copying)/i.test(name));
    return `## ${pkg.name} ${(pkg.versions ?? []).join(", ")} (${license})\n\n` +
      (file ? readFileSync(join(path, file), "utf8").trim() : "No licence file in the package; see its metadata.") + "\n";
  }))).sort();
writeFileSync(join(stage, "dashboard", "THIRD_PARTY_LICENSES.txt"), notices.join("\n"));

const source = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { name, version, description, license, type, engines } = source;
writeFileSync(join(stage, "package.json"), JSON.stringify(
  // "private" stays until a registry name is chosen; it blocks an accidental publish.
  { name, version, description, private: true, license, type, engines, bin: { force: "bin/force" } }, null, 2) + "\n");

run("npm", ["pack", "--pack-destination", build], stage);
