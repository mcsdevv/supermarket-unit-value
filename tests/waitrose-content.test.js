const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SCRIPT_PATH = path.join(__dirname, "..", "dist", "waitrose-content.js");
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, "utf8");

function delay(window, ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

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

// --- DOM Helpers ---

function createSortContainer(doc) {
  const container = doc.createElement("div");
  container.className = "sortBy___abc123";

  const button = doc.createElement("button");
  button.className = "button___abc dropdownButton___abc";
  const span = doc.createElement("span");
  span.className = "typography___abc paragraphHeading___abc";
  span.textContent = "Sort By, Popularity";
  button.append(span);
  button.append(doc.createElementNS("http://www.w3.org/2000/svg", "svg"));
  container.append(button);

  // Content div (empty when closed)
  const contentWrapper = doc.createElement("div");
  container.append(contentWrapper);

  return { container, button, span, contentWrapper };
}

function createDropdownOptions(doc, radioNames) {
  const content = doc.createElement("div");
  content.className = "content___abc";

  const labels = {
    MOST_POPULAR: "Popularity",
    TOP_RATED: "Top rated",
    A_2_Z: "Alphabetical",
    Z_2_A: "Alphabetical reverse",
    PRICE_LOW_2_HIGH: "Price low to high",
    PRICE_HIGH_2_LOW: "Price high to low",
  };

  for (const name of radioNames) {
    const label = doc.createElement("label");
    label.className = "label___abc item___abc";

    const wrapper = doc.createElement("div");
    wrapper.className = "wrapper___abc";

    const input = doc.createElement("input");
    input.type = "radio";
    input.name = name;
    if (name === radioNames[0]) {
      input.checked = true;
    }
    wrapper.append(input);

    const fakeInput = doc.createElement("div");
    fakeInput.className = "fakeInput fakeInput___abc";
    const checkMark = doc.createElement("div");
    checkMark.className = "checkMark___abc";
    fakeInput.append(checkMark);
    wrapper.append(fakeInput);

    label.append(wrapper);

    const spacer = doc.createElement("span");
    spacer.className = "spacer___abc";
    label.append(spacer);

    const p = doc.createElement("p");
    p.className = "typography___abc paragraphHeading___abc noMargins___abc";
    p.textContent = labels[name] || name;
    label.append(p);

    content.append(label);

    // Add divider after each option
    const divider = doc.createElement("p");
    divider.className = "typography___abc paragraphSmall___abc subtext___abc";
    content.append(divider);
  }

  return content;
}

function createProductGrid(doc, products) {
  const grid = doc.createElement("div");
  grid.className = "flexGrid___abc";

  for (const product of products) {
    const article = doc.createElement("article");
    article.className = "productPod___abc";

    if (product.unitPrice) {
      const priceSpan = doc.createElement("span");
      priceSpan.className = "pricePerUnit___abc priceInfo___abc";

      const srOnly = doc.createElement("p");
      srOnly.className = "sr-only";
      srOnly.textContent = "Price per unit";
      priceSpan.append(srOnly);

      priceSpan.append(doc.createTextNode(product.unitPrice));
      article.append(priceSpan);
    }

    if (product.name) {
      const nameEl = doc.createElement("span");
      nameEl.textContent = product.name;
      article.append(nameEl);
    }

    grid.append(article);
  }

  return grid;
}

function setupDom(
  bodyHtml = "",
  url = "https://www.waitrose.com/ecom/shop/browse/groceries/fresh_and_chilled",
) {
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

  window.__WAITROSE_VALUE_SORT_TEST_MODE__ = true;
  window.eval(SCRIPT_SOURCE);

  const hooks = window.__WAITROSE_VALUE_SORT_TEST_HOOKS__;
  assert.ok(hooks, "test hooks not initialized");

  return { dom, window, document: window.document, hooks, logs, warnings };
}

// --- Tests ---

test("parseWaitroseUnitPrice parses pounds-per-litre format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit\u00A35.19/litre");
  assert.ok(result);
  assert.equal(result.price, 5.19);
  assert.equal(result.unit, "litre");
});

