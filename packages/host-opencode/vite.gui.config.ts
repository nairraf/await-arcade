import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const isDev = process.env.ARCADE_DEV === "1"
const root = fileURLToPath(new URL(".", import.meta.url))
const guiOutDir = join(root, isDev ? ".dev/gui" : "gui")
const staleLegacy = join(root, isDev ? ".dev/gui-experimental.cjs" : "gui-experimental.cjs")
const MAX_FILE_BYTES = 2 * 1024 * 1024

function readPackageVersion(): string {
  const pkg = JSON.parse(readFileSync(join(root, "../../package.json"), "utf8")) as { version?: unknown }
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error("GUI build: root package.json has no valid semver version")
  }
  return pkg.version
}

export default defineConfig({
  root,
  define: {
    __ARCADE_DEV__: JSON.stringify(isDev),
  },
  plugins: [
    {
      name: "await-arcade-gui-manifest",
      closeBundle() {
        const version = readPackageVersion()
        const pluginId = isDev ? "await-arcade-dev" : "await-arcade"
        const displayName = isDev ? "Await Arcade (Dev)" : "Await Arcade"
        const description = isDev
          ? "A tiny deterministic arcade for the wait (dev build)."
          : "A tiny deterministic arcade for the wait."

        mkdirSync(guiOutDir, { recursive: true })
        writeFileSync(
          join(guiOutDir, "plugin.toml"),
          [
            `id = "${pluginId}"`,
            `name = "${displayName}"`,
            `version = "${version}"`,
            'contract = "1.22"',
            'entry = "init.js"',
            `description = "${description}"`,
            'homepage = "https://awaitarcade.com"',
            'license = "MIT"',
            'capabilities = ["embeds", "server-rpc"]',
            "",
            "[[stores]]",
            'name = "storage"',
            'scope = "global"',
            "",
          ].join("\n"),
        )

        rmSync(staleLegacy, { force: true })

        const files = readdirSync(guiOutDir).sort()
        for (const file of files) {
          const path = join(guiOutDir, file)
          const stat = lstatSync(path)
          if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new Error(`GUI build: ${file} must be a regular file inside gui/`)
          }
          if (stat.size >= MAX_FILE_BYTES) {
            throw new Error(`GUI build: ${file} is ${stat.size} bytes, limit is ${MAX_FILE_BYTES}`)
          }
        }

        for (const required of ["init.js", "embed-html.js", "plugin.toml"]) {
          if (!files.includes(required)) {
            throw new Error(`GUI build: missing ${required} in ${guiOutDir}`)
          }
        }

        const initJs = readFileSync(join(guiOutDir, "init.js"), "utf8")
        if (!initJs.includes("module.exports =")) {
          throw new Error("GUI build: init.js must export via module.exports =")
        }
        if (!initJs.includes('require("@opencode/plugin")')) {
          throw new Error('GUI build: init.js must require("@opencode/plugin")')
        }
        if (!initJs.includes('require("./embed-html.js")')) {
          throw new Error('GUI build: init.js must require("./embed-html.js")')
        }
        if (/(^|\n)\s*(?:import|export)\s/.test(initJs)) {
          throw new Error("GUI build: init.js must not contain ESM import/export syntax")
        }
        console.log(`GUI plugin written to ${guiOutDir} (${files.join(", ")})`)
      },
    },
  ],
  build: {
    target: "es2021",
    minify: false,
    outDir: guiOutDir,
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL("./src/gui/init.ts", import.meta.url)),
      formats: ["cjs"],
      fileName: () => "init.js",
    },
    rollupOptions: {
      external: ["@opencode/plugin", "@opencode/ui", "./embed-html.js"],
      output: {
        exports: "default",
        interop: "default",
        inlineDynamicImports: true,
      },
    },
  },
})
