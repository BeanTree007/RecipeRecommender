"use strict";

const $ = (id) => document.getElementById(id);
const generateView = $("generate-view");
const savedView = $("saved-view");
const generateButton = $("generate-button");
const saveButton = $("save-button");
const favoriteButton = $("favorite-button");
const deleteButton = $("delete-button");
const pageSize = 20;
let generatedRecipe = null;
let savedRecipe = null;
let offset = 0;
let listRequest = 0;
let detailRequest = 0;
let detailBusy = false;

function message(element, text, kind = "") {
  element.textContent = text;
  element.className = `message ${kind}`;
}

function textElement(tag, text, className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function isStringList(value, maxLength) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 20 &&
    value.every((item) => typeof item === "string" && item.trim().length > 0 &&
      Array.from(item.trim()).length <= maxLength);
}

function isRecipe(recipe, saved = false) {
  if (!recipe || typeof recipe !== "object" || typeof recipe.title !== "string" ||
      !recipe.title.trim() || Array.from(recipe.title.trim()).length > 200 ||
      !isStringList(recipe.input_ingredients, 500) ||
      !isStringList(recipe.ingredients, 500) || !isStringList(recipe.instructions, 500)) {
    return false;
  }
  return !saved || (typeof recipe.id === "string" && /^[a-f0-9]{24}$/i.test(recipe.id) &&
    typeof recipe.favorite === "boolean" && typeof recipe.created_at === "string" &&
    Number.isFinite(Date.parse(recipe.created_at)));
}

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error("Cannot reach the application. Check your connection and try again.");
  }
  if (response.status === 204 && response.ok) return null;
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The application returned an invalid response. Please try again.");
  }
  if (!response.ok) {
    const messages = {
      invalid_input: "The submitted data is invalid. Please check it and try again.",
      database_unavailable: "The recipe database is unavailable. Please try again.",
      not_found: "That recipe no longer exists. Refresh the list and try again.",
      ai_not_configured: "Recipe generation is not configured.",
      ai_timeout: "Recipe generation timed out. Please try again.",
      ai_rate_limited: "Recipe generation is temporarily rate-limited. Please try again later.",
      ai_unavailable: "Recipe generation is temporarily unavailable. Please try again later.",
      ai_provider_error: "Recipe generation failed. Please try again later.",
      invalid_ai_response: "Recipe generation returned an invalid response. Please try again.",
    };
    const code = data && data.error && data.error.code;
    throw new Error(Object.hasOwn(messages, code) ? messages[code] : "The request failed. Please try again.");
  }
  return data;
}

function jsonOptions(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function appendList(container, heading, items, ordered = false) {
  container.append(textElement("h3", heading));
  const list = document.createElement(ordered ? "ol" : "ul");
  items.forEach((item) => list.append(textElement("li", item)));
  container.append(list);
}

function renderRecipe(container, recipe, saved) {
  container.replaceChildren();
  container.append(textElement("h2", recipe.title));
  if (saved) {
    container.append(textElement("p", `Saved: ${new Date(recipe.created_at).toLocaleString()} · ${recipe.favorite ? "Favorite" : "Not a favorite"}`, "meta"));
  }
  appendList(container, "Your supplied ingredients", recipe.input_ingredients);
  appendList(container, "Full recipe ingredients", recipe.ingredients);
  container.append(textElement("p", "The full list may include additional ingredients. Compare it with your supplied ingredients above.", "hint"));
  appendList(container, "Instructions", recipe.instructions, true);
}

function showView(view) {
  const showSaved = view === "saved";
  generateView.hidden = showSaved;
  savedView.hidden = !showSaved;
  $("show-generate").removeAttribute("aria-current");
  $("show-saved").removeAttribute("aria-current");
  $(showSaved ? "show-saved" : "show-generate").setAttribute("aria-current", "page");
  if (showSaved) loadRecipes();
}

$("show-generate").addEventListener("click", () => showView("generate"));
$("show-saved").addEventListener("click", () => showView("saved"));

$("generate-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (generateButton.disabled) return;
  const ingredients = $("ingredient-input").value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  if (ingredients.length < 1 || ingredients.length > 20) {
    message($("generate-message"), "Enter between 1 and 20 ingredients, one per line.", "error");
    return;
  }
  if (ingredients.some((item) => Array.from(item).length > 100)) {
    message($("generate-message"), "Each ingredient must be 100 characters or fewer.", "error");
    return;
  }
  generateButton.disabled = true;
  saveButton.disabled = true;
  generateButton.textContent = "Generating…";
  message($("generate-message"), "Generating your recipe…");
  try {
    const recipe = await api("/api/generate", jsonOptions("POST", { ingredients }));
    if (!isRecipe(recipe)) throw new Error("The application returned an invalid recipe. Please try again.");
    generatedRecipe = {
      title: recipe.title,
      input_ingredients: recipe.input_ingredients,
      ingredients: recipe.ingredients,
      instructions: recipe.instructions,
    };
    renderRecipe($("generated-content"), generatedRecipe, false);
    $("generated-recipe").hidden = false;
    saveButton.dataset.saved = "false";
    message($("save-message"), "");
    message($("generate-message"), "Recipe ready.", "success");
  } catch (error) {
    message($("generate-message"), error.message, "error");
  } finally {
    generateButton.disabled = false;
    generateButton.textContent = "Generate Recipe";
    saveButton.disabled = !generatedRecipe || saveButton.dataset.saved === "true";
  }
});

