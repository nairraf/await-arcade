import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import { arcadeAliases } from "../../vite.aliases"

const isDev = process.env.ARCADE_DEV === "1"
const root = fileURLToPath(new URL(".", import.meta.url))
const guiOutDir = join(root, isDev ? ".dev/gui" : "gui")
const htmlLimit = 1.8 * 1024 * 1024
const title = isDev ? "Await Arcade (Dev)" : "Await Arcade"

export default defineConfig({
  root,
  define: {
    __ARCADE_DEV__: JSON.stringify(isDev),
  },
  resolve: {
    alias: arcadeAliases,
  },
  plugins: [
    {
      name: "await-arcade-embed-html",
      writeBundle(_options, bundle) {
        const items = Object.values(bundle)
        const chunks = items.filter((item) => item.type === "chunk")
        const assets = items.filter((item) => item.type !== "chunk")

        if (chunks.length !== 1 || typeof chunks[0]?.code !== "string") {
          throw new Error(`Embed build: expected one JavaScript chunk, found ${chunks.length}`)
        }
        if (assets.length > 0) {
          throw new Error(`Embed build: expected no separate assets, found ${assets.length}`)
        }

        const script = chunks[0].code.replace(/<\/script/gi, "<\\/script")
        if (/<\/script/i.test(script)) {
          throw new Error("Embed build: raw </script> survived escaping")
        }

        const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <link rel="icon" href="data:," />
    <title>${title}</title>
    <style>
      html,
      body,
      #arcade {
        height: 100%;
        margin: 0;
      }

      body {
        background: transparent;
        overflow: hidden;
      }
    </style>
  </head>
  <body>
    <div id="arcade"></div>
    <script>${script}</script>
  </body>
</html>
`

        if (/<script\b[^>]*\bsrc\s*=/i.test(html)) {
          throw new Error("Embed build: external <script src> is not allowed")
        }
        const closingScripts = html.match(/<\/script>/gi) ?? []
        if (closingScripts.length !== 1) {
          throw new Error(`Embed build: expected one closing script tag, found ${closingScripts.length}`)
        }
        const byteLength = Buffer.byteLength(html, "utf8")
        if (byteLength >= htmlLimit) {
          throw new Error(`Embed build: HTML is ${byteLength} bytes, limit is ${htmlLimit}`)
        }

        mkdirSync(guiOutDir, { recursive: true })
        writeFileSync(join(guiOutDir, "embed-html.js"), `module.exports = ${JSON.stringify(html)};\n`)
        rmSync(join(guiOutDir, "embed.js"), { force: true })
        console.log(`Embed HTML written to ${join(guiOutDir, "embed-html.js")} (${byteLength} bytes)`)
      },
    },
  ],
  build: {
    target: "es2021",
    minify: true,
    outDir: guiOutDir,
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL("./src/embed/main.ts", import.meta.url)),
      formats: ["iife"],
      name: "AwaitArcadeEmbed",
      fileName: () => "embed.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
})
