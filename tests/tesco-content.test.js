const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SCRIPT_PATH = path.join(__dirname, "..", "dist", "tesco-content.js");
const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, "utf8");

// Live URL shape (December 2026): Tesco PLPs are /shop/en-GB/... —
// /groceries/... URLs resolve to the /shop/... document.
const SHOP_SEARCH_URL = "https://www.tesco.com/shop/en-GB/search?query=milk";
const HOMEPAGE_URL = "https://www.tesco.com/";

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

function setupDom(bodyHtml = "", url = SHOP_SEARCH_URL) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    pretendToBeVisual: true,
    runScripts: "outside-only",
    url,
  });

  const { window } = dom;
  const warnings = [];
  const logs = [];

  window.console.warn = (...args) => warnings.push(args.join(" "));
  window.console.log = (...args) => logs.push(args.join(" "));
  window.console.error = () => {};

  window.__TESCO_VALUE_SORT_TEST_MODE__ = true;
  window.eval(SCRIPT_SOURCE);

  const hooks = window.__TESCO_VALUE_SORT_TEST_HOOKS__;
  assert.ok(hooks, "test hooks not initialized");

  return { document: window.document, dom, hooks, logs, warnings, window };
}

// --- Live Tesco sort markup (button + listbox) ---
// Closed state copied from the saved live page
// (.context/tmp/tesco-html/search-milk-fragments.txt). The open-menu HTML was
// Not saved during the investigation; the menu below is modelled on its
// Description: <div id="sort-dropdown-menu" role="listbox"> containing
// Button[role="option"] children with ids
// Sort-dropdown-menu-option-{relevance,price-ascending,price-descending}.

function sortButtonHtml() {
  return (
    '<div id="sort-wrap">' +
    '<button type="button" id="sort-dropdown" data-testid="sort-dropdown" aria-haspopup="listbox" aria-expanded="false" aria-label="Sort products: Relevance">' +
    '<span class="ddsweb-button__inner-container">Sort</span>' +
    "</button>" +
    "</div>"
  );
}

const NATIVE_SORT_OPTIONS = [
  { id: "relevance", label: "Relevance" },
  { id: "price-ascending", label: "Price (Low to High)" },
  { id: "price-descending", label: "Price (High to Low)" },
];

function sortMenuHtml(selectedId = "relevance") {
  const options = NATIVE_SORT_OPTIONS.map(
    (option) =>
      `<button type="button" role="option" id="sort-dropdown-menu-option-${option.id}" aria-selected="${
        option.id === selectedId ? "true" : "false"
      }"><span class="J8_jBG_checkIcon${
        option.id === selectedId ? " J8_jBG_visible" : ""
      }"></span><span class="option-label">${option.label}</span></button>`,
  ).join("");
  return (
    '<div id="sort-dropdown-menu" role="listbox" aria-labelledby="sort-dropdown-menu-label">' +
    '<div id="sort-dropdown-menu-label">Sort by</div>' +
    options +
    "</div>"
  );
}

// Simulates Tesco's React side: the button toggles the menu, and choosing a
// Native option updates the button aria-label and closes the menu.
function installFakeReact(env) {
  const { document } = env;
  const button = document.querySelector("#sort-dropdown");
  button.addEventListener("click", () => {
    if (document.querySelector("#sort-dropdown-menu")) {
      closeMenu(env);
    } else {
      openMenu(env);
    }
  });
}

function openMenu(env, selectedId = "relevance", { ignoreSelectedClick = false } = {}) {
  const { document } = env;
  closeMenu(env);
  const wrap = document.querySelector("#sort-wrap");
  const template = document.createElement("template");
  template.innerHTML = sortMenuHtml(selectedId);
  const menu = template.content.firstElementChild;
  menu.addEventListener("click", (event) => {
    const optionButton = event.target.closest?.('[role="option"]');
    if (!optionButton || optionButton.id.endsWith("-value-sort")) {
      return;
    }
    if (ignoreSelectedClick && optionButton.getAttribute("aria-selected") === "true") {
      // Site already considers this option selected: clicking it is a no-op.
      closeMenu(env);
      return;
    }
    const label = optionButton.querySelector(".option-label")?.textContent;
    document.querySelector("#sort-dropdown").setAttribute("aria-label", `Sort products: ${label}`);
    closeMenu(env);
  });
  wrap.append(menu);
  const button = document.querySelector("#sort-dropdown");
  button.setAttribute("aria-expanded", "true");
  button.setAttribute("aria-controls", "sort-dropdown-menu");
  return menu;
}

