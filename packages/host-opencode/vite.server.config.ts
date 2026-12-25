import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

const external = [...builtinModules, ...builtinModules.map((name) => `node:${name}`)]
const isDev = process.env.ARCADE_DEV === "1"
const outDir = isDev ? ".dev" : "dist"
const rootVersion = (() => {
  if (!isDev) return ""
  const pkg = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
  ) as { version?: unknown }
  if (typeof pkg.version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
    throw new Error("Server build: root package.json has no valid semver version")
  }
  return pkg.version
})()

export default defineConfig({
  define: {
    __ARCADE_DEV__: JSON.stringify(isDev),
  },
  plugins: isDev
    ? [
        {
          name: "dev-package-manifest",
          closeBundle() {
            const dir = fileURLToPath(new URL(outDir, import.meta.url))
            mkdirSync(dir, { recursive: true })
            writeFileSync(
              join(dir, "package.json"),
              `${JSON.stringify(
                {
                  name: "await-arcade-opencode-dev",
                  version: rootVersion,
                  private: true,
                  type: "module",
                  exports: {
                    ".": "./server.js",
                    "./gui-experimental": "./gui/plugin.toml",
                  },
                  files: ["server.js", "gui"],
                },
                null,
                2,
              )}\n`,
            )
          },
        },
      ]
    : [],
  build: {
    lib: {
      entry: "server.js",
      formats: ["es"],
      fileName: () => "server.js",
    },
    outDir,
    emptyOutDir: !isDev,
    target: "node20",
    minify: false,
    rollupOptions: { external },
  },
})
