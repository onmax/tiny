import { acceptsMarkdown } from "@vite-hub/content/markdown";

// The site started at tinyaml.onmax.me, before the repository held the whole family. Its links move to the same path
// here.
export const SITE = "https://tiny.onmax.me";
const MOVED = new Set(["tinyaml.onmax.me"]);

/** Where an old host's request now lives, or nothing when the request is current. */
export function redirectTarget(url: URL): string | undefined {
  if (MOVED.has(url.hostname)) return `${SITE}${url.pathname}${url.search}${url.hash}`;
}

/** The response with `Accept` in its `Vary`, next to the tokens it has. A new response, since the assets' headers are immutable. */
function varyOnAccept(response: Response): Response {
  const vary = response.headers.get("vary");
  if (vary?.split(",").some((token) => ["*", "accept"].includes(token.trim().toLowerCase())))
    return response;
  const headers = new Headers(response.headers);
  headers.set("vary", vary ? `${vary}, Accept` : "Accept");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

type Assets = { fetch: (request: Request) => Promise<Response> };

/**
 * The prerendered file for a request, from the assets binding. The Worker runs before the assets so the redirect
 * above comes first, so this answers what the assets would have: a page, a file, or the page's Markdown copy for an
 * agent that asks for Markdown. A path with no file returns nothing, and Nitro goes on to its own routes.
 */
export async function fromAssets(request: Request, assets: Assets): Promise<Response | undefined> {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  const url = new URL(request.url);
  const negotiated = url.pathname.endsWith("/");
  if (negotiated && acceptsMarkdown(request.headers.get("accept"))) {
    url.pathname = url.pathname === "/" ? "/index.md" : `${url.pathname.slice(0, -1)}.md`;
    const markdown = await assets.fetch(new Request(url, request));
    if (markdown.ok) return varyOnAccept(markdown);
  }
  const asset = await assets.fetch(request);
  if (asset.status !== 404) return negotiated ? varyOnAccept(asset) : asset;
}
