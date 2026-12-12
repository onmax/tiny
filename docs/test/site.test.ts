import assert from "node:assert/strict";
import { test } from "node:test";
import { fromAssets } from "../server/utils/site.ts";

const echo = { fetch: async (request: Request) => new Response(new URL(request.url).pathname) };
const ask = (
  accept: string | null,
  path = "/examples/",
  assets: Parameters<typeof fromAssets>[1] = echo,
) =>
  fromAssets(
    new Request(`https://tiny.onmax.me${path}`, accept === null ? {} : { headers: { accept } }),
    assets,
  );

for (const [accept, markdown] of [
  ["text/markdown;q=0", false],
  ["text/markdown;q=0.2, text/html", false],
  ["text/markdown, text/html;q=0.2", true],
  ["text/html, text/markdown", false],
  ["text/markdown, text/html", true],
  ["TEXT/MARKDOWN, text/html;q=0.2", true],
  ["*/*", false],
] as const) {
  test(`answers ${accept} with Markdown: ${markdown}`, async () => {
    assert.equal(await (await ask(accept))?.text(), markdown ? "/examples.md" : "/examples/");
  });
}

test("serves the home page's Markdown copy", async () => {
  assert.equal(await (await ask("text/markdown", "/"))?.text(), "/index.md");
});

test("varies a negotiated response on Accept, whatever the agent asked", async () => {
  for (const accept of ["text/markdown", "text/html", null]) {
    assert.equal((await ask(accept))?.headers.get("vary"), "Accept");
  }
  assert.equal((await ask("text/markdown", "/logo.svg"))?.headers.get("vary"), null);
});

test("keeps the Vary tokens the assets sent and the headers of a response it can't change", async () => {
  const redirect = Response.redirect("https://tiny.onmax.me/other", 302);
  assert.throws(() => redirect.headers.set("vary", "x"));
  const response = await ask(null, "/examples/", { fetch: async () => redirect });
  assert.equal(response?.headers.get("location"), "https://tiny.onmax.me/other");
  assert.equal(response?.headers.get("vary"), "Accept");

  const encoded = new Response("page", { headers: { vary: "Accept-Encoding" } });
  assert.equal(
    (await ask(null, "/examples/", { fetch: async () => encoded }))?.headers.get("vary"),
    "Accept-Encoding, Accept",
  );
  assert.equal(encoded.headers.get("vary"), "Accept-Encoding");

  const varied = new Response("page", { headers: { vary: "accept-encoding, ACCEPT" } });
  assert.equal(await ask(null, "/examples/", { fetch: async () => varied }), varied);
});

test("hands a path with no file to Nitro and leaves writes alone", async () => {
  assert.equal(
    await ask(null, "/missing/", { fetch: async () => new Response("", { status: 404 }) }),
    undefined,
  );
  let asked = false;
  const post = new Request("https://tiny.onmax.me/examples/", { method: "POST" });
  assert.equal(
    await fromAssets(post, { fetch: async () => ((asked = true), new Response("")) }),
    undefined,
  );
  assert.equal(asked, false);
});