test("parseWaitroseUnitPrice parses pounds-per-kg format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit\u00A33.32/kg");
  assert.ok(result);
  assert.equal(result.price, 3.32);
  assert.equal(result.unit, "kg");
});

test("parseWaitroseUnitPrice parses pence-each format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit46.7p each");
  assert.ok(result);
  assert.ok(Math.abs(result.price - 0.467) < 0.001, `expected ~0.467, got ${result.price}`);
  assert.equal(result.unit, "each");
});

test("parseWaitroseUnitPrice parses pence-per-100g format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit89p/100g");
  assert.ok(result);
  assert.equal(result.price, 0.89);
  assert.equal(result.unit, "100g");
});

test("parseWaitroseUnitPrice parses pounds-each format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit\u00A31.20 each");
  assert.ok(result);
  assert.equal(result.price, 1.2);
  assert.equal(result.unit, "each");
});

test("parseWaitroseUnitPrice parses no-decimal format", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unit\u00A35/kg");
  assert.ok(result);
  assert.equal(result.price, 5);
  assert.equal(result.unit, "kg");
});

test("parseWaitroseUnitPrice returns null for per-unit-only text", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const result = env.hooks.parseWaitroseUnitPrice("Price per unitper kg");
  assert.equal(result, null);
});

test("findSortContainers finds all sort containers", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const sort1 = createSortContainer(env.document);
  const sort2 = createSortContainer(env.document);
  env.document.body.append(sort1.container);
  env.document.body.append(sort2.container);

  const containers = env.hooks.findSortContainers();
  assert.equal(containers.length, 2);
});

test("injectValueOption adds option when dropdown opens", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  env.hooks.injectValueOption(sort.container);

  // Simulate dropdown opening by adding options content
  const options = createDropdownOptions(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);

  await delay(env.window, 30);

  const injected = sort.contentWrapper.querySelector('input[name="VALUE_UNIT_PRICE"]');
  assert.ok(injected, "Value option should be injected");

  const label = injected.closest("label");
  const text = label.querySelector('[class*="paragraphHeading___"]');
  assert.equal(text.textContent, "Value (Unit Price)");
});

test("injectValueOption does not duplicate on re-open", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  env.hooks.injectValueOption(sort.container);

  // Open dropdown
  const options = createDropdownOptions(env.document, ["MOST_POPULAR"]);
  sort.contentWrapper.append(options);

  await delay(env.window, 30);

  const firstCount = sort.contentWrapper.querySelectorAll('input[name="VALUE_UNIT_PRICE"]').length;
  assert.equal(firstCount, 1);

  // Simulate re-render: add another option to trigger MutationObserver
  const extra = env.document.createElement("div");
  options.append(extra);

  await delay(env.window, 30);

  const secondCount = sort.contentWrapper.querySelectorAll('input[name="VALUE_UNIT_PRICE"]').length;
  assert.equal(secondCount, 1, "should not duplicate the option");
});

test("sortByUnitPrice sorts products ascending", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [
    { name: "Expensive", unitPrice: "\u00A35.19/litre" },
    { name: "Cheap", unitPrice: "\u00A32.79/litre" },
    { name: "Mid", unitPrice: "\u00A33.50/litre" },
  ]);
  env.document.body.append(grid);

  env.hooks.sortByUnitPrice();

  const cards = grid.querySelectorAll('[class*="productPod___"]');
  const names = [...cards].map((c) => c.querySelector("span:last-child").textContent);
  assert.deepEqual(names, ["Cheap", "Mid", "Expensive"]);
});

test("sortByUnitPrice puts items without unit price at bottom", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [
    { name: "No price" },
    { name: "Cheap", unitPrice: "\u00A32.00/kg" },
    { name: "Per kg only", unitPrice: "per kg" },
  ]);
  env.document.body.append(grid);

  env.hooks.sortByUnitPrice();

  const cards = grid.querySelectorAll('[class*="productPod___"]');
  const names = [...cards].map((c) => c.querySelector("span:last-child").textContent);
  assert.equal(names[0], "Cheap");
});

