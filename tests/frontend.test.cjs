const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "templates", "index.html"), "utf8");
const script = fs.readFileSync(path.join(root, "static", "app.js"), "utf8");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const recipe = {
  title: "Rice Bowl",
  input_ingredients: ["rice"],
  ingredients: ["1 cup rice", "1 egg"],
  instructions: ["Cook the rice."],
};
const id = "674c2a000000000000000001";
const stored = () => ({
  ...recipe, id, favorite: false, created_at: "2026-12-01T19:00:00Z",
});
const reply = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

function setup(fetch) {
  const dom = new JSDOM(html, { url: "http://localhost/", runScripts: "outside-only" });
  dom.window.fetch = fetch;
  dom.window.confirm = () => true;
  dom.window.eval(script);
  const get = (id) => dom.window.document.getElementById(id);
  const submit = () => get("generate-form").dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  return { dom, get, submit };
}

test("generate, save, favorite and delete without reloading", async () => {
  let saved = null;
  const calls = [];
  const ui = setup(async (url, options = {}) => {
    calls.push([url, options.method || "GET"]);
    if (url === "/api/generate") {
      assert.deepEqual(JSON.parse(options.body), { ingredients: ["rice"] });
      return reply(recipe);
    }
    if (url === "/api/recipes" && options.method === "POST") {
      assert.deepEqual(JSON.parse(options.body), recipe);
      saved = stored();
      return reply(saved, 201);
    }
    if (url.startsWith("/api/recipes?")) {
      return reply({ recipes: saved ? [saved] : [], limit: 20, offset: 0, has_more: false });
    }
    if (url === `/api/recipes/${id}` && options.method === "PATCH") {
      saved.favorite = JSON.parse(options.body).favorite;
      return reply(saved);
    }
    if (url === `/api/recipes/${id}` && options.method === "DELETE") {
      saved = null;
      return reply(null, 204);
    }
    if (url === `/api/recipes/${id}`) return reply(saved);
    throw new Error(`Unexpected request: ${url}`);
  });
  const { get, submit, dom } = ui;
  get("ingredient-input").value = "  rice  \n";
  submit();
  await tick();
  assert.equal(get("generated-recipe").hidden, false);
  assert.match(get("generated-content").textContent, /Your supplied ingredients/);
  assert.match(get("generated-content").textContent, /Full recipe ingredients/);
  assert.equal(saved, null);
  get("save-button").click();
  await tick();
  assert.equal(get("save-button").disabled, true);
  assert.match(get("save-message").textContent, /saved/i);
  get("show-saved").click();
  await tick();
  assert.match(get("recipe-list").textContent, /Rice Bowl/);
  get("recipe-list").querySelector("button").click();
  await tick();
  assert.match(get("detail-content").textContent, /Not a favorite/);
  get("favorite-button").click();
  await tick();
  assert.match(get("detail-content").textContent, /Favorite/);
  assert.equal(saved.favorite, true);
  get("favorite-button").click();
  await tick();
  assert.equal(saved.favorite, false);
  get("delete-button").click();
  await tick();
  assert.equal(saved, null);
  assert.match(get("list-message").textContent, /No saved recipes yet/);
  assert.match(get("detail-loading").textContent, /deleted/i);
  assert.deepEqual(calls.map((entry) => entry[1]), [
    "POST", "POST", "GET", "GET", "PATCH", "GET", "PATCH", "GET", "DELETE", "GET",
  ]);
  dom.window.close();
});

test("validates ingredient count and Unicode length before requesting", async () => {
  let calls = 0;
  const { get, submit, dom } = setup(async () => { calls++; return reply(recipe); });
  submit();
  assert.match(get("generate-message").textContent, /between 1 and 20/);
  get("ingredient-input").value = Array(21).fill("rice").join("\n");
  submit();
  assert.match(get("generate-message").textContent, /between 1 and 20/);
  get("ingredient-input").value = "x".repeat(101);
  submit();
  assert.match(get("generate-message").textContent, /100 characters/);
  get("ingredient-input").value = "🍎".repeat(100);
  submit();
  await tick();
  assert.equal(calls, 1);
  dom.window.close();
});

