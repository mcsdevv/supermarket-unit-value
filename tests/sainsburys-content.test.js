const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SCRIPT_PATH = path.join(__dirname, "..", "dist", "sainsburys-content.js");
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, "utf8");

// Live URL shapes (December 2026): /groceries/browse/... and
// /groceries/search?... — the old /gol-ui/... URLs redirect here.
const BROWSE_URL =
  "https://www.sainsburys.co.uk/groceries/browse/fruit-and-vegetables/fresh-fruit/apples/c:1034099";
const SEARCH_URL = "https://www.sainsburys.co.uk/groceries/search?searchTerm=milk";

function delay(window, ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

// Flush microtask queue (needed because auto-sort is async behind getAutoSortSetting)
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setAutoSortSetting(window, enabled) {
  window.chrome = {
    storage: {
      local: {
        get: (_key, callback) => callback({ autoSort: enabled }),
        set: () => {},
      },
    },
  };
}

function setupDom(bodyHtml = "", url = BROWSE_URL) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });

  const { window } = dom;
  const warnings = [];
  const logs = [];

  window.console.warn = (...args) => warnings.push(args.join(" "));
  window.console.log = (...args) => logs.push(args.join(" "));
  window.console.error = () => {};

  window.__SAINSBURYS_VALUE_SORT_TEST_MODE__ = true;
  window.eval(SCRIPT_SOURCE);

  const hooks = window.__SAINSBURYS_VALUE_SORT_TEST_HOOKS__;
  assert.ok(hooks, "test hooks not initialized");

  return { dom, window, document: window.document, hooks, logs, warnings };
}

// --- Helpers for building the live (gw-*) Sainsbury's DOM ---
// Copied shapes from the saved live pages in
// .context/tmp/sainsburys-html/ (category-apples-...-body.html,
// Search-milk-...-body.html): a [data-testid="product-grid"] div whose
// Children are [data-testid="tracking-product-view"] wrappers carrying an
// Inline style="grid-area:itemN", each wrapping a gw-product-card with
// Retail and optional contextual (Nectar) price blocks.

function makeSortDropdown() {
  return (
    '<div class="ds-c-select _9MS3PW_sortingWrapper" data-testid="gw-product-toolbar-sort">' +
    '<label class="ds-c-label-1 ds-c-select--label" for="sort-select">Sort by</label>' +
    '<select id="sort-select" data-testid="gw-product-toolbar-sort-element" class="ds-c-select__select">' +
    '<option value="-relevance">Relevance</option>' +
    '<option value="price">Price - Low to High</option>' +
    '<option value="-price">Price - High to Low</option>' +
    '<option value="-customer rating">Ratings - High to Low</option>' +
    "</select>" +
    "</div>"
  );
}

function makeCard({ name, retailUnit, nectarUnit }) {
  const contextual = nectarUnit
    ? `<div data-testid="gw-product-contextual-price" class="ds-c-price"><span class="ds-c-price__price" data-colour="nectar">Nectar price</span><span class="ds-c-price__price-per-unit">${nectarUnit}</span></div>`
    : "";
  const retail = retailUnit
    ? `<div data-testid="gw-product-retail-price" class="ds-c-price"><span class="ds-c-price__price">Retail price</span><span class="ds-c-price__price-per-unit">${retailUnit}</span></div>`
    : "";
  return (
    '<div data-testid="gw-product-card" class="ds-c-product-card">' +
    `<span data-testid="product-name">${name}</span>` +
    '<div data-testid="gw-product-price-container">' +
    contextual +
    retail +
    "</div>" +
    "</div>"
  );
}

function makeWrapper(index, card) {
  return `<div data-testid="tracking-product-view" class="fable:flex-1" style="grid-area:item${index}">${card}</div>`;
}

function makeProductGrid(cards) {
  const wrappers = cards.map((card, index) => makeWrapper(index, makeCard(card))).join("");
  return `<div data-testid="product-grid" id="search-product-grid">${wrappers}</div>`;
}

function gridCards(env) {
  return [
    ...env.document.querySelectorAll(
      '[data-testid="product-grid"] > [data-testid="tracking-product-view"]',
    ),
  ];
}

