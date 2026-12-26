import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, "..")
const packageVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const version = process.env.RELEASE_VERSION || packageVersion
const requestedName = process.env.RELEASE_NAME
const releaseNames = {
  "0.3.3": "await-arcade-beta-3-patch-3",
  "0.3.2": "await-arcade-beta-3-patch-2",
  "0.3.1": "await-arcade-beta-3-patch-1",
  "0.3.0": "await-arcade-beta-3",
  "0.2.0": "await-arcade-beta-2",
}
const releaseName =
  requestedName && requestedName.length > 0
    ? requestedName
    : (releaseNames[version] ?? `await-arcade-${version}`)
const releaseRoot = resolve(root, "dist-release")
const out = resolve(releaseRoot, releaseName)

if (
  typeof version !== "string" ||
  /[\r\n]/.test(version) ||
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
) {
  throw new Error(`invalid release version (RELEASE_VERSION or root package.json): ${String(version)}`)
}
if (
  typeof releaseName !== "string" ||
  /[\r\n]/.test(releaseName) ||
  !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(releaseName) ||
  basename(out) !== releaseName ||
  dirname(out) !== releaseRoot
) {
  throw new Error(`invalid RELEASE_NAME: ${String(releaseName)}`)
}
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `release_name=${releaseName}\n`)
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm"

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: root, stdio: "inherit", ...options })
}

function copy(source, target) {
  if (!existsSync(source)) throw new Error(`missing release input: ${source}`)
  mkdirSync(dirname(target), { recursive: true })
  cpSync(source, target, { recursive: true, force: true })
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

run(npm, ["run", "build:hosts"])

const opencode = join(out, "opencode")
mkdirSync(opencode, { recursive: true })
copy(join(root, "packages/host-opencode/dist/server.js"), join(opencode, "server.js"))
copy(join(root, "packages/host-opencode/gui"), join(opencode, "gui"))
for (const file of ["plugin.toml", "init.js", "embed-html.js"]) {
  const path = join(opencode, "gui", file)
  if (!existsSync(path)) throw new Error(`missing release input: packages/host-opencode/gui/${file}`)
}
const pluginTomlPath = join(opencode, "gui", "plugin.toml")
const pluginToml = readFileSync(pluginTomlPath, "utf8")
if (!/^version = ".*"$/m.test(pluginToml)) {
  throw new Error("release input has no version line: packages/host-opencode/gui/plugin.toml")
}
writeFileSync(pluginTomlPath, pluginToml.replace(/^version = ".*"$/m, `version = "${version}"`))
writeFileSync(
  join(opencode, "package.json"),
  `${JSON.stringify(
    {
      name: "await-arcade-opencode",
      version,
      type: "module",
      description: "Await Arcade for OpenCode Desktop — a tiny deterministic arcade for the wait.",
      license: "MIT",
      homepage: "https://awaitarcade.com",
      repository: {
        type: "git",
        url: "git+https://github.com/nairraf/await-arcade.git",
        directory: "packages/host-opencode",
      },
      bugs: {
        url: "https://github.com/nairraf/await-arcade/issues",
      },
      keywords: [
        "opencode",
        "opencode-plugin",
        "opencode-desktop",
        "psychoscript",
        "arcade",
        "games",
      ],
      exports: {
        ".": "./server.js",
        "./gui-experimental": "./gui/plugin.toml",
      },
      files: ["server.js", "gui", "README.md", "LICENSE"],
      publishConfig: {
        access: "public",
      },
    },
    null,
    2,
  )}\n`,
)
copy(join(root, "packages/host-opencode/README.md"), join(opencode, "README.md"))
copy(join(root, "LICENSE"), join(opencode, "LICENSE"))

const [packed] = JSON.parse(
  execFileSync(npm, ["pack", "--dry-run", "--json"], {
    cwd: opencode,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }),
)
const packedFiles = new Set((packed?.files ?? []).map((entry) => entry.path.replaceAll("\\", "/")))
const expectedNpmFiles = [
  "LICENSE",
  "README.md",
  "gui/embed-html.js",
  "gui/init.js",
  "gui/plugin.toml",
  "package.json",
  "server.js",
]
for (const required of expectedNpmFiles) {
  if (!packedFiles.has(required)) throw new Error(`npm package is missing: ${required}`)
}
const unexpectedNpmFiles = [...packedFiles].filter((file) => !expectedNpmFiles.includes(file))
if (unexpectedNpmFiles.length > 0) {
  throw new Error(`npm package contains unexpected files: ${unexpectedNpmFiles.join(", ")}`)
}

const antigravity = join(out, "antigravity")
mkdirSync(antigravity, { recursive: true })
copy(join(root, "packages/host-antigravity/dist-server/server.mjs"), join(antigravity, "server.mjs"))
copy(join(root, "packages/host-antigravity/attention-hook.mjs"), join(antigravity, "attention-hook.mjs"))
copy(join(root, "packages/host-antigravity/index.html"), join(antigravity, "index.html"))
writeFileSync(
  join(antigravity, "sidecar.json.example"),
  `${JSON.stringify(
    {
      command: "node",
      args: ["server.mjs"],
      restart_policy: "always",
      display_name: "Await Arcade",
      description: "A tiny arcade for the wait.",
      has_web_ui: true,
      ui_config: {
        display_name: "Await Arcade",
        views: [
          {
            title: "Await Arcade",
            path: "/",
            entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE",
          },
        ],
      },
    },
    null,
    2,
  )}\n`,
)

copy(join(root, "scripts/install-release.mjs"), join(out, "install.mjs"))
copy(join(root, "README.md"), join(out, "README.md"))
copy(join(root, "LICENSE"), join(out, "LICENSE"))
writeFileSync(join(out, "VERSION"), `${version}\n`)

function walk(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(path))
    else if (entry.isFile()) files.push(path)
  }
  return files.sort()
}

const sums = walk(out)
  .filter((path) => !path.endsWith("SHA256SUMS"))
  .map((path) => {
    const hash = createHash("sha256").update(readFileSync(path)).digest("hex")
    return `${hash}  ${relative(out, path).split("\\").join("/")}`
  })
  .join("\n")
writeFileSync(join(out, "SHA256SUMS"), `${sums}\n`)

const tarball = join(releaseRoot, `${releaseName}.tar.gz`)
rmSync(tarball, { force: true })
rmSync(`${tarball}.sha256`, { force: true })
run("tar", ["-czf", tarball, "-C", releaseRoot, "--", releaseName])
const tarballHash = createHash("sha256").update(readFileSync(tarball)).digest("hex")
writeFileSync(`${tarball}.sha256`, `${tarballHash}  ${releaseName}.tar.gz\n`)

const size = statSync(tarball).size
console.log(`release ${version}`)
console.log(`${out}`)
console.log(`${tarball} (${(size / 1024 / 1024).toFixed(1)} MB)`)
console.log(`${tarball}.sha256`)