test("sortByUnitPrice groups different units correctly", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [
    { name: "Litre item", unitPrice: "\u00A35.19/litre" },
    { name: "Kg item", unitPrice: "\u00A33.32/kg" },
    { name: "Each item", unitPrice: "\u00A31.20 each" },
  ]);
  env.document.body.append(grid);

  env.hooks.sortByUnitPrice();

  const cards = grid.querySelectorAll('[class*="productPod___"]');
  const names = [...cards].map((c) => c.querySelector("span:last-child").textContent);
  // Kg group first, then litre, then each
  assert.equal(names[0], "Kg item");
  assert.equal(names[1], "Litre item");
  assert.equal(names[2], "Each item");
});

test("observeProductGrid re-sorts when new products are added", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [
    { name: "B", unitPrice: "\u00A35.00/kg" },
    { name: "A", unitPrice: "\u00A32.00/kg" },
  ]);
  env.document.body.append(grid);

  env.hooks.valueSortActive = true;
  env.hooks.sortByUnitPrice();
  env.hooks.observeProductGrid();

  // Add a new product (simulating "Load more")
  const newArticle = env.document.createElement("article");
  newArticle.className = "productPod___abc";
  const priceSpan = env.document.createElement("span");
  priceSpan.className = "pricePerUnit___abc";
  const srOnly = env.document.createElement("p");
  srOnly.className = "sr-only";
  srOnly.textContent = "Price per unit";
  priceSpan.append(srOnly);
  priceSpan.append(env.document.createTextNode("\u00A31.00/kg"));
  newArticle.append(priceSpan);
  const nameSpan = env.document.createElement("span");
  nameSpan.textContent = "New cheap";
  newArticle.append(nameSpan);
  grid.append(newArticle);

  await delay(env.window, 500);

  const cards = grid.querySelectorAll('[class*="productPod___"]');
  const names = [...cards].map((c) => c.querySelector("span:last-child").textContent);
  assert.equal(names[0], "New cheap", "newly added cheap product should be first");
});

test("observeProductGrid does not loop on self-mutations from sorting", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [
    { name: "B", unitPrice: "\u00A35.00/kg" },
    { name: "A", unitPrice: "\u00A32.00/kg" },
  ]);
  env.document.body.append(grid);

  env.hooks.valueSortActive = true;
  env.hooks.observeProductGrid();
  env.hooks.sortByUnitPrice();

  await delay(env.window, 900);

  const sortLogs = env.logs.filter((line) => line.includes("Sorted"));
  assert.equal(sortLogs.length, 1, `expected one sort, got ${sortLogs.length}`);
});

test("clicking value option updates button text", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [{ name: "A", unitPrice: "\u00A32.00/kg" }]);
  env.document.body.append(grid);

  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  env.hooks.injectValueOption(sort.container);

  // Open dropdown
  const options = createDropdownOptions(env.document, ["MOST_POPULAR"]);
  sort.contentWrapper.append(options);

  await delay(env.window, 30);

  // Click the value option
  const valueLabel = sort.contentWrapper
    .querySelector('input[name="VALUE_UNIT_PRICE"]')
    .closest("label");
  valueLabel.click();

  await delay(env.window, 30);

  assert.ok(
    sort.span.textContent.includes("Value (Unit Price)"),
    `button text should include 'Value (Unit Price)', got: ${sort.span.textContent}`,
  );
});

test("init gates injection on product grid appearing", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 10);

  // Add sort container but no product grid
  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  await delay(env.window, 30);

  // Should NOT have activated value sort yet
  assert.equal(env.hooks.valueSortActive, false);

  // Now add product grid
  const grid = createProductGrid(env.document, [{ name: "A", unitPrice: "\u00A32.00/kg" }]);
  env.document.body.append(grid);

  await delay(env.window, 50);

  // Now value sort should be active
  assert.equal(
    env.hooks.valueSortActive,
    true,
    "valueSortActive should be true after grid appears",
  );
});

test("init does not auto-activate when auto-sort setting is off", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  setAutoSortSetting(env.window, false);

  env.hooks.init();
  await delay(env.window, 10);

  // Add sort container but no product grid
  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  // Now add product grid
  const grid = createProductGrid(env.document, [{ name: "A", unitPrice: "\u00A32.00/kg" }]);
  env.document.body.append(grid);

  await delay(env.window, 50);

  assert.equal(
    env.hooks.valueSortActive,
    false,
    "valueSortActive should remain false when auto-sort setting is off",
  );
});