function gridNamesInDomOrder(env) {
  return gridCards(env).map(
    (wrapper) => wrapper.querySelector('[data-testid="product-name"]').textContent,
  );
}

function gridAreasInDomOrder(env) {
  return gridCards(env).map((wrapper) => wrapper.style.gridArea);
}

// --- Tests ---

test("manifest matches the live /groceries/* URLs and not the redirecting gol-ui ones", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const entry = manifest.content_scripts.find((s) => s.js.includes("sainsburys-content.js"));
  assert.ok(entry, "Sainsbury's content script entry should exist");
  assert.ok(
    entry.matches.includes("https://www.sainsburys.co.uk/groceries/*"),
    `expected /groceries/* match, got ${JSON.stringify(entry.matches)}`,
  );
  assert.ok(
    !entry.matches.some((m) => m.includes("gol-ui")),
    "gol-ui patterns redirect to /groceries/* and should be replaced",
  );
});

test("findSortDropdown finds the live gw toolbar select", (t) => {
  const env = setupDom(makeSortDropdown());
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  assert.ok(select, "should find the sort dropdown");
  assert.equal(select.dataset.testid, "gw-product-toolbar-sort-element");
});

test("findSortDropdown falls back to label-based search", (t) => {
  const html =
    "<div>" +
    "<label>Sort by</label>" +
    "<select>" +
    '<option value="-relevance">Relevance</option>' +
    '<option value="price">Price - Low to High</option>' +
    "</select>" +
    "</div>";
  const env = setupDom(html);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  assert.ok(select, "should find dropdown via label strategy");
});

test("injectValueOption auto-selects, sorts by unit price and reassigns grid-area in order", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
        { name: "Mid", retailUnit: "£3.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.equal(select.value, "value-sort");
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Mid", "Expensive"]);
  // AppendChild alone does not move grid items visually: the inline
  // Grid-area must be reassigned sequentially in sorted order.
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1", "item2"]);
});

test("Nectar unit price ranks by the lower of Nectar and retail when units match", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Pink Lady x6", retailUnit: "48p / ea", nectarUnit: "37p / ea" },
        { name: "Royal Gala x6", retailUnit: "40p / ea" },
        { name: "Cox x6", retailUnit: "30p / ea", nectarUnit: "22p / ea" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  // Effective prices: Cox 22p (Nectar), Pink Lady 37p (Nectar), Gala 40p.
  // Retail-only ranking would put Pink Lady last.
  assert.deepEqual(gridNamesInDomOrder(env), ["Cox x6", "Pink Lady x6", "Royal Gala x6"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1", "item2"]);
});

test("injectValueOption does not auto-select Value sort when auto-sort setting is off", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "A", retailUnit: "£5.00 / kg" },
        { name: "B", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.equal(select.value, "-relevance");
  assert.ok(select.querySelector('option[value="value-sort"]'));
  assert.deepEqual(gridNamesInDomOrder(env), ["A", "B"], "order must be unchanged");
});

test("injectValueOption sorts pence format correctly", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "C", retailUnit: "63p / ea" },
        { name: "A", retailUnit: "17p / ea" },
        { name: "B", retailUnit: "30p / ea" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.deepEqual(gridNamesInDomOrder(env), ["A", "B", "C"]);
});

test("injectValueOption handles mixed unit types (kg group first)", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Each", retailUnit: "30p / ea" },
        { name: "Kg dear", retailUnit: "£2.50 / kg" },
        { name: "Kg cheap", retailUnit: "£1.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.deepEqual(gridNamesInDomOrder(env), ["Kg cheap", "Kg dear", "Each"]);
});