saveButton.addEventListener("click", async () => {
  if (!generatedRecipe || saveButton.disabled) return;
  saveButton.disabled = true;
  generateButton.disabled = true;
  saveButton.textContent = "Saving…";
  message($("save-message"), "Saving your recipe…");
  try {
    const recipe = await api("/api/recipes", jsonOptions("POST", generatedRecipe));
    if (!isRecipe(recipe, true)) throw new Error("The save response was invalid. Check saved recipes before retrying.");
    saveButton.dataset.saved = "true";
    message($("save-message"), "Recipe saved!", "success");
  } catch (error) {
    message($("save-message"), `${error.message} Check saved recipes before retrying.`, "error");
  } finally {
    saveButton.textContent = "Save Recipe";
    saveButton.disabled = saveButton.dataset.saved === "true";
    generateButton.disabled = false;
  }
});

async function loadRecipes() {
  const current = ++listRequest;
  $("refresh-button").disabled = true;
  $("pagination").hidden = true;
  $("recipe-list").replaceChildren();
  message($("list-message"), "Loading saved recipes…");
  try {
    const data = await api(`/api/recipes?limit=${pageSize}&offset=${offset}`);
    if (!data || !Array.isArray(data.recipes) || !data.recipes.every((recipe) => isRecipe(recipe, true)) ||
        typeof data.has_more !== "boolean" || data.limit !== pageSize || data.offset !== offset) {
      throw new Error("The application returned an invalid recipe list. Please try again.");
    }
    if (current !== listRequest) return;
    if (data.recipes.length === 0 && offset > 0) {
      offset = Math.max(0, offset - pageSize);
      return loadRecipes();
    }
    if (data.recipes.length === 0) {
      message($("list-message"), "No saved recipes yet. Generate one to get started.");
      return;
    }
    message($("list-message"), "");
    for (const recipe of data.recipes) {
      const item = document.createElement("li");
      const info = document.createElement("div");
      info.append(textElement("h3", recipe.title));
      info.append(textElement("p", `${new Date(recipe.created_at).toLocaleDateString()} · ${recipe.favorite ? "Favorite" : "Not a favorite"}`));
      const button = textElement("button", "View details", "secondary");
      button.type = "button";
      button.setAttribute("aria-label", `View details for ${recipe.title}`);
      button.addEventListener("click", () => loadDetail(recipe.id));
      item.append(info, button);
      $("recipe-list").append(item);
    }
    $("pagination").hidden = offset === 0 && !data.has_more;
    $("previous-button").disabled = offset === 0;
    $("next-button").disabled = !data.has_more;
    $("page-label").textContent = `Page ${Math.floor(offset / pageSize) + 1}`;
  } catch (error) {
    if (current === listRequest) message($("list-message"), error.message, "error");
  } finally {
    if (current === listRequest) $("refresh-button").disabled = false;
  }
}

async function loadDetail(id) {
  if (detailBusy) return;
  const current = ++detailRequest;
  savedRecipe = null;
  $("recipe-detail").hidden = true;
  message($("detail-loading"), "Loading recipe details…");
  try {
    const recipe = await api(`/api/recipes/${encodeURIComponent(id)}`);
    if (!isRecipe(recipe, true) || recipe.id !== id) {
      throw new Error("The application returned invalid recipe details. Please try again.");
    }
    if (current !== detailRequest) return;
    savedRecipe = recipe;
    renderDetail();
    message($("detail-loading"), "");
  } catch (error) {
    if (current === detailRequest) message($("detail-loading"), error.message, "error");
  }
}

function renderDetail() {
  renderRecipe($("detail-content"), savedRecipe, true);
  favoriteButton.textContent = savedRecipe.favorite ? "Remove Favorite" : "Add Favorite";
  $("recipe-detail").hidden = false;
  message($("detail-message"), "");
}

function setDetailBusy(busy) {
  detailBusy = busy;
  favoriteButton.disabled = busy;
  deleteButton.disabled = busy;
}

favoriteButton.addEventListener("click", async () => {
  if (!savedRecipe || detailBusy) return;
  setDetailBusy(true);
  message($("detail-message"), "Updating favorite…");
  try {
    const recipe = await api(`/api/recipes/${encodeURIComponent(savedRecipe.id)}`,
      jsonOptions("PATCH", { favorite: !savedRecipe.favorite }));
    if (!isRecipe(recipe, true) || recipe.id !== savedRecipe.id) {
      throw new Error("The update response was invalid. Refresh and try again.");
    }
    savedRecipe = recipe;
    renderDetail();
    message($("detail-message"), "Favorite updated.", "success");
    await loadRecipes();
  } catch (error) {
    message($("detail-message"), error.message, "error");
  } finally {
    setDetailBusy(false);
  }
});

deleteButton.addEventListener("click", async () => {
  if (!savedRecipe || detailBusy || !window.confirm(`Delete "${savedRecipe.title}"?`)) return;
  setDetailBusy(true);
  message($("detail-message"), "Deleting recipe…");
  try {
    await api(`/api/recipes/${encodeURIComponent(savedRecipe.id)}`, { method: "DELETE" });
    savedRecipe = null;
    $("recipe-detail").hidden = true;
    message($("detail-loading"), "Recipe deleted.", "success");
    await loadRecipes();
  } catch (error) {
    message($("detail-message"), error.message, "error");
  } finally {
    setDetailBusy(false);
  }
});

$("refresh-button").addEventListener("click", () => loadRecipes());
$("previous-button").addEventListener("click", () => changePage(-pageSize));
$("next-button").addEventListener("click", () => changePage(pageSize));

function changePage(amount) {
  if (detailBusy) return;
  offset = Math.max(0, offset + amount);
  ++detailRequest;
  savedRecipe = null;
  $("recipe-detail").hidden = true;
  message($("detail-loading"), "");
  loadRecipes();
}