test("shows loading state, prevents duplicate saves and reports failures", async () => {
  let finishGenerate;
  let finishSave;
  let saveCalls = 0;
  const { get, submit, dom } = setup((url) => {
    if (url === "/api/generate") return new Promise((resolve) => { finishGenerate = resolve; });
    saveCalls++;
    return new Promise((resolve) => { finishSave = resolve; });
  });
  get("ingredient-input").value = "rice";
  submit();
  assert.equal(get("generate-button").disabled, true);
  assert.match(get("generate-message").textContent, /Generating/);
  finishGenerate(reply(recipe));
  await tick();
  get("save-button").click();
  get("save-button").click();
  assert.equal(saveCalls, 1);
  assert.equal(get("generate-button").disabled, true);
  assert.match(get("save-message").textContent, /Saving/);
  finishSave(reply({ error: { code: "database_unavailable" } }, 503));
  await tick();
  assert.match(get("save-message").textContent, /database is unavailable/i);
  assert.equal(get("save-button").disabled, false);
  dom.window.close();
});

test("handles malformed responses and unavailable API", async () => {
  let response = reply({ title: "Broken" });
  const { get, submit, dom } = setup(async () => response);
  get("ingredient-input").value = "rice";
  submit();
  await tick();
  assert.match(get("generate-message").textContent, /invalid recipe/);
  assert.equal(get("generated-recipe").hidden, true);
  response = { ok: true, status: 200, json: async () => { throw new Error("secret"); } };
  submit();
  await tick();
  assert.match(get("generate-message").textContent, /invalid response/);
  assert.doesNotMatch(get("generate-message").textContent, /secret/);
  dom.window.fetch = async () => { throw new Error("internal details"); };
  submit();
  await tick();
  assert.match(get("generate-message").textContent, /Cannot reach/);
  assert.doesNotMatch(get("generate-message").textContent, /internal details/);
  dom.window.close();
});

test("empty list, deletion cancellation and deletion failure", async () => {
  let hasRecipe = false;
  const { get, dom } = setup(async (url, options = {}) => {
    if (url.includes("?")) return reply({
      recipes: hasRecipe ? [stored()] : [], limit: 20, offset: 0, has_more: false,
    });
    if (options.method === "DELETE") return reply({ error: { code: "database_unavailable" } }, 503);
    return reply(stored());
  });
  get("show-saved").click();
  await tick();
  assert.match(get("list-message").textContent, /No saved recipes/);
  hasRecipe = true;
  get("refresh-button").click();
  await tick();
  get("recipe-list").querySelector("button").click();
  await tick();
  dom.window.confirm = () => false;
  get("delete-button").click();
  assert.equal(get("recipe-detail").hidden, false);
  dom.window.confirm = () => true;
  get("delete-button").click();
  await tick();
  assert.match(get("detail-message").textContent, /database is unavailable/i);
  assert.equal(get("recipe-detail").hidden, false);
  dom.window.close();
});

test("untrusted recipe text is rendered as text, not markup", async () => {
  const injected = { ...recipe, title: "<img src=x onerror=alert(1)>" };
  const { get, submit, dom } = setup(async () => reply(injected));
  get("ingredient-input").value = "rice";
  submit();
  await tick();
  assert.equal(get("generated-content").querySelector("img"), null);
  assert.match(get("generated-content").textContent, /<img/);
  dom.window.close();
});

test("saved recipes paginate and list failures are visible", async () => {
  let fail = false;
  const urls = [];
  const { get, dom } = setup(async (url) => {
    urls.push(url);
    if (fail) throw new Error("internal details");
    const offset = new URL(url, "http://localhost").searchParams.get("offset");
    return reply({
      recipes: [stored()], limit: 20, offset: Number(offset), has_more: offset === "0",
    });
  });
  get("show-saved").click();
  await tick();
  assert.equal(get("previous-button").disabled, true);
  get("next-button").click();
  await tick();
  assert.match(urls[1], /offset=20/);
  assert.equal(get("next-button").disabled, true);
  assert.equal(get("page-label").textContent, "Page 2");
  get("previous-button").click();
  await tick();
  assert.match(urls[2], /offset=0/);
  fail = true;
  get("refresh-button").click();
  await tick();
  assert.match(get("list-message").textContent, /Cannot reach/);
  assert.doesNotMatch(get("list-message").textContent, /internal details/);
  dom.window.close();
});

test("favorite failure keeps the original detail and reports an error", async () => {
  const { get, dom } = setup(async (url, options = {}) => {
    if (url.includes("?")) return reply({ recipes: [stored()], limit: 20, offset: 0, has_more: false });
    if (options.method === "PATCH") return reply({ error: { code: "database_unavailable" } }, 503);
    return reply(stored());
  });
  get("show-saved").click();
  await tick();
  get("recipe-list").querySelector("button").click();
  await tick();
  get("favorite-button").click();
  await tick();
  assert.match(get("detail-content").textContent, /Not a favorite/);
  assert.match(get("detail-message").textContent, /database is unavailable/i);
  assert.equal(get("favorite-button").disabled, false);
  dom.window.close();
});