test("non-card grid children are left untouched and carousel cards outside the grid are not sorted", async (t) => {
  const grid =
    '<div data-testid="product-grid" id="search-product-grid">' +
    '<div data-testid="ingrid-ad-1" style="grid-area:adA">Advert</div>' +
    makeWrapper(0, makeCard({ name: "Expensive", retailUnit: "£5.00 / kg" })) +
    '<div id="frequently-bought-0" style="grid-area: freq0;"></div>' +
    makeWrapper(1, makeCard({ name: "Cheap", retailUnit: "£2.00 / kg" })) +
    "</div>";
  const carousel =
    '<div data-testid="carousel">' +
    makeCard({ name: "Carousel cheap", retailUnit: "£1.00 / kg" }) +
    "</div>";
  const env = setupDom(makeSortDropdown() + grid + carousel);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);
  assert.equal(
    env.document.querySelector('[data-testid="ingrid-ad-1"]').style.gridArea,
    "adA",
    "ad cell must keep its named area",
  );
  assert.equal(
    env.document.querySelector("#frequently-bought-0").style.gridArea,
    "freq0",
    "frequently-bought cell must keep its named area",
  );
  // The carousel card outside the grid must not be pulled into the sort.
  assert.ok(env.document.querySelector('[data-testid="carousel"]'));
  assert.equal(env.document.querySelectorAll('[data-testid="gw-product-card"]').length, 3);
});

test("injectValueOption skips when option already exists", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "A", retailUnit: "£5.00 / kg" },
        { name: "B", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  assert.equal(select.value, "value-sort");

  select.value = "-relevance";
  env.hooks.injectValueOption(select);
  await tick();
  assert.equal(select.value, "-relevance");
});

test("selecting a different sort option clears valueSortActive", async (t) => {
  const env = setupDom(
    makeSortDropdown() + makeProductGrid([{ name: "A", retailUnit: "£1.00 / kg" }]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);

  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, true);

  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);
});

test("observeSelectRerender re-injects when sort select node is replaced", async (t) => {
  const env = setupDom(
    makeSortDropdown() + makeProductGrid([{ name: "A", retailUnit: "£1.00 / kg" }]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const wrapper = env.document.querySelector('[data-testid="gw-product-toolbar-sort"]');
  const initialSelect = wrapper.querySelector("select");

  env.hooks.injectValueOption(initialSelect);
  env.hooks.observeSelectRerender(initialSelect);

  const replacement = env.document.createElement("select");
  replacement.className = "ds-c-select__select";
  replacement.dataset.testid = "gw-product-toolbar-sort-element";
  replacement.innerHTML =
    '<option value="-relevance">Relevance</option>' +
    '<option value="price">Price - Low to High</option>';
  initialSelect.replaceWith(replacement);

  await delay(env.window, 30);

  assert.ok(
    replacement.querySelector(`option[value="${env.hooks.VALUE_OPTION_ID}"]`),
    "Value option should be re-injected into replacement select",
  );
});

test("selecting Value (Unit Price) persists selection after React re-render", async (t) => {
  const env = setupDom(
    makeSortDropdown() + makeProductGrid([{ name: "A", retailUnit: "£1.00 / kg" }]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  env.hooks.observeSelectRerender(select);

  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));

  assert.equal(select.value, env.hooks.VALUE_OPTION_ID);
  assert.equal(env.hooks.valueSortActive, true);

  const opt = select.querySelector(`option[value="${env.hooks.VALUE_OPTION_ID}"]`);
  if (opt) {
    opt.remove();
  }
  select.value = "-relevance";

  await delay(env.window, 30);

  assert.ok(
    select.querySelector(`option[value="${env.hooks.VALUE_OPTION_ID}"]`),
    "Value option should be re-injected",
  );
  assert.equal(select.value, env.hooks.VALUE_OPTION_ID, "select value should be restored");
});

test("observeSelectRerender re-selects after React resets value", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  env.hooks.observeSelectRerender(select);

  assert.equal(select.value, "value-sort");

  select.value = "-relevance";
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 30);

  assert.equal(select.value, "value-sort");
});

test("observeSelectRerender re-sorts with grid-area after re-injection when auto-sort is off", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  env.hooks.observeSelectRerender(select);

  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));

  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);

  // React re-renders: products unsorted with reset areas, option removed.
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  const [first, second] = gridCards(env);
  // First is Cheap (item0), second is Expensive (item1) after the sort.
  second.style.gridArea = "item0";
  first.style.gridArea = "item1";
  grid.append(second, first);

  const opt = select.querySelector(`option[value="${env.hooks.VALUE_OPTION_ID}"]`);
  if (opt) {
    opt.remove();
  }
  select.value = "-relevance";

  await delay(env.window, 60);

  assert.equal(select.value, env.hooks.VALUE_OPTION_ID);
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);
});

