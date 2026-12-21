import { createDist } from "../../dist.mjs";

export const { ENTRIES, builtFile, stale, build } = createDist(import.meta.url, {
  yaml: true,
  mapper: true,
});