function closeMenu(env) {
  const { document } = env;
  document.querySelector("#sort-dropdown-menu")?.remove();
  const button = document.querySelector("#sort-dropdown");
  button?.setAttribute("aria-expanded", "false");
  button?.removeAttribute("aria-controls");
}

// --- Live Tesco product list markup ---

function cardHtml({ id, name, unitPrice, clubcardUnitPrice }) {
  const clubcard = clubcardUnitPrice
    ? `<p class="ddsweb-text ddsweb-value-bar__content-subtext obT2Na_subText">(${clubcardUnitPrice})</p>`
    : "";
  return (
    `<li data-testid="${id}">` +
    `<h2><a class="online-components-product-tile-product-link__link" href="https://www.tesco.com/shop/en-GB/products/${id}">${name}</a></h2>` +
    clubcard +
    `<p class="ddsweb-text online-components-product-tile-unit-price__subtext W5RlFW_unitPriceText">${unitPrice}</p>` +
    "</li>"
  );
}

function productListHtml(cards) {
  return `<ul id="list-content" data-testid="dynamic-grid">${cards.map(cardHtml).join("")}</ul>`;
}

function sortedTestIds(env) {
  return [...env.document.querySelectorAll("#list-content > li")].map((li) => li.dataset.testid);
}

function valueOption(env) {
  return env.document.querySelector("#sort-dropdown-menu-option-value-sort");
}

// --- waitForElement (shared utility) ---

test("waitForElement clears timeout after a successful match", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  let called = 0;
  env.hooks.waitForElement(
    'div[data-role="target"]',
    () => {
      called += 1;
      return true;
    },
    30,
  );

  await delay(env.window, 5);
  const target = env.document.createElement("div");
  target.dataset.role = "target";
  env.document.body.append(target);

  await delay(env.window, 60);

  assert.equal(called, 1);
  assert.equal(env.warnings.length, 0);
});

test("waitForElement keeps observing when callback returns false", async (t) => {
  const env = setupDom();
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  let callbackCalls = 0;
  let completeCalls = 0;

  // The selector matches immediately (any div); the callback returning
  // False is what keeps the watcher observing until the target appears.
  env.hooks.waitForElement(
    "div",
    () => {
      callbackCalls += 1;
      if (!env.document.querySelector('div[data-role="target"]')) {
        return false;
      }
      completeCalls += 1;
      return true;
    },
    120,
    { warnOnTimeout: false },
  );

  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 10);

  const target = env.document.createElement("div");
  target.dataset.role = "target";
  env.document.body.append(target);

  await delay(env.window, 40);

  assert.ok(callbackCalls >= 2);
  assert.equal(completeCalls, 1);
});

// --- The /shop/... gate and the listbox sort ---

test("init on a /shop/ URL injects Value into the open menu and sorts by real unit price", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        {
          id: "grahams",
          name: "Graham's Gold Jersey Milk 1 Litre",
          unitPrice: "£1.95/litre",
          clubcardUnitPrice: "£1.65/litre",
        },
        {
          id: "semi",
          name: "Tesco British Semi Skimmed Milk 2.272L, 4 Pints",
          unitPrice: "£0.77/litre",
        },
        {
          id: "creamfields",
          name: "Creamfields Semi Skimmed UHT Milk 1L",
          unitPrice: "£0.65/litre",
        },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);
  setAutoSortSetting(env.window, false);

  env.hooks.init();
  await delay(env.window, 30);

  // Auto-sort off: nothing has been sorted yet on the /shop/... page.
  assert.deepEqual(sortedTestIds(env), ["grahams", "semi", "creamfields"]);
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Relevance",
  );

  const hrefBefore = env.window.location.href;
  openMenu(env);
  await delay(env.window, 30);

  const option = valueOption(env);
  assert.ok(option, "Value option should be injected into the open listbox menu");
  assert.match(option.textContent, /Value \(Unit Price\)/);
  assert.equal(option.getAttribute("role"), "option");

  option.click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, true);
  // Real unit-price order, with the Clubcard price (£1.65/litre) ranked for
  // The Graham's card instead of its £1.95/litre regular price.
  assert.deepEqual(sortedTestIds(env), ["creamfields", "semi", "grahams"]);
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Value (Unit Price)",
  );
  // Value mode is client-side only: Tesco's URL must be untouched.
  assert.equal(env.window.location.href, hrefBefore);
  assert.ok(!env.window.location.href.includes("value-sort"));
  // Menu closed after choosing.
  assert.equal(env.document.querySelector("#sort-dropdown-menu"), null);
});