test("observeSelectRerender does not force value sort after user switches away", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  env.hooks.observeSelectRerender(select);

  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);

  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 30);

  assert.equal(select.value, "-relevance", "selection should remain on non-value option");
});

test("observeProductList re-sorts appended wrappers once without a self-trigger loop", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Mid", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  assert.deepEqual(gridNamesInDomOrder(env), ["Mid", "Expensive"]);

  const logsBefore = env.logs.filter((line) => line.includes("Sorted")).length;

  const grid = env.document.querySelector('[data-testid="product-grid"]');
  const template = env.document.createElement("template");
  template.innerHTML = makeWrapper(2, makeCard({ name: "Cheapest", retailUnit: "£1.00 / kg" }));
  grid.append(template.content.firstElementChild);

  await delay(env.window, 1100);

  assert.deepEqual(gridNamesInDomOrder(env), ["Cheapest", "Mid", "Expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1", "item2"]);
  assert.equal(
    env.logs.filter((line) => line.includes("Sorted")).length,
    logsBefore + 1,
    "expected exactly one follow-up sort",
  );
});

test("switching away clears pending product sort timeout", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Mid", retailUnit: "£2.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();
  const logsBefore = env.logs.filter((line) => line.includes("Sorted")).length;

  const grid = env.document.querySelector('[data-testid="product-grid"]');
  const template = env.document.createElement("template");
  template.innerHTML = makeWrapper(2, makeCard({ name: "Cheapest", retailUnit: "£1.00 / kg" }));
  grid.append(template.content.firstElementChild);

  await delay(env.window, 100);
  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));

  await delay(env.window, 500);
  assert.equal(
    env.logs.filter((line) => line.includes("Sorted")).length,
    logsBefore,
    "no extra sort should run after deactivation",
  );
});

test("attemptInjection falls back when the sort select has no specific attributes", async (t) => {
  const env = setupDom(makeProductGrid([{ name: "A", retailUnit: "£1.00 / kg" }]));
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();

  const unrelated = env.document.createElement("select");
  unrelated.innerHTML = '<option value="size">Size</option>';
  env.document.body.append(unrelated);

  await delay(env.window, 10);

  const container = env.document.createElement("div");
  container.innerHTML =
    "<label>Sort by</label>" +
    '<select><option value="-relevance">Relevance</option><option value="price">Price - Low to High</option></select>';
  env.document.body.append(container);

  await delay(env.window, 30);

  const sortSelect = container.querySelector("select");
  assert.ok(
    sortSelect.querySelector(`option[value="${env.hooks.VALUE_OPTION_ID}"]`),
    "expected Value option to be injected",
  );
});

test("attemptInjection auto-selects after deferred dropdown discovery", async (t) => {
  const env = setupDom(
    makeProductGrid([
      { name: "Expensive", retailUnit: "£4.00 / kg" },
      { name: "Cheap", retailUnit: "£1.00 / kg" },
    ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();
  await delay(env.window, 10);

  const template = env.document.createElement("template");
  template.innerHTML = makeSortDropdown();
  env.document.body.prepend(template.content.firstElementChild);

  await delay(env.window, 40);

  const select = env.hooks.findSortDropdown();
  assert.equal(select.value, "value-sort");
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);
});

test("init gates injection on the product grid appearing", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 10);

  const sortTemplate = env.document.createElement("template");
  sortTemplate.innerHTML = makeSortDropdown();
  env.document.body.append(sortTemplate.content.firstElementChild);
  await delay(env.window, 30);

  const select = env.hooks.findSortDropdown();
  assert.equal(
    env.document.querySelector('option[value="value-sort"]'),
    null,
    "should not inject before the product grid appears",
  );
  assert.ok(select);

  const gridTemplate = env.document.createElement("template");
  gridTemplate.innerHTML = makeProductGrid([{ name: "A", retailUnit: "£1.00 / kg" }]);
  env.document.body.append(gridTemplate.content.firstElementChild);
  await delay(env.window, 40);

  assert.ok(
    select.querySelector('option[value="value-sort"]'),
    "should inject after the product grid appears",
  );
});