test("selecting a native sort option clears valueSortActive", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [{ name: "A", unitPrice: "\u00A32.00/kg" }]);
  env.document.body.append(grid);

  const sort = createSortContainer(env.document);
  env.document.body.append(sort.container);

  env.hooks.injectValueOption(sort.container);

  // Open dropdown and inject
  const options = createDropdownOptions(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  // Click value option first
  const valueLabel = sort.contentWrapper
    .querySelector('input[name="VALUE_UNIT_PRICE"]')
    .closest("label");
  valueLabel.click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);

  // Click a native sort option
  const nativeLabel = sort.contentWrapper
    .querySelector('input[name="MOST_POPULAR"]')
    .closest("label");
  nativeLabel.click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false, "valueSortActive should be cleared");
});

test("extractUnitPrice handles pence format correctly", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const article = env.document.createElement("article");
  article.className = "productPod___abc";
  const priceSpan = env.document.createElement("span");
  priceSpan.className = "pricePerUnit___abc";
  const srOnly = env.document.createElement("p");
  srOnly.className = "sr-only";
  srOnly.textContent = "Price per unit";
  priceSpan.append(srOnly);
  priceSpan.append(env.document.createTextNode("46.7p each"));
  article.append(priceSpan);

  const result = env.hooks.extractUnitPrice(article);
  assert.ok(result);
  assert.equal(result.unit, "each");
  // 46.7p = 0.467
  assert.ok(Math.abs(result.price - 0.467) < 0.001, `expected ~0.467, got ${result.price}`);
});

// --- New browse frontend (Component_name__hash classes) ---
// Class strings copied from the saved live browse pages in
// .context/tmp/waitrose-html/ (category-first-product-pod.html,
// Category-sort-dropdown-open.html). Search pages still serve the legacy
// Name___hash classes exercised above; both generations must work.

function createSortContainerNew(doc) {
  const container = doc.createElement("div");
  container.className = "SortBy_sortBy__wq5cW";

  const button = doc.createElement("button");
  button.className =
    "ButtonBase_button__uBkZA ButtonBase_secondary__RYopi ButtonBase_full__m6w2O Dropdown_dropdownButton__L6IHW";
  button.type = "button";
  const span = doc.createElement("span");
  span.className =
    "Typography_typography__nsPZM Typography_heading-l__I5CHD Typography_paragraphHeading__B8Qw_ Typography_noMargins__U0sst withEndIcon";
  const srPrefix = doc.createElement("span");
  srPrefix.className = "sr-only";
  srPrefix.textContent = "Sort By, ";
  const srSuffix = doc.createElement("span");
  srSuffix.className = "sr-only";
  srSuffix.textContent = "selected";
  span.append(srPrefix, doc.createTextNode("Popularity"), srSuffix);
  button.append(span);
  container.append(button);

  const contentWrapper = doc.createElement("div");
  container.append(contentWrapper);

  return { container, button, span, contentWrapper, srPrefix, srSuffix };
}

function createDropdownOptionsNew(doc, radioNames) {
  const content = doc.createElement("div");
  content.className = "Content_content__EIgEV";

  const labels = {
    MOST_POPULAR: "Popularity",
    PRICE_LOW_2_HIGH: "Price low to high",
  };

  for (const name of radioNames) {
    const label = doc.createElement("label");
    label.className = "LabeledControl_label__3Knj7 DropdownItem_item__y27gy";
    label.dataset.itemValue = name;
    label.setAttribute("role", "radio");

    const wrapper = doc.createElement("div");
    wrapper.className = "SelectionControl_wrapper__3mTjI";
    const input = doc.createElement("input");
    input.type = "radio";
    input.name = name;
    if (name === radioNames[0]) {
      input.checked = true;
    }
    wrapper.append(input);
    label.append(wrapper);
    label.append(doc.createElement("span"));

    const p = doc.createElement("p");
    p.className =
      "Typography_typography__nsPZM Typography_heading-l__I5CHD Typography_paragraphHeading__B8Qw_ Typography_noMargins__U0sst";
    p.textContent = labels[name] || name;
    label.append(p);

    content.append(label);

    const divider = doc.createElement("p");
    divider.className =
      "Typography_typography__nsPZM Typography_body-s__0HELi Typography_paragraphSmall__T4nG0 Typography_noMargins__U0sst FieldSubText_subtext__343g_ FieldSubText_error__2J7mM FieldSubText_srOnly__SbUZm";
    content.append(divider);
  }

  return content;
}

