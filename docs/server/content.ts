import { icons as lucide } from "@iconify-json/lucide";
import { defineContent } from "@vite-hub/content";
import fs from "comark-content/sources/fs";
import comarkUi from "comark-ui/html";
import { createLazyHighlighter } from "comark-ui/shiki";
import { useRuntimeConfig } from "nuxt/server";

// The site renders the way comark-ui's docs (github.com/onmax/comark-ui/tree/main/docs) do: each Markdown file in
// docs/pages/ goes through comark with the comark-ui preset. Lucide's icons come from the installed set, so a slow
// Iconify API can't fail the build. The site's own links stay plain, without chips. Shiki knows only the languages
// the pages use, and diff for the import swaps.
export const preset = comarkUi({
  typeset: false,
  chips: false,
  icon: { collections: { lucide } },
  github: { references: { repo: "onmax/tiny" } },
  shiki: createLazyHighlighter({
    languages: {
      diff: () => import("shiki/langs/diff.mjs"),
      javascript: () => import("shiki/langs/javascript.mjs"),
      jsonc: () => import("shiki/langs/jsonc.mjs"),
      shellscript: () => import("shiki/langs/shellscript.mjs"),
      typescript: () => import("shiki/langs/typescript.mjs"),
      yaml: () => import("shiki/langs/yaml.mjs"),
    },
    aliases: { js: "javascript", sh: "shellscript", ts: "typescript" },
    themes: {
      light: () => import("shiki/themes/github-light-high-contrast.mjs"),
      dark: () => import("shiki/themes/github-dark-default.mjs"),
    },
  }),
});

// docs/pages/<slug>.md is the page at /<slug>/, and docs/pages/index.md the home page. `preset: false` keeps Content's
// own Comark UI preset out, so only the preset's plugins parse the pages. A page that fails to parse fails the build
// instead of prerendering empty.
export const content = defineContent({
  source: fs(useRuntimeConfig().pagesDir),
  markdown: { preset: false, plugins: preset.plugins },
  onError: "throw",
});