test("Value option survives menu close and reopen as a single option", async (t) => {
  const env = setupDom(
    sortButtonHtml() + productListHtml([{ id: "a", name: "A", unitPrice: "£2.00/litre" }]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  setAutoSortSetting(env.window, false);

  env.hooks.attemptInjection();
  await delay(env.window, 10);

  openMenu(env);
  await delay(env.window, 30);
  assert.equal(env.document.querySelectorAll("#sort-dropdown-menu-option-value-sort").length, 1);

  closeMenu(env);
  await delay(env.window, 10);
  openMenu(env);
  await delay(env.window, 30);

  assert.equal(
    env.document.querySelectorAll("#sort-dropdown-menu-option-value-sort").length,
    1,
    "reopening must not duplicate the Value option",
  );
});

test("auto-sort sorts on load without opening the menu, and marks Value selected on open", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/litre" },
        { id: "cheap", name: "Cheap", unitPrice: "£0.65/litre" },
        { id: "mid", name: "Mid", unitPrice: "£1.95/litre", clubcardUnitPrice: "£1.65/litre" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  // Default storage behaviour (no stub) is auto-sort on.
  env.hooks.attemptInjection();
  await tick();
  await delay(env.window, 20);

  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "mid", "expensive"]);
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Value (Unit Price)",
  );
  assert.equal(env.window.location.href, SHOP_SEARCH_URL);

  openMenu(env);
  await delay(env.window, 30);

  const option = valueOption(env);
  assert.ok(option, "Value option should appear when the menu opens");
  assert.equal(option.getAttribute("aria-selected"), "true");
  assert.equal(
    env.document
      .querySelector("#sort-dropdown-menu-option-relevance")
      .getAttribute("aria-selected"),
    "false",
    "Relevance must be deselected while Value mode is active",
  );
  // The visible check icon must move with the selection.
  assert.ok(
    option.querySelector('[class*="checkIcon"]').classList.contains("J8_jBG_visible"),
    "Value option should show the check icon while active",
  );
  assert.ok(
    !env.document
      .querySelector("#sort-dropdown-menu-option-relevance [class*='checkIcon']")
      .classList.contains("J8_jBG_visible"),
    "Relevance should lose the check icon while Value mode is active",
  );
});

test("choosing a native option turns Value mode off", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/litre" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/litre" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.attemptInjection();
  await tick();
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);

  openMenu(env);
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-price-ascending").click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false, "native choice must turn Value mode off");
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Price (Low to High)",
  );

  // New products arriving afterwards must not be re-sorted into Value order.
  const list = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = cardHtml({ id: "newest", name: "Newest", unitPrice: "£1.00/litre" });
  list.append(template.content.firstElementChild);
  await delay(env.window, 500);

  assert.deepEqual(sortedTestIds(env), ["expensive", "cheap", "newest"]);
});

test("Value mode survives a React re-render of the menu, button label and products", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  setAutoSortSetting(env.window, false);

  env.hooks.attemptInjection();
  await delay(env.window, 10);
  openMenu(env);
  await delay(env.window, 30);
  valueOption(env).click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);

  // React re-renders: fresh menu (Relevance selected, no Value option),
  // Button label reset, products back in relevance order.
  const list = env.document.querySelector("#list-content");
  const expensive = list.querySelector('[data-testid="expensive"]');
  const cheap = list.querySelector('[data-testid="cheap"]');
  list.append(expensive, cheap);
  env.document
    .querySelector("#sort-dropdown")
    .setAttribute("aria-label", "Sort products: Relevance");
  openMenu(env, "relevance");

  await delay(env.window, 60);

  const option = valueOption(env);
  assert.ok(option, "Value option should be re-injected after the re-render");
  assert.equal(option.getAttribute("aria-selected"), "true");
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Value (Unit Price)",
    "button label should be restored after the re-render",
  );
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);
});