function createProductGridNew(doc, products) {
  const grid = doc.createElement("div");
  grid.className = "ProductList_flexGrid__VHNTV";

  for (const product of products) {
    const article = doc.createElement("article");
    article.dataset.testid = "product-pod";
    article.className = "ProductPod_productPod__Wc5Tp";

    const nameEl = doc.createElement("span");
    nameEl.dataset.testid = "product-name";
    nameEl.textContent = product.name;
    article.append(nameEl);

    if (product.unitPrice) {
      const priceSpan = doc.createElement("span");
      priceSpan.className =
        "Typography_typography__nsPZM Typography_body-m__DYW7y Typography_paragraph__gj2p_ Typography_noMargins__U0sst Price_pricePerUnit__a3d_K";
      const srOnly = doc.createElement("span");
      srOnly.className = "Price_srAnnouncement__nQo7o";
      srOnly.textContent = "Price per unit";
      priceSpan.append(srOnly, doc.createTextNode(product.unitPrice));
      article.append(priceSpan);
    }

    grid.append(article);
  }

  return grid;
}

function newGridNames(grid) {
  return [...grid.querySelectorAll('[data-testid="product-pod"]')].map(
    (pod) => pod.querySelector('[data-testid="product-name"]').textContent,
  );
}

test("new frontend: sortByUnitPrice sorts browse products by real unit price", (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Camembert", unitPrice: "£10.56/kg" },
    { name: "Carrots", unitPrice: "39p/kg" },
    { name: "Milk", unitPrice: "£1.13/litre" },
    { name: "Sprouts", unitPrice: "79p/kg" },
  ]);
  env.document.body.append(grid);

  env.hooks.sortByUnitPrice();

  // Kg group ascending (39p, 79p, £10.56), then the litre item.
  assert.deepEqual(newGridNames(grid), ["Carrots", "Sprouts", "Camembert", "Milk"]);
});

test("new frontend: Value option injects into the open dropdown and clicking it sorts", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);

  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  assert.equal(env.hooks.findSortContainers().length, 1);

  env.hooks.injectValueOption(sort.container);

  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);

  await delay(env.window, 30);

  const injected = sort.contentWrapper.querySelector('input[name="VALUE_UNIT_PRICE"]');
  assert.ok(injected, "Value option should be injected on the new frontend");

  setAutoSortSetting(env.window, false);
  injected.closest("label").click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(newGridNames(grid), ["Cheap", "Expensive"]);
});

test("new frontend: button label shows Value choice without breaking screen-reader text", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [{ name: "A", unitPrice: "£2.00/kg" }]);
  env.document.body.append(grid);

  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.injectValueOption(sort.container);

  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  const valueLabel = sort.contentWrapper
    .querySelector('input[name="VALUE_UNIT_PRICE"]')
    .closest("label");
  valueLabel.click();
  await delay(env.window, 30);

  assert.ok(
    sort.span.textContent.includes("Value (Unit Price)"),
    `visible button text should show the Value choice, got: ${sort.span.textContent}`,
  );
  assert.equal(sort.srPrefix.textContent, "Sort By, ", "sr-only prefix must be preserved");
  assert.equal(sort.srSuffix.textContent, "selected", "sr-only suffix must be preserved");
});