test("Value sort survives SPA pagination to page 2 (manual choice, auto-sort off)", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Page1 expensive", retailUnit: "£5.00 / kg" },
        { name: "Page1 cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);
  env.hooks.init();
  await delay(env.window, 30);

  const select = env.hooks.findSortDropdown();
  assert.ok(select.querySelector('option[value="value-sort"]'));
  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.deepEqual(gridNamesInDomOrder(env), ["Page1 cheap", "Page1 expensive"]);

  // SPA pagination: URL gains ?page=2 and React renders fresh wrappers
  // (unsorted, with their server-assigned grid areas) into the grid.
  env.window.history.pushState({}, "", "/groceries/search?searchTerm=milk&page=2");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "manual Value choice should survive pagination");
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 cheap", "Page2 expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);
});

test("products without a unit price are sorted to the bottom", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "No price" },
        { name: "Dear", retailUnit: "£3.00 / kg" },
        { name: "Cheap", retailUnit: "£1.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Dear", "No price"]);
});

test("products with unsupported units are sorted to the bottom", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Slice", retailUnit: "£0.10 / slice" },
        { name: "Kg", retailUnit: "£1.00 / kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  assert.deepEqual(gridNamesInDomOrder(env), ["Kg", "Slice"]);
});

test("Value sort survives the product grid node being replaced by a re-render", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);
  env.hooks.init();
  await delay(env.window, 30);

  const select = env.hooks.findSortDropdown();
  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);

  // React replaces the whole grid node (no URL change, select untouched):
  // the product observer must not be left watching the detached old node.
  const oldGrid = env.document.querySelector('[data-testid="product-grid"]');
  const template = env.document.createElement("template");
  template.innerHTML = makeProductGrid([
    { name: "New expensive", retailUnit: "£4.00 / kg" },
    { name: "New cheap", retailUnit: "£1.50 / kg" },
  ]);
  oldGrid.replaceWith(template.content.firstElementChild);

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(gridNamesInDomOrder(env), ["New cheap", "New expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);
});

test("split grids: wrappers never change parent, global order via transforms", async (t) => {
  // After SPA navigation Sainsbury's renders results split across two
  // [data-testid="product-grid"] sibling elements. React owns both subtrees:
  // moving a wrapper to the other grid makes React's later removeChild /
  // insertBefore throw NotFoundError. So wrappers must stay in their
  // original parent: sort within each grid, then translate misplaced
  // wrappers onto their global-rank cells (paint only, no DOM moves).
  const grid1 =
    '<div data-testid="product-grid" id="search-product-grid">' +
    '<div data-testid="ingrid-ad-1" style="grid-area:adA">Advert</div>' +
    makeWrapper(0, makeCard({ name: "Dear A", retailUnit: "£5.00 / kg" })) +
    makeWrapper(1, makeCard({ name: "Cheap A", retailUnit: "£2.00 / kg" })) +
    "</div>";
  const grid2 =
    '<div data-testid="product-grid" id="search-product-grid">' +
    makeWrapper(0, makeCard({ name: "Mid B", retailUnit: "£4.00 / kg" })) +
    makeWrapper(1, makeCard({ name: "Cheapest B", retailUnit: "£1.00 / kg" })) +
    makeWrapper(2, makeCard({ name: "Mid C", retailUnit: "£3.00 / kg" })) +
    "</div>";
  const env = setupDom(
    makeSortDropdown() +
      `<div id="results">${grid1}${grid2}<div id="feedback">Feedback</div></div>`,
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  // jsdom has no layout: stub rects from live DOM position (3 columns).
  const stubRect = (w) => {
    const grids = [...env.document.querySelectorAll('[data-testid="product-grid"]')];
    const gi = grids.indexOf(w.parentElement);
    const sibs = [
      ...w.parentElement.querySelectorAll(':scope > [data-testid="tracking-product-view"]'),
    ];
    const i = sibs.indexOf(w);
    const top = gi * 1000 + Math.floor(i / 3) * 300;
    const left = (i % 3) * 250;
    return {
      top,
      left,
      width: 243,
      height: 300,
      right: left + 243,
      bottom: top + 300,
      x: left,
      y: top,
      toJSON: () => ({}),
    };
  };
  for (const w of env.document.querySelectorAll('[data-testid="tracking-product-view"]')) {
    Object.defineProperty(w, "getBoundingClientRect", { value: () => stubRect(w) });
  }

  const grids = [...env.document.querySelectorAll('[data-testid="product-grid"]')];
  const parentBefore = new Map(
    [...env.document.querySelectorAll('[data-testid="tracking-product-view"]')].map((w) => [
      w.querySelector('[data-testid="product-name"]').textContent,
      w.parentElement,
    ]),
  );

  const select = env.hooks.findSortDropdown();
  env.hooks.injectValueOption(select);
  await tick();

  // No wrapper changed parent, and no layout styles were imposed on the
  // Grids, their parent, or siblings.
  for (const [name, parent] of parentBefore) {
    const wrapper = [
      ...env.document.querySelectorAll('[data-testid="tracking-product-view"]'),
    ].find((w) => w.querySelector('[data-testid="product-name"]').textContent === name);
    assert.equal(wrapper.parentElement, parent, `${name} must stay in its original grid`);
  }
  assert.equal(env.document.querySelector("#results").style.display, "");
  assert.equal(grids[0].style.display, "");
  assert.equal(grids[1].style.display, "");

  // Global visual order (stub rect + translate) is ascending unit price.
  const visual = [...env.document.querySelectorAll('[data-testid="tracking-product-view"]')].map(
    (w) => {
      const m = w.style.transform.match(/translate\((-?\d+)px,\s*(-?\d+)px\)/);
      const r = w.getBoundingClientRect();
      return {
        name: w.querySelector('[data-testid="product-name"]').textContent,
        top: r.top + (m ? parseInt(m[2], 10) : 0),
        left: r.left + (m ? parseInt(m[1], 10) : 0),
      };
    },
  );
  visual.sort((a, b) => a.top - b.top || a.left - b.left);
  assert.deepEqual(
    visual.map((v) => v.name),
    ["Cheapest B", "Cheap A", "Mid C", "Mid B", "Dear A"],
  );

  // Turning Value off removes every transform.
  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);
  for (const w of env.document.querySelectorAll('[data-testid="tracking-product-view"]')) {
    assert.equal(w.style.transform, "");
  }
});