test("observeProductList re-sorts appended products once without a self-trigger loop", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "mid", name: "Mid", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();
  await tick();
  assert.deepEqual(sortedTestIds(env), ["mid", "expensive"]);

  const sortedLogs = () => env.logs.filter((line) => line.includes("Sorted")).length;
  const logsBefore = sortedLogs();

  const list = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = cardHtml({ id: "cheapest", name: "Cheapest", unitPrice: "£1.00/kg" });
  list.append(template.content.firstElementChild);

  await delay(env.window, 1100);

  assert.deepEqual(sortedTestIds(env), ["cheapest", "mid", "expensive"]);
  assert.equal(sortedLogs(), logsBefore + 1, "expected exactly one follow-up sort");
});

test("choosing a native option clears a pending product sort", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "mid", name: "Mid", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.attemptInjection();
  await tick();
  const logsBefore = env.logs.filter((line) => line.includes("Sorted")).length;

  const list = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = cardHtml({ id: "cheapest", name: "Cheapest", unitPrice: "£1.00/kg" });
  list.append(template.content.firstElementChild);

  await delay(env.window, 100);
  openMenu(env);
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-relevance").click();

  await delay(env.window, 500);
  assert.equal(
    env.logs.filter((line) => line.includes("Sorted")).length,
    logsBefore,
    "no extra sort should run after deactivation",
  );
});

test("attemptInjection auto-selects after deferred sort-button discovery", async (t) => {
  const env = setupDom(
    productListHtml([
      { id: "expensive", name: "Expensive", unitPrice: "£4.00/kg" },
      { id: "cheap", name: "Cheap", unitPrice: "£1.00/kg" },
    ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();

  await delay(env.window, 10);
  const template = env.document.createElement("template");
  template.innerHTML = sortButtonHtml();
  env.document.body.prepend(template.content.firstElementChild);

  await delay(env.window, 40);

  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);
});

test("init gates injection on the product list appearing", async (t) => {
  const env = setupDom(sortButtonHtml());
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 10);

  openMenu(env);
  await delay(env.window, 30);
  assert.equal(valueOption(env), null, "should not inject before the product list appears");

  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([{ id: "a", name: "A", unitPrice: "£2.00/kg" }]);
  env.document.body.append(template.content.firstElementChild);
  await delay(env.window, 40);

  assert.ok(valueOption(env), "should inject into the open menu after the product list appears");
});

test("init stays idle on the homepage and arms after SPA navigation to /shop/", async (t) => {
  const env = setupDom("", HOMEPAGE_URL);
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.init();
  await delay(env.window, 10);

  const template = env.document.createElement("template");
  template.innerHTML =
    sortButtonHtml() + productListHtml([{ id: "a", name: "A", unitPrice: "£3.00/kg" }]);
  env.document.body.append(template.content);
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false, "must not arm on the homepage");

  env.window.history.pushState({}, "", "/shop/en-GB/search?query=milk");
  env.document.body.append(env.document.createElement("div"));
  await delay(env.window, 40);

  openMenu(env);
  await delay(env.window, 30);

  assert.ok(valueOption(env), "Value option should be available after navigating to /shop/");
  assert.equal(env.hooks.valueSortActive, true, "auto-sort (default on) should engage");
});

// --- Clubcard extraction (live class names) ---