test("legacy frontend: button label update preserves sr-only prefix and suffix spans", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGrid(env.document, [{ name: "A", unitPrice: "\u00A32.00/kg" }]);
  env.document.body.append(grid);

  // Legacy search button shape from the saved live HTML: the text span
  // Carries sr-only "Sort By, " / " selected" around the visible name.
  const container = env.document.createElement("div");
  container.className = "sortBy___gaW6v";
  const button = env.document.createElement("button");
  button.className = "dropdownButton___qJkVC";
  const span = env.document.createElement("span");
  span.className = "text___Mpo9Z withEndIcon";
  const srPrefix = env.document.createElement("span");
  srPrefix.className = "sr-only";
  srPrefix.textContent = "Sort By, ";
  const srSuffix = env.document.createElement("span");
  srSuffix.className = "sr-only";
  srSuffix.textContent = "selected";
  span.append(srPrefix, env.document.createTextNode("Relevance"), srSuffix);
  button.append(span);
  container.append(button);
  const contentWrapper = env.document.createElement("div");
  container.append(contentWrapper);
  env.document.body.append(container);

  env.hooks.injectValueOption(container);

  const options = createDropdownOptions(env.document, ["MOST_POPULAR"]);
  contentWrapper.append(options);
  await delay(env.window, 30);

  const valueLabel = contentWrapper
    .querySelector('input[name="VALUE_UNIT_PRICE"]')
    .closest("label");
  assert.ok(valueLabel, "Value option should be injected on legacy search markup");
  valueLabel.click();
  await delay(env.window, 30);

  assert.ok(
    span.textContent.includes("Value (Unit Price)"),
    `visible button text should show the Value choice, got: ${span.textContent}`,
  );
  assert.equal(srPrefix.textContent, "Sort By, ");
  assert.equal(srSuffix.textContent, "selected");
});

test("new frontend: observeProductGrid re-sorts appended pods (Load more)", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "B", unitPrice: "£5.00/kg" },
    { name: "A", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);

  env.hooks.valueSortActive = true;
  env.hooks.sortByUnitPrice();
  env.hooks.observeProductGrid();

  const extra = createProductGridNew(env.document, [{ name: "New cheap", unitPrice: "£1.00/kg" }]);
  grid.append(extra.firstElementChild);

  await delay(env.window, 500);

  assert.equal(newGridNames(grid)[0], "New cheap");
});

// --- Native-sort override (auto-sort must not fight the shop's own sort) ---
// Waitrose URL parameter (found live): ?sortBy=<VALUE>, default MOST_POPULAR
// (absent from fresh listing URLs).

const WAITROSE_BROWSE_URL = "https://www.waitrose.com/ecom/shop/browse/groceries/fresh_and_chilled";

function appendPod(env, grid, product) {
  const extra = createProductGridNew(env.document, [product]);
  grid.append(extra.firstElementChild);
}

test("auto-sort does not override ?sortBy=PRICE_LOW_2_HIGH already in the URL", async (t) => {
  const env = setupDom("", `${WAITROSE_BROWSE_URL}?sortBy=PRICE_LOW_2_HIGH`);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.init();
  await delay(env.window, 60);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(newGridNames(grid), ["Expensive", "Cheap"]);
});

test("native pick stays native through same-listing SPA navigation and load-more", async (t) => {
  const env = setupDom("", WAITROSE_BROWSE_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.init();
  await delay(env.window, 60);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(newGridNames(grid), ["Cheap", "Expensive"]);

  env.hooks.injectValueOption(sort.container);
  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  sort.contentWrapper.querySelector('label[data-item-value="PRICE_LOW_2_HIGH"]').click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  // Site navigates in-page to the chosen native sort (same listing).
  env.window.history.pushState({}, "", `${WAITROSE_BROWSE_URL}?sortBy=PRICE_LOW_2_HIGH`);
  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 60);

  // Load more appends a cheaper pod: native order must be left alone.
  appendPod(env, grid, { name: "New cheapest", unitPrice: "£1.00/kg" });
  await delay(env.window, 800);

  assert.equal(
    env.hooks.valueSortActive,
    false,
    "native choice must survive navigation + load-more",
  );
  assert.deepEqual(newGridNames(grid), ["Expensive", "Cheap", "New cheapest"]);
});