// --- Native-sort override (auto-sort must not fight the shop's own sort) ---

test("auto-sort does not override ?sort=price already in the URL", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    "https://www.sainsburys.co.uk/groceries/search?searchTerm=milk&sort=price",
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);

  const select = env.hooks.findSortDropdown();
  assert.equal(env.hooks.valueSortActive, false);
  assert.equal(select.value, "-relevance");
  assert.ok(select.querySelector('option[value="value-sort"]'), "Value option still offered");
  assert.deepEqual(gridNamesInDomOrder(env), ["Expensive", "Cheap"]);
});

test("native pick stays native through SPA pagination carrying sort=price", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  assert.equal(select.value, "value-sort");
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);

  select.value = "price";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState({}, "", "/groceries/search?searchTerm=milk&sort=price&page=2");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, false, "native choice must survive pagination");
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 expensive", "Page2 cheap"]);
});

test("native pick stays native when pagination URL carries the default sort", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  select.value = "price";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState({}, "", "/groceries/search?searchTerm=milk&sort=-relevance&page=2");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 expensive", "Page2 cheap"]);
});

test("Value choice survives pagination carrying sort=price (auto-sort off)", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);
  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);

  env.window.history.pushState({}, "", "/groceries/search?searchTerm=milk&sort=price&page=2");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, true, "Value choice must survive pagination");
  assert.equal(select.value, "value-sort");
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 cheap", "Page2 expensive"]);
});

test("auto-sort applies again on a new search after a native pick", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  select.value = "price";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState({}, "", "/groceries/search?searchTerm=bread");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Loaf expensive", retailUnit: "£3.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Loaf cheap", retailUnit: "£1.00 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, true, "auto-sort should apply on the new search");
  assert.deepEqual(gridNamesInDomOrder(env), ["Loaf cheap", "Loaf expensive"]);
});

// --- Listing key: incidental params (aka=1) must not reset the listing ---

test("native default pick stays native when pagination URL carries aka=1", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  assert.equal(select.value, "value-sort");

  // User explicitly picks the native default sort.
  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState(
    {},
    "",
    "/groceries/search?searchTerm=milk&sort=-relevance&page=2&aka=1",
  );
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, false, "aka=1 must not reset the listing lock");
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 expensive", "Page2 cheap"]);
});

