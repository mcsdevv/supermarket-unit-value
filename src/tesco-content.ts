import {
  VALUE_OPTION_ID,
  compareByUnitPrice,
  getAutoSortSetting,
  listingKeyForUrl,
  mergeSiteOrder,
  nativeSortLockedForUrl,
  normalizePrice,
  parseUnitPrice,
  restoreSiteOrder,
  waitForElement,
} from "./shared";
import type { SortableProduct } from "./types";

(function () {
  "use strict";

  const LOG_PREFIX = "[Tesco Unit Value]" as const;
  const VALUE_OPTION_TEXT = "Value (Unit Price)" as const;
  let valueSortActive = false;
  // Native-sort lock for the current listing (see shared.ts).
  const SORT_PARAM = "sortBy";
  const SORT_DEFAULT = "relevance";
  const SEARCH_PARAM = "query";
  let nativeSortLocked = false;
  let listingKey = "";
  // Site-rendered order, captured before Value sorting rearranges cards.
  let siteOrder: HTMLLIElement[] = [];

  // --- Selectors ---
  const UNIT_PRICE_SELECTOR = '[class*="price__subtext"]';
  const CLUBCARD_UNIT_PRICE_SELECTOR = '[class*="value-bar__content-subtext"]';
  const PRODUCT_LIST_SELECTORS = ['[data-auto="product-list"]', "#list-content", "ul.product-list"];
  // Tesco's sort control is now a DDS listbox button + menu, not a <select>.
  // The button (#sort-dropdown) opens a listbox menu (#sort-dropdown-menu)
  // Containing button[role="option"] children (ids ...-option-<value>).
  // The only <select> left on PLPs is the result-count page-size selector.
  // There is therefore no native sort <select> path to keep.
  const SORT_BUTTON_SELECTOR = '#sort-dropdown, [data-testid="sort-dropdown"]';
  const SORT_MENU_SELECTOR = "#sort-dropdown-menu";
  const VALUE_OPTION_ELEMENT_ID = `sort-dropdown-menu-option-${VALUE_OPTION_ID}`;

  // --- Extraction ---

  function parseAndNormalize(text: string) {
    const parsed = parseUnitPrice(text);
    if (!parsed) {
      return null;
    }
    return normalizePrice(parsed.price, parsed.unit, LOG_PREFIX);
  }

  function extractUnitPrice(card: Element) {
    const regularEl = card.querySelector(UNIT_PRICE_SELECTOR);
    const clubcardEl = card.querySelector(CLUBCARD_UNIT_PRICE_SELECTOR);

    const regularPrice = regularEl ? parseAndNormalize(regularEl.textContent ?? "") : null;
    const clubcardPrice = clubcardEl
      ? parseAndNormalize(clubcardEl.textContent?.replaceAll(/[()]/g, "") ?? "")
      : null;

    if (clubcardPrice && regularPrice) {
      if (clubcardPrice.unit === regularPrice.unit) {
        return clubcardPrice.price <= regularPrice.price ? clubcardPrice : regularPrice;
      }
      return clubcardPrice;
    }

    return clubcardPrice ?? regularPrice ?? null;
  }

  // --- DOM finders ---

  function findSortButton(): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(SORT_BUTTON_SELECTOR);
  }

  function getSortMenu(): Element | null {
    return document.querySelector(SORT_MENU_SELECTOR);
  }

  function updateSortButtonLabel(text: string): void {
    findSortButton()?.setAttribute("aria-label", `Sort products: ${text}`);
  }

  function getProductList(): HTMLElement | null {
    for (const selector of PRODUCT_LIST_SELECTORS) {
      const el = document.querySelector<HTMLElement>(selector);
      if (el) {
        return el;
      }
    }
    return null;
  }

  function getProductCards(list: HTMLElement): HTMLLIElement[] {
    return [...list.querySelectorAll<HTMLLIElement>(":scope > li")];
  }

  // --- Sorting ---

  let productObserver: MutationObserver | null = null;
  let productSortTimeout: ReturnType<typeof setTimeout> | null = null;

  function clearPendingProductSort(): void {
    if (productSortTimeout !== null) {
      clearTimeout(productSortTimeout);
      productSortTimeout = null;
    }
  }

  function deactivateValueSort(): void {
    valueSortActive = false;
    clearPendingProductSort();
    if (productObserver) {
      productObserver.disconnect();
      productObserver = null;
    }
  }

  function sortByUnitPrice(): void {
    const list = getProductList();
    if (!list) {
      console.error(`${LOG_PREFIX} Product list not found`);
      return;
    }

    const cards = getProductCards(list);
    if (cards.length === 0) {
      console.warn(`${LOG_PREFIX} No product cards found`);
      return;
    }

    siteOrder = mergeSiteOrder(siteOrder, cards);

    const sortable: SortableProduct[] = cards.map((card) => ({
      element: card,
      priceInfo: extractUnitPrice(card),
    }));

    sortable.sort((a, b) => compareByUnitPrice(a.priceInfo, b.priceInfo));

    // Pause observation while reordering to avoid self-triggered loops.
    const observerToResume = valueSortActive ? productObserver : null;
    if (observerToResume) {
      observerToResume.disconnect();
    }

    try {
      for (const item of sortable) {
        list.append(item.element);
      }
    } finally {
      if (observerToResume && valueSortActive) {
        observerToResume.observe(document.body, { childList: true, subtree: true });
      }
    }

    console.log(`${LOG_PREFIX} Sorted ${sortable.length} products by unit price`);
  }

  function activateValueSort(): void {
    valueSortActive = true;
    updateSortButtonLabel(VALUE_OPTION_TEXT);
    sortByUnitPrice();
    observeProductList();
  }

  // --- Observers ---

  function observeProductList(): void {
    if (productObserver) {
      productObserver.disconnect();
      productObserver = null;
    }

    const list = getProductList();
    if (!list) {
      return;
    }
    clearPendingProductSort();

    // Body-level observer: React may replace the whole list node on re-render.
    // An observer on the old node would watch a detached subtree forever.
    // Re-query the current list per batch and react only to its mutations.
    productObserver = new MutationObserver((mutations) => {
      if (!valueSortActive) {
        return;
      }
      const currentList = getProductList();
      if (!currentList) {
        return;
      }
      const hasNewProducts = mutations.some((m) => {
        if (m.type !== "childList" || m.addedNodes.length === 0) {
          return false;
        }
        if (m.target === currentList || currentList.contains(m.target as Node)) {
          return true;
        }
        return [...m.addedNodes].some(
          (n) => n === currentList || (n instanceof Element && n.contains(currentList)),
        );
      });
      if (!hasNewProducts) {
        return;
      }

      // Throttle, do not debounce: streaming renders keep mutating the grid
      // For a while, and resetting the timer on every batch would starve
      // The sort entirely. One scheduled sort covers the whole burst.
      if (productSortTimeout !== null) {
        return;
      }
      productSortTimeout = setTimeout(() => {
        productSortTimeout = null;
        if (valueSortActive) {
          sortByUnitPrice();
        }
      }, 300);
    });

    productObserver.observe(document.body, { childList: true, subtree: true });
  }

  // --- Listbox menu injection ---

  // Adds (or refreshes) the Value option in the currently open menu.
  // Cloning a native option button keeps classes and the check icon matching.
  // Returns false when the menu is closed or absent.
  function injectValueOption(): boolean {
    const menu = getSortMenu();
    if (!menu) {
      return false;
    }

    let option = menu.querySelector<HTMLElement>(`#${VALUE_OPTION_ELEMENT_ID}`);
    if (!option) {
      const template = menu.querySelector<HTMLElement>('[role="option"]');
      if (!template) {
        return false;
      }
      option = template.cloneNode(true) as HTMLElement;
      option.id = VALUE_OPTION_ELEMENT_ID;

      // Replace the native label text on the trailing text leaf.
      // The check icon span is empty or an SVG, so the last text-bearing
      // Leaf is the option label.
      const leaves = [...option.querySelectorAll("*")].filter(
        (el) => el.childElementCount === 0 && el.textContent?.trim(),
      );
      const labelEl = leaves.at(-1);
      if (labelEl) {
        labelEl.textContent = VALUE_OPTION_TEXT;
      } else {
        const span = document.createElement("span");
        span.textContent = VALUE_OPTION_TEXT;
        option.append(span);
      }

      // The clone inherits the template's keyboard-focus styling.
      // Focus management belongs to Tesco, so drop it from our option.
      for (const el of [option, ...option.querySelectorAll("*")]) {
        const stale = Array.from(el.classList).filter((cls) => cls.includes("keyboardFocused"));
        el.classList.remove(...stale);
      }

      menu.append(option);
      console.log(`${LOG_PREFIX} Injected "${VALUE_OPTION_TEXT}" sort option`);
    }

    option.setAttribute("aria-selected", valueSortActive ? "true" : "false");
    if (valueSortActive) {
      for (const native of menu.querySelectorAll('[role="option"]')) {
        if (native.id !== VALUE_OPTION_ELEMENT_ID) {
          native.setAttribute("aria-selected", "false");
        }
      }
    }
    syncCheckIcons(menu);
    return true;
  }

  // Tesco shows the check icon via a "*_visible" class on the icon span,
  // toggled by its own render. Keep it in step with aria-selected, which we
  // manage for the Value option. The class name is derived from whichever
  // option currently shows it, so hash changes in the prefix still work.
  function syncCheckIcons(menu: Element): void {
    const icons = [...menu.querySelectorAll('[class*="checkIcon"]')];
    const visibleClass = icons
      .flatMap((icon) => [...icon.classList])
      .find((cls) => cls.includes("visible"));
    if (!visibleClass) {
      return;
    }
    for (const icon of icons) {
      const option = icon.closest('[role="option"]');
      icon.classList.toggle(visibleClass, option?.getAttribute("aria-selected") === "true");
    }
  }

  // Restores Value state after React re-renders.
  // Re-injects the option into a fresh menu and re-applies the button label.
  // Mutations only happen when state is actually wrong, so syncing converges.
  function syncSortMenu(): void {
    let restored = false;
    if (valueSortActive) {
      const button = findSortButton();
      const expectedLabel = `Sort products: ${VALUE_OPTION_TEXT}`;
      if (button && button.getAttribute("aria-label") !== expectedLabel) {
        button.setAttribute("aria-label", expectedLabel);
        restored = true;
      }
    }

    injectValueOption();

    // A re-render that reset the button label may also have reset product order.
    // Re-sort once when restoring it.
    // A freshly opened menu missing our option is injection, not a re-render.
    // Product order is already correct then, so no sort is needed.
    // After restoration the next sync finds the label right and skips sorting.
    if (restored) {
      sortByUnitPrice();
    }
  }

  let menuObserver: MutationObserver | null = null;

  function observeSortMenu(): void {
    if (menuObserver) {
      menuObserver.disconnect();
    }

    let syncScheduled = false;
    menuObserver = new MutationObserver(() => {
      if (syncScheduled) {
        return;
      }
      syncScheduled = true;
      queueMicrotask(() => {
        syncScheduled = false;
        syncSortMenu();
      });
    });

    // Body-level observer is required.
    // React owns the menu and may replace the button, the menu, or any ancestor.
    menuObserver.observe(document.body, { childList: true, subtree: true });
  }

  // Delegated capture-phase handling survives menu re-renders.
  // The listener lives on document, not on the React-owned option buttons.
  // Value clicks are stopped before Tesco's handlers run.
  // A bogus sortBy=value-sort can therefore never leak into Tesco URLs.
  // Pagination and filter links carry Tesco's real sortBy values.
  let menuClickBound = false;

  // Picking the option Tesco already has selected (usually the default)
  // Makes Tesco do nothing: no re-render, label untouched. Put the
  // Products back in site order and show the picked option ourselves.
  // For other picks Tesco re-renders right after, overwriting this.
  function restoreTescoSiteState(pickedOption: Element, menu: Element): void {
    const list = getProductList();
    if (list) {
      restoreSiteOrder(mergeSiteOrder(siteOrder, getProductCards(list)));
    }

    for (const option of menu.querySelectorAll('[role="option"]')) {
      option.setAttribute("aria-selected", option === pickedOption ? "true" : "false");
    }
    syncCheckIcons(menu);

    const label =
      pickedOption.querySelector(".option-label")?.textContent?.trim() ||
      pickedOption.textContent?.trim();
    if (label) {
      updateSortButtonLabel(label);
    }
  }

  function onSortMenuClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    const option = target?.closest?.('[role="option"]');
    if (!option) {
      return;
    }
    const menu = getSortMenu();
    if (!menu || !menu.contains(option)) {
      return;
    }

    if (option.id === VALUE_OPTION_ELEMENT_ID) {
      nativeSortLocked = false;
      event.stopImmediatePropagation();
      event.preventDefault();
      activateValueSort();
      syncSortMenu();
      const button = findSortButton();
      if (button?.getAttribute("aria-expanded") === "true") {
        button.click();
      }
    } else {
      nativeSortLocked = true;
      const wasValueActive = valueSortActive;
      deactivateValueSort();
      if (wasValueActive) {
        restoreTescoSiteState(option, menu);
      }
    }
  }

  // --- Attempt injection ---

  let stopSortWatchers: (() => void) | null = null;
  let stopProductListWatch: (() => void) | null = null;

  function bindSortDropdown(source: string): void {
    console.log(`${LOG_PREFIX} Sort dropdown ${source}`);

    if (!listingKey) {
      seedNativeLock(new URL(document.location.href));
    }

    if (!menuClickBound) {
      document.addEventListener("click", onSortMenuClick, true);
      menuClickBound = true;
    }
    observeSortMenu();

    void (async () => {
      const autoSort = await getAutoSortSetting();
      if (autoSort && !valueSortActive && !nativeSortLocked) {
        activateValueSort();
      }
    })();
  }

  function attemptInjection(): void {
    if (stopSortWatchers) {
      stopSortWatchers();
      stopSortWatchers = null;
    }

    if (findSortButton()) {
      bindSortDropdown("found immediately");
      return;
    }

    console.log(`${LOG_PREFIX} Sort dropdown not found, watching for it...`);
    stopSortWatchers = waitForElement(
      SORT_BUTTON_SELECTOR,
      () => {
        if (!findSortButton()) {
          return false;
        }
        if (stopSortWatchers) {
          stopSortWatchers();
          stopSortWatchers = null;
        }
        bindSortDropdown("found via sort button selector");
        return true;
      },
      10_000,
      { logPrefix: LOG_PREFIX },
    );
  }

  // --- Init ---

  function isGroceriesPage(): boolean {
    const { pathname } = document.location;
    // Live PLP URLs are /shop/en-GB/... (search, browse, category);
    // /groceries/... is the legacy prefix that now resolves there.
    return (
      pathname.startsWith("/groceries") || pathname.startsWith("/shop/") || pathname === "/shop"
    );
  }

  function resetState(): void {
    siteOrder = [];
    deactivateValueSort();
    if (menuObserver) {
      menuObserver.disconnect();
      menuObserver = null;
    }
    if (menuClickBound) {
      document.removeEventListener("click", onSortMenuClick, true);
      menuClickBound = false;
    }
    if (stopSortWatchers) {
      stopSortWatchers();
      stopSortWatchers = null;
    }
    if (stopProductListWatch) {
      stopProductListWatch();
      stopProductListWatch = null;
    }
  }

  function startProductListWatch(productListSelector: string): void {
    stopProductListWatch = waitForElement(productListSelector, () => attemptInjection(), 10_000, {
      logPrefix: LOG_PREFIX,
    });
  }

  function seedNativeLock(url: URL): void {
    listingKey = listingKeyForUrl(url, SEARCH_PARAM);
    nativeSortLocked = nativeSortLockedForUrl(url, SORT_PARAM, SORT_DEFAULT);
  }

  function init(): void {
    const loc = document.location;
    console.log(`${LOG_PREFIX} Initializing on ${loc.href}`);

    seedNativeLock(new URL(loc.href));

    const productListSelector = PRODUCT_LIST_SELECTORS.join(", ");

    // Skip product-list watching on non-groceries pages.
    // The SPA observer still starts below and arms on navigation in.
    if (isGroceriesPage()) {
      startProductListWatch(productListSelector);
    }

    let lastUrl = loc.href;

    new MutationObserver(() => {
      if (loc.href !== lastUrl) {
        lastUrl = loc.href;
        console.log(`${LOG_PREFIX} SPA navigation to ${loc.href}`);
        const url = new URL(loc.href);
        const newKey = listingKeyForUrl(url, SEARCH_PARAM);
        if (newKey !== listingKey) {
          listingKey = newKey;
          nativeSortLocked = nativeSortLockedForUrl(url, SORT_PARAM, SORT_DEFAULT);
          resetState();
          if (isGroceriesPage()) {
            startProductListWatch(productListSelector);
          }
        }
        // Same listing (pagination / sort change): keep locked and
        // Value-active state. Observers are body-level and the click
        // Delegation lives on document, so they survive the re-render.
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (globalThis.__TESCO_VALUE_SORT_TEST_MODE__) {
    globalThis.__TESCO_VALUE_SORT_TEST_HOOKS__ = {
      VALUE_OPTION_ID,
      attemptInjection,
      findSortButton,
      getSortMenu,
      getProductList,
      init,
      injectValueOption,
      observeProductList,
      resetObservers: resetState,
      updateSortButtonLabel,
      extractUnitPrice,
      sortByUnitPrice,
      get valueSortActive() {
        return valueSortActive;
      },
      set valueSortActive(v: boolean) {
        valueSortActive = v;
      },
      waitForElement,
    };
    return;
  }

  init();
})();