test("Value re-pick stays through load-more after same-listing navigation", async (t) => {
  const env = setupDom("", WAITROSE_BROWSE_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  setAutoSortSetting(env.window, false);
  env.hooks.init();
  await delay(env.window, 60);

  env.hooks.injectValueOption(sort.container);
  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  // Native first, then Value again.
  sort.contentWrapper.querySelector('label[data-item-value="PRICE_LOW_2_HIGH"]').click();
  await delay(env.window, 30);
  sort.contentWrapper.querySelector('input[name="VALUE_UNIT_PRICE"]').closest("label").click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(newGridNames(grid), ["Cheap", "Expensive"]);

  env.window.history.pushState({}, "", `${WAITROSE_BROWSE_URL}?sortBy=PRICE_LOW_2_HIGH`);
  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 60);

  appendPod(env, grid, { name: "New cheapest", unitPrice: "£1.00/kg" });
  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "Value choice must survive navigation + load-more");
  assert.deepEqual(newGridNames(grid), ["New cheapest", "Cheap", "Expensive"]);
});

test("auto-sort applies again on a different category after a URL-locked native sort", async (t) => {
  const env = setupDom("", `${WAITROSE_BROWSE_URL}?sortBy=PRICE_LOW_2_HIGH`);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.init();
  await delay(env.window, 60);
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState(
    {},
    "",
    "https://www.waitrose.com/ecom/shop/browse/groceries/drinks",
  );
  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "auto-sort should apply on the new category");
  assert.deepEqual(newGridNames(grid), ["Cheap", "Expensive"]);
});

// --- Listing key: incidental params must not reset the listing ---

test("native default pick stays native when SPA URL gains an incidental param", async (t) => {
  const env = setupDom("", WAITROSE_BROWSE_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.init();
  await delay(env.window, 60);
  assert.equal(env.hooks.valueSortActive, true);

  env.hooks.injectValueOption(sort.container);
  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  // User explicitly picks the native default (Popularity).
  sort.contentWrapper.querySelector('label[data-item-value="MOST_POPULAR"]').click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState({}, "", `${WAITROSE_BROWSE_URL}?sortBy=MOST_POPULAR&_gl=1*abc`);
  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 60);

  appendPod(env, grid, { name: "New cheapest", unitPrice: "£1.00/kg" });
  await delay(env.window, 800);

  assert.equal(
    env.hooks.valueSortActive,
    false,
    "incidental params must not reset the listing lock",
  );
  assert.deepEqual(newGridNames(grid), ["Expensive", "Cheap", "New cheapest"]);
});

// --- Default pick restore: site does nothing, extension must restore ---

test("picking Popularity while Value is active restores site order and button text", async (t) => {
  const env = setupDom("", WAITROSE_BROWSE_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const grid = createProductGridNew(env.document, [
    { name: "Expensive", unitPrice: "£5.00/kg" },
    { name: "Cheap", unitPrice: "£2.00/kg" },
  ]);
  env.document.body.append(grid);
  const sort = createSortContainerNew(env.document);
  env.document.body.append(sort.container);

  env.hooks.init();
  await delay(env.window, 60);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(newGridNames(grid), ["Cheap", "Expensive"]);
  assert.ok(sort.span.textContent.includes("Value (Unit Price)"));

  env.hooks.injectValueOption(sort.container);
  const options = createDropdownOptionsNew(env.document, ["MOST_POPULAR", "PRICE_LOW_2_HIGH"]);
  sort.contentWrapper.append(options);
  await delay(env.window, 30);

  // Site already thinks Popularity is selected: clicking it changes nothing.
  sort.contentWrapper.querySelector('label[data-item-value="MOST_POPULAR"]').click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(
    newGridNames(grid),
    ["Expensive", "Cheap"],
    "products must return to site-rendered order",
  );
  assert.ok(
    sort.span.textContent.includes("Popularity"),
    `button should show Popularity, got: ${sort.span.textContent}`,
  );
  assert.ok(!sort.span.textContent.includes("Value (Unit Price)"));
  assert.equal(sort.srPrefix.textContent, "Sort By, ");
  assert.equal(sort.srSuffix.textContent, "selected");

  // Load-more arrivals after restore stay in site order (appended last).
  appendPod(env, grid, { name: "New cheapest", unitPrice: "£1.00/kg" });
  await delay(env.window, 800);
  assert.deepEqual(newGridNames(grid), ["Expensive", "Cheap", "New cheapest"]);
});