test("extractUnitPrice uses Clubcard unit price when lower than regular", async (t) => {
  const env = setupDom(
    productListHtml([
      { id: "grahams", name: "Graham's", unitPrice: "£7.00/kg", clubcardUnitPrice: "£6.00/kg" },
    ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const card = env.document.querySelector("#list-content > li");
  const result = env.hooks.extractUnitPrice(card);

  assert.ok(result, "should return a price");
  assert.equal(result.price, 6);
  assert.equal(result.unit, "kg");
});

test("extractUnitPrice uses regular price when no Clubcard present", async (t) => {
  const env = setupDom(productListHtml([{ id: "a", name: "A", unitPrice: "£3.50/kg" }]));
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const card = env.document.querySelector("#list-content > li");
  const result = env.hooks.extractUnitPrice(card);

  assert.ok(result, "should return a price");
  assert.equal(result.price, 3.5);
  assert.equal(result.unit, "kg");
});

test("extractUnitPrice falls back to regular when Clubcard text is unparseable", async (t) => {
  const env = setupDom(
    '<ul id="list-content"><li>' +
      '<p class="ddsweb-value-bar__content-subtext">(save 20%)</p>' +
      '<p class="online-components-product-tile-unit-price__subtext">£5.00/kg</p>' +
      "</li></ul>",
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  const card = env.document.querySelector("#list-content > li");
  const result = env.hooks.extractUnitPrice(card);

  assert.ok(result, "should return regular price as fallback");
  assert.equal(result.price, 5);
  assert.equal(result.unit, "kg");
});

test("sortByUnitPrice ranks Clubcard-discounted items by their lower unit price", async (t) => {
  const env = setupDom(
    productListHtml([
      { id: "regular5", name: "Regular £5", unitPrice: "£5.00/kg" },
      { id: "clubcard", name: "Clubcard", unitPrice: "£7.00/kg", clubcardUnitPrice: "£3.00/kg" },
      { id: "regular4", name: "Regular £4", unitPrice: "£4.00/kg" },
    ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.sortByUnitPrice();

  // Clubcard item (£3.00/kg effective) first, then £4.00, then £5.00.
  assert.deepEqual(sortedTestIds(env), ["clubcard", "regular4", "regular5"]);
});

test("Value sort survives the product list node being replaced by a re-render", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();
  await tick();
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);

  // React replaces the whole list node (sort control untouched): the
  // product observer must not be left watching the detached old node.
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "new-expensive", name: "New expensive", unitPrice: "£4.00/kg" },
    { id: "new-cheap", name: "New cheap", unitPrice: "£1.50/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);

  await delay(env.window, 800);

  assert.deepEqual(sortedTestIds(env), ["new-cheap", "new-expensive"]);
});

// --- Native-sort override (auto-sort must not fight the shop's own sort) ---

test("auto-sort does not override a non-default sortBy already in the URL", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
    "https://www.tesco.com/shop/en-GB/search?query=milk&sortBy=price-ascending",
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });

  env.hooks.attemptInjection();
  await tick();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(sortedTestIds(env), ["expensive", "cheap"]);
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Relevance",
  );
});

test("picking a native sort stays native through same-listing SPA pagination", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.init();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);

  openMenu(env);
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-price-ascending").click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  // SPA pagination within the same listing. The link carries the default
  // sortBy=relevance, which must not count as a fresh choice either way.
  env.window.history.pushState(
    {},
    "",
    "/shop/en-GB/search?query=milk&sortBy=relevance&page=2&count=24",
  );
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "page2-expensive", name: "Page2 expensive", unitPrice: "£4.00/kg" },
    { id: "page2-cheap", name: "Page2 cheap", unitPrice: "£1.50/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, false, "native choice must survive pagination");
  assert.deepEqual(sortedTestIds(env), ["page2-expensive", "page2-cheap"]);
});

test("Value choice survives same-listing pagination carrying a non-default sortBy", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  setAutoSortSetting(env.window, false);

  env.hooks.init();
  await delay(env.window, 30);
  openMenu(env);
  await delay(env.window, 30);
  valueOption(env).click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);

  env.window.history.pushState(
    {},
    "",
    "/shop/en-GB/search?query=milk&sortBy=price-ascending&page=2&count=24",
  );
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "page2-expensive", name: "Page2 expensive", unitPrice: "£4.00/kg" },
    { id: "page2-cheap", name: "Page2 cheap", unitPrice: "£1.50/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "Value choice must survive pagination");
  assert.deepEqual(sortedTestIds(env), ["page2-cheap", "page2-expensive"]);
});

test("auto-sort applies again on a new search after a native pick", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.init();
  await delay(env.window, 30);
  openMenu(env);
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-price-ascending").click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  env.window.history.pushState({}, "", "/shop/en-GB/search?query=bread");
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "loaf-expensive", name: "Loaf expensive", unitPrice: "£3.00/kg" },
    { id: "loaf-cheap", name: "Loaf cheap", unitPrice: "£1.00/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "auto-sort should apply on the new search");
  assert.deepEqual(sortedTestIds(env), ["loaf-cheap", "loaf-expensive"]);
});