test("Value pick survives pagination URL with aka=1 under sort=price", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);
  env.hooks.init();
  await delay(env.window, 40);
  const select = env.hooks.findSortDropdown();
  select.value = env.hooks.VALUE_OPTION_ID;
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  assert.equal(env.hooks.valueSortActive, true);

  env.window.history.pushState({}, "", "/groceries/search?searchTerm=milk&sort=price&page=2&aka=1");
  const grid = env.document.querySelector('[data-testid="product-grid"]');
  grid.replaceChildren();
  const template = env.document.createElement("template");
  template.innerHTML = [
    makeWrapper(0, makeCard({ name: "Page2 expensive", retailUnit: "£4.00 / kg" })),
    makeWrapper(1, makeCard({ name: "Page2 cheap", retailUnit: "£1.50 / kg" })),
  ].join("");
  grid.append(template.content);

  await delay(env.window, 1000);

  assert.equal(env.hooks.valueSortActive, true, "aka=1 must not drop the Value choice");
  assert.deepEqual(gridNamesInDomOrder(env), ["Page2 cheap", "Page2 expensive"]);
});

// --- Default pick restore: site does nothing, extension must restore ---

test("picking -relevance while Value is active restores site order and grid areas", async (t) => {
  const env = setupDom(
    makeSortDropdown() +
      makeProductGrid([
        { name: "Expensive", retailUnit: "£5.00 / kg" },
        { name: "Cheap", retailUnit: "£2.00 / kg" },
      ]),
    SEARCH_URL,
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(gridNamesInDomOrder(env), ["Cheap", "Expensive"]);
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);

  // Site already thinks -relevance is selected: no re-render follows.
  const select = env.hooks.findSortDropdown();
  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(
    gridNamesInDomOrder(env),
    ["Expensive", "Cheap"],
    "products must return to site-rendered order",
  );
  assert.deepEqual(gridAreasInDomOrder(env), ["item0", "item1"]);
  const areaByName = new Map(
    gridCards(env).map((w) => [
      w.querySelector('[data-testid="product-name"]').textContent,
      w.style.gridArea,
    ]),
  );
  assert.equal(areaByName.get("Expensive"), "item0");
  assert.equal(areaByName.get("Cheap"), "item1");
});

test("default pick on split grids removes transforms and restores per-grid site order", async (t) => {
  const grid1 =
    '<div data-testid="product-grid" id="search-product-grid">' +
    makeWrapper(0, makeCard({ name: "Dear A", retailUnit: "£5.00 / kg" })) +
    makeWrapper(1, makeCard({ name: "Cheap A", retailUnit: "£2.00 / kg" })) +
    "</div>";
  const grid2 =
    '<div data-testid="product-grid" id="search-product-grid">' +
    makeWrapper(0, makeCard({ name: "Mid B", retailUnit: "£4.00 / kg" })) +
    makeWrapper(1, makeCard({ name: "Cheapest B", retailUnit: "£1.00 / kg" })) +
    makeWrapper(2, makeCard({ name: "Mid C", retailUnit: "£3.00 / kg" })) +
    "</div>";
  const env = setupDom(makeSortDropdown() + grid1 + grid2, SEARCH_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 40);
  assert.equal(env.hooks.valueSortActive, true);

  const select = env.hooks.findSortDropdown();
  select.value = "-relevance";
  select.dispatchEvent(new env.window.Event("change", { bubbles: true }));
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false);
  for (const w of env.document.querySelectorAll('[data-testid="tracking-product-view"]')) {
    assert.equal(w.style.transform, "", "transforms must be removed");
  }
  const grids = [...env.document.querySelectorAll('[data-testid="product-grid"]')];
  const namesIn = (grid) =>
    [...grid.querySelectorAll(':scope > [data-testid="tracking-product-view"]')].map(
      (w) => w.querySelector('[data-testid="product-name"]').textContent,
    );
  assert.deepEqual(namesIn(grids[0]), ["Dear A", "Cheap A"]);
  assert.deepEqual(namesIn(grids[1]), ["Mid B", "Cheapest B", "Mid C"]);
});