// --- Listing key: incidental tracking params must not reset the listing ---

test("native pick stays native when pagination URL carries a _gl tracking param", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.init();
  await delay(env.window, 30);
  openMenu(env);
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-price-ascending").click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, false);

  // Real Tesco page-2 URL shape, tracking param and fragment included.
  env.window.history.pushState(
    {},
    "",
    "/shop/en-GB/search?query=milk&sortBy=relevance&page=2&count=24&_gl=1*abc#top",
  );
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "page2-expensive", name: "Page2 expensive", unitPrice: "£4.00/kg" },
    { id: "page2-cheap", name: "Page2 cheap", unitPrice: "£1.50/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, false, "_gl must not reset the listing lock");
  assert.deepEqual(sortedTestIds(env), ["page2-expensive", "page2-cheap"]);
});

test("Value pick survives pagination URL with _gl under a non-default sortBy", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  setAutoSortSetting(env.window, false);

  env.hooks.init();
  await delay(env.window, 30);
  openMenu(env);
  await delay(env.window, 30);
  valueOption(env).click();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);

  env.window.history.pushState(
    {},
    "",
    "/shop/en-GB/search?query=milk&sortBy=price-ascending&page=2&count=24&_gl=1*xyz#top",
  );
  const oldList = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = productListHtml([
    { id: "page2-expensive", name: "Page2 expensive", unitPrice: "£4.00/kg" },
    { id: "page2-cheap", name: "Page2 cheap", unitPrice: "£1.50/kg" },
  ]);
  oldList.replaceWith(template.content.firstElementChild);
  env.document.body.append(env.document.createElement("div"));

  await delay(env.window, 800);

  assert.equal(env.hooks.valueSortActive, true, "_gl must not drop the Value choice");
  assert.deepEqual(sortedTestIds(env), ["page2-cheap", "page2-expensive"]);
});

// --- Default pick restore: site does nothing, extension must restore ---

test("picking Relevance while Value is active restores site order and label", async (t) => {
  const env = setupDom(
    sortButtonHtml() +
      productListHtml([
        { id: "expensive", name: "Expensive", unitPrice: "£5.00/kg" },
        { id: "cheap", name: "Cheap", unitPrice: "£2.00/kg" },
      ]),
  );
  t.after(() => {
    env.hooks.resetObservers();
    env.dom.window.close();
  });
  installFakeReact(env);

  env.hooks.init();
  await delay(env.window, 30);
  assert.equal(env.hooks.valueSortActive, true);
  assert.deepEqual(sortedTestIds(env), ["cheap", "expensive"]);
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Value (Unit Price)",
  );

  // Tesco already thinks Relevance is selected: clicking it does nothing
  // on the site side (no re-render, no label change).
  openMenu(env, "relevance", { ignoreSelectedClick: true });
  await delay(env.window, 30);
  env.document.querySelector("#sort-dropdown-menu-option-relevance").click();
  await delay(env.window, 30);

  assert.equal(env.hooks.valueSortActive, false);
  assert.deepEqual(
    sortedTestIds(env),
    ["expensive", "cheap"],
    "products must return to site-rendered order",
  );
  assert.equal(
    env.document.querySelector("#sort-dropdown").getAttribute("aria-label"),
    "Sort products: Relevance",
  );

  // Selected state in a reopened menu reflects the pick.
  openMenu(env, "relevance");
  await delay(env.window, 30);
  assert.equal(
    env.document
      .querySelector("#sort-dropdown-menu-option-relevance")
      .getAttribute("aria-selected"),
    "true",
  );
  assert.equal(valueOption(env).getAttribute("aria-selected"), "false");
  closeMenu(env);

  // Load-more arrivals after restore stay in site order (appended last).
  const list = env.document.querySelector("#list-content");
  const template = env.document.createElement("template");
  template.innerHTML = cardHtml({ id: "newest", name: "Newest", unitPrice: "£1.00/kg" });
  list.append(template.content.firstElementChild);
  await delay(env.window, 500);
  assert.deepEqual(sortedTestIds(env), ["expensive", "cheap", "newest"]);
});
