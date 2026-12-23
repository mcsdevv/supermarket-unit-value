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

  const LOG_PREFIX = "[Sainsburys Unit Value]" as const;
  const VALUE_OPTION_TEXT = "Value (Unit Price)" as const;
  let valueSortActive = false;
  // Native-sort lock for the current listing (see shared.ts).
  const SORT_PARAM = "sort";
  const SORT_DEFAULT = "-relevance";
  const SEARCH_PARAM = "searchTerm";
  let nativeSortLocked = false;
  let listingKey = "";
  // Site-rendered order, captured before Value sorting rearranges wrappers.
  let siteOrder: HTMLElement[] = [];

  // --- Selectors ---
  // Live gw-* markup: the product grid is a div.
  // Its children are tracking-product-view wrappers around gw-product-cards.
  // The old gol-ui ul.ln-o-grid / pt-unit-price markup redirects here.
  const RETAIL_UNIT_PRICE_SELECTOR =
    '[data-testid="gw-product-retail-price"] .ds-c-price__price-per-unit';
  const CONTEXTUAL_UNIT_PRICE_SELECTOR =
    '[data-testid="gw-product-contextual-price"] .ds-c-price__price-per-unit';
  const PRODUCT_LIST_SELECTOR = '[data-testid="product-grid"]';
  const PRODUCT_CARD_WRAPPER_SELECTOR = ':scope > [data-testid="tracking-product-view"]';

  // --- Extraction ---

  function parseAndNormalize(text: string) {
    const parsed = parseUnitPrice(text);
    if (!parsed) {
      return null;
    }
    return normalizePrice(parsed.price, parsed.unit, LOG_PREFIX);
  }

  function extractUnitPrice(card: Element) {
    const retailEl = card.querySelector(RETAIL_UNIT_PRICE_SELECTOR);
    const contextualEl = card.querySelector(CONTEXTUAL_UNIT_PRICE_SELECTOR);

    const retailPrice = retailEl ? parseAndNormalize(retailEl.textContent ?? "") : null;
    const contextualPrice = contextualEl ? parseAndNormalize(contextualEl.textContent ?? "") : null;

    // Rank by the lower of Nectar (contextual) and retail when units match.
    // This mirrors Tesco's Clubcard handling.
    if (contextualPrice && retailPrice) {
      if (contextualPrice.unit === retailPrice.unit) {
        return contextualPrice.price <= retailPrice.price ? contextualPrice : retailPrice;
      }
      return contextualPrice;
    }

    return contextualPrice ?? retailPrice ?? null;
  }

  // --- DOM finders ---

  function findSortDropdown(): HTMLSelectElement | null {
    // Strategy 1: live gw toolbar sort select
    let select = document.querySelector<HTMLSelectElement>(
      '[data-testid="gw-product-toolbar-sort"] select.ds-c-select__select',
    );
    if (select) {
      return select;
    }

    // Strategy 2: "Sort by" label association
    const labels = document.querySelectorAll("label");
    for (const label of labels) {
      if (label.textContent?.trim().toLowerCase() === "sort by") {
        const container = label.closest("div.ds-c-select") ?? label.parentElement;
        if (container) {
          select = container.querySelector<HTMLSelectElement>("select");
          if (select) {
            return select;
          }
        }
      }
    }

    // Strategy 3: select with Sainsbury's sort option values
    const selects = document.querySelectorAll<HTMLSelectElement>("select");
    for (const sel of selects) {
      const values = new Set([...sel.options].map((o) => o.value));
      if (values.has("-relevance") || values.has("price")) {
        return sel;
      }
    }

    return null;
  }

  function getProductList(): HTMLElement | null {
    return document.querySelector<HTMLElement>(PRODUCT_LIST_SELECTOR);
  }

  // After SPA navigation the results can be split across two product-grid
  // Elements (15 + 45 cards observed live). Sorting must cover all of them.
  function getProductLists(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(PRODUCT_LIST_SELECTOR)];
  }

  function getProductCards(list: HTMLElement): HTMLElement[] {
    // Only card wrappers inside the product grid are returned.
    // Wrappers without a gw-product-card are excluded.
    // Non-card grid children (ads, frequently-bought rows) are left alone.
    // Cards in carousels outside the grid never match.
    return [...list.querySelectorAll<HTMLElement>(PRODUCT_CARD_WRAPPER_SELECTOR)].filter(
      (wrapper) => wrapper.querySelector('[data-testid="gw-product-card"]'),
    );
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

  // Inline styles we add for the split-grid CSS ordering, snapshotted per
  // element so Value-off restores the page exactly as React rendered it.
  const recordedStyles = new Map<Element, string | null>();

  function recordStyle(element: Element): void {
    if (!recordedStyles.has(element)) {
      recordedStyles.set(element, element.getAttribute("style"));
    }
  }

  function restoreListStyles(): void {
    for (const [element, style] of recordedStyles) {
      if (style === null) {
        element.removeAttribute("style");
      } else {
        element.setAttribute("style", style);
      }
    }
    recordedStyles.clear();
  }

  // Transform offsets are measured once; card heights still settle as
  // Images load, shifting rows. A bounded settle loop re-measures until
  // Row tops stop changing (restore+sort+transform in one synchronous
  // Block, so no flicker between iterations).
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let settleAttempt = 0;
  let settleSignature = "";

  function clearSettleTimer(): void {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    settleAttempt = 0;
  }

  function deactivateValueSort(): void {
    valueSortActive = false;
    clearSettleTimer();
    restoreListStyles();
    clearPendingProductSort();
    if (productObserver) {
      productObserver.disconnect();
      productObserver = null;
    }
  }

  // Picking the option the site already has selected (usually the default)
  // Makes the site do nothing: no re-render. Put wrappers back in site
  // Order inside their own parents and reassign grid areas to match.
  // For other picks the site re-renders right after, overwriting this.
  function restoreSainsburysSiteState(): void {
    const current = getProductLists().flatMap((list) => getProductCards(list));
    restoreSiteOrder(mergeSiteOrder(siteOrder, current));
    for (const list of getProductLists()) {
      getProductCards(list).forEach((wrapper, index) => {
        wrapper.style.gridArea = `item${index}`;
      });
    }
  }

  // Split grids (two product-grid siblings after SPA navigation) hold one
  // Logical result set, but React owns every wrapper subtree: a wrapper
  // Must never change parent, or React's later removeChild/insertBefore
  // Against the original parent throws NotFoundError. So: sort within
  // Each grid by appending inside its own parent (below), then translate
  // Misplaced wrappers onto their global-rank cells. Transforms move only
  // Paint, never DOM parentage, and are removed on deactivate.
  // Sorted row tops of the given cards: equality across sorts means row
  // Positions stopped drifting while images settled.
  function rowTopsSignature(elements: Iterable<HTMLElement>): string {
    const tops = [...elements].map((element) => Math.round(element.getBoundingClientRect().top));
    tops.sort((a, b) => a - b);
    return tops.join(",");
  }

  function applyCrossGridTransforms(
    perList: { list: HTMLElement; cards: HTMLElement[] }[],
    sortable: SortableProduct[],
  ): void {
    const rectByElement = new Map<Element, DOMRect>();
    for (const { cards } of perList) {
      for (const card of cards) {
        rectByElement.set(card, card.getBoundingClientRect());
      }
    }
    // Target cells in global order: each grid contributes as many cells as
    // It has cards (the split the site rendered), occupied post-sort by
    // That grid's own wrappers in DOM order.
    const cellRects: DOMRect[] = [];
    for (const { list } of perList) {
      for (const occupant of getProductCards(list)) {
        cellRects.push(rectByElement.get(occupant) ?? occupant.getBoundingClientRect());
      }
    }

    settleSignature = rowTopsSignature(sortable.map((item) => item.element));
    sortable.forEach((item, rank) => {
      const target = cellRects[rank];
      const rect = rectByElement.get(item.element);
      if (!target || !rect) {
        return;
      }
      const dx = Math.round(target.left - rect.left);
      const dy = Math.round(target.top - rect.top);
      if (dx !== 0 || dy !== 0) {
        recordStyle(item.element);
        item.element.style.transform = `translate(${dx}px, ${dy}px)`;
      }
    });
  }

  function settleCheck(): void {
    settleTimer = null;
    if (!valueSortActive || recordedStyles.size === 0) {
      return;
    }
    restoreListStyles();
    const signature = rowTopsSignature(getProductLists().flatMap((list) => getProductCards(list)));
    const stable = signature === settleSignature;
    if (stable || settleAttempt >= 3) {
      settleAttempt = 0;
      sortByUnitPrice(true);
      return;
    }
    settleAttempt += 1;
    sortByUnitPrice();
  }

  function sortByUnitPrice(skipSettleReschedule = false): void {
    const lists = getProductLists();
    if (lists.length === 0) {
      console.error(`${LOG_PREFIX} Product list not found`);
      return;
    }

    const perList = lists
      .map((list) => ({ list, cards: getProductCards(list) }))
      .filter(({ cards }) => cards.length > 0);
    const cards = perList.flatMap(({ cards: listCards }) => listCards);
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

    // Clear transforms from a previous sort so rects measure true layout.
    restoreListStyles();

    // Pause observation while reordering to avoid self-triggered loops.
    const observerToResume = valueSortActive ? productObserver : null;
    if (observerToResume) {
      observerToResume.disconnect();
    }

    try {
      // Sort within each grid by appending inside its own parent only.
      // Each wrapper is pinned by an inline grid-area, so appending alone
      // Would not move it visually: reassign areas in that grid's order.
      // Only card wrappers are touched; ad/freq cells keep theirs.
      for (const { list } of perList) {
        const own = sortable.filter((item) => item.element.parentElement === list);
        own.forEach((item, index) => {
          item.element.style.gridArea = `item${index}`;
          list.append(item.element);
        });
      }
    } finally {
      if (observerToResume && valueSortActive) {
        observerToResume.observe(document.body, { childList: true, subtree: true });
      }
    }

    if (perList.length > 1) {
      applyCrossGridTransforms(perList, sortable);
      if (!skipSettleReschedule) {
        clearSettleTimer();
        settleTimer = setTimeout(settleCheck, 1000);
      }
    }

    console.log(`${LOG_PREFIX} Sorted ${sortable.length} products by unit price`);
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

    // Body-level observer: React may replace the whole grid node on re-render.
    // An observer on the old node would watch a detached subtree forever.
    // Re-query the current grid per batch and react only to its mutations.
    productObserver = new MutationObserver((mutations) => {
      if (!valueSortActive) {
        return;
      }
      const currentLists = getProductLists();
      if (currentLists.length === 0) {
        return;
      }
      const inAnyList = (node: Node) =>
        currentLists.some((list) => list === node || list.contains(node));
      const hasNewProducts = mutations.some((m) => {
        if (m.type !== "childList" || m.addedNodes.length === 0) {
          return false;
        }
        if (inAnyList(m.target as Node)) {
          return true;
        }
        return [...m.addedNodes].some(
          (n) => inAnyList(n) || (n instanceof Element && currentLists.some((l) => n.contains(l))),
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

  // --- Injection ---

  const boundSelects = new WeakSet<HTMLSelectElement>();

  function injectValueOption(
    select: HTMLSelectElement,
    { autoActivate = true }: { autoActivate?: boolean } = {},
  ): void {
    const hasValueOption = Boolean(select.querySelector(`option[value="${VALUE_OPTION_ID}"]`));
    if (!hasValueOption) {
      const option = document.createElement("option");
      option.value = VALUE_OPTION_ID;
      option.textContent = VALUE_OPTION_TEXT;
      select.append(option);
      console.log(`${LOG_PREFIX} Injected "${VALUE_OPTION_TEXT}" sort option`);
    }

    if (!boundSelects.has(select)) {
      select.addEventListener(
        "change",
        (e) => {
          if (select.value === VALUE_OPTION_ID) {
            nativeSortLocked = false;
            valueSortActive = true;
            e.stopImmediatePropagation();
            e.preventDefault();
            sortByUnitPrice();
            observeProductList();
          } else {
            nativeSortLocked = true;
            const wasValueActive = valueSortActive;
            deactivateValueSort();
            if (wasValueActive) {
              restoreSainsburysSiteState();
            }
          }
        },
        true,
      );
      boundSelects.add(select);
    }

    if (autoActivate && !valueSortActive && !nativeSortLocked) {
      void (async () => {
        const autoSort = await getAutoSortSetting();
        if (!autoSort || valueSortActive) {
          return;
        }
        valueSortActive = true;
        select.value = VALUE_OPTION_ID;
        sortByUnitPrice();
        observeProductList();
      })();
    }
  }

  // --- Attempt injection ---

  const SORT_SELECT_SELECTOR =
    '[data-testid="gw-product-toolbar-sort-element"], [data-testid="gw-product-toolbar-sort"] select, select.ds-c-select__select';

  let stopSortWatchers: (() => void) | null = null;
  let stopProductListWatch: (() => void) | null = null;

  let resizeBound = false;
  let resizeTimeout: ReturnType<typeof setTimeout> | null = null;

  function bindSortDropdown(select: HTMLSelectElement, source: string): void {
    console.log(`${LOG_PREFIX} Sort dropdown ${source}`);
    if (!resizeBound) {
      resizeBound = true;
      window.addEventListener("resize", () => {
        if (!valueSortActive || recordedStyles.size === 0) {
          return;
        }
        if (resizeTimeout !== null) {
          clearTimeout(resizeTimeout);
        }
        resizeTimeout = setTimeout(() => {
          resizeTimeout = null;
          if (valueSortActive) {
            sortByUnitPrice();
          }
        }, 200);
      });
    }
    injectValueOption(select);
    observeSelectRerender(select);

    // Rebinding after SPA navigation/pagination while Value mode is active.
    // The SPA handler preserves the flag, so restore the selection here.
    // Re-sort instead of waiting for the next mutation.
    if (valueSortActive) {
      select.value = VALUE_OPTION_ID;
      sortByUnitPrice();
      observeProductList();
    }
  }

  function watchForSortDropdown(): void {
    let stopSpecificWatch = (): void => {};
    let stopFallbackWatch = (): void => {};

    stopSortWatchers = () => {
      stopSpecificWatch();
      stopFallbackWatch();
      stopSortWatchers = null;
    };

    const tryInject = (source: string): boolean => {
      const dropdown = findSortDropdown();
      if (!dropdown) {
        return false;
      }

      if (stopSortWatchers) {
        stopSortWatchers();
      }
      bindSortDropdown(dropdown, `found via ${source}`);
      return true;
    };

    stopSpecificWatch = waitForElement(
      SORT_SELECT_SELECTOR,
      () => tryInject("sort selector"),
      10_000,
      { logPrefix: LOG_PREFIX },
    );

    stopFallbackWatch = waitForElement("select", () => tryInject("select fallback"), 10_000, {
      warnOnTimeout: false,
      logPrefix: LOG_PREFIX,
    });
  }

  function attemptInjection(): void {
    if (stopSortWatchers) {
      stopSortWatchers();
      stopSortWatchers = null;
    }

    const select = findSortDropdown();
    if (select) {
      bindSortDropdown(select, "found immediately");
      return;
    }

    console.log(`${LOG_PREFIX} Sort dropdown not found, watching for it...`);
    watchForSortDropdown();
  }

  // Re-inject if React re-renders the <select> and removes our option
  let selectObserver: MutationObserver | null = null;

  function observeSelectRerender(select: HTMLSelectElement): void {
    if (selectObserver) {
      selectObserver.disconnect();
    }

    let observedSelect = select;
    let syncScheduled = false;

    const syncSelectOption = (): void => {
      const currentSelect = findSortDropdown();
      if (!currentSelect) {
        return;
      }

      if (currentSelect !== observedSelect) {
        observedSelect = currentSelect;
        console.log(`${LOG_PREFIX} Sort dropdown replaced, re-binding`);
      }

      if (!currentSelect.querySelector(`option[value="${VALUE_OPTION_ID}"]`)) {
        console.log(`${LOG_PREFIX} Value option removed by re-render, re-injecting`);
        injectValueOption(currentSelect, { autoActivate: valueSortActive });
      }

      if (valueSortActive && currentSelect.value !== VALUE_OPTION_ID) {
        console.log(`${LOG_PREFIX} Value option deselected by re-render, re-selecting`);
        currentSelect.value = VALUE_OPTION_ID;
        sortByUnitPrice();
        observeProductList();
      }
    };

    selectObserver = new MutationObserver(() => {
      if (syncScheduled) {
        return;
      }
      syncScheduled = true;
      queueMicrotask(() => {
        syncScheduled = false;
        syncSelectOption();
      });
    });

    // Body-level observer is required: React may replace any ancestor of the select.
    // Value property changes (not attributes) can only be caught indirectly.
    // The syncScheduled flag batches callbacks to at most once per microtask.
    selectObserver.observe(document.body, { childList: true, subtree: true });
  }

  // --- Init ---

  function init(): void {
    const loc = document.location;
    console.log(`${LOG_PREFIX} Initializing on ${loc.href}`);

    const initialUrl = new URL(loc.href);
    listingKey = listingKeyForUrl(initialUrl, SEARCH_PARAM);
    nativeSortLocked = nativeSortLockedForUrl(initialUrl, SORT_PARAM, SORT_DEFAULT);

    stopProductListWatch = waitForElement(PRODUCT_LIST_SELECTOR, () => attemptInjection(), 10_000, {
      logPrefix: LOG_PREFIX,
    });

    let lastUrl = loc.href;

    new MutationObserver(() => {
      if (loc.href !== lastUrl) {
        lastUrl = loc.href;
        console.log(`${LOG_PREFIX} SPA navigation to ${loc.href}`);
        const url = new URL(loc.href);
        const newKey = listingKeyForUrl(url, SEARCH_PARAM);
        if (newKey !== listingKey) {
          // New search or category: lock from the new URL and start fresh.
          listingKey = newKey;
          nativeSortLocked = nativeSortLockedForUrl(url, SORT_PARAM, SORT_DEFAULT);
          siteOrder = [];
          deactivateValueSort();
        }
        // Same listing: preserve Value/lock state across pagination.
        // Only tear down the per-page observers here.
        // bindSortDropdown restores selection and re-sorts on the new page.
        // Switching away via the change handler still deactivates.
        clearPendingProductSort();
        if (productObserver) {
          productObserver.disconnect();
          productObserver = null;
        }
        if (selectObserver) {
          selectObserver.disconnect();
          selectObserver = null;
        }
        if (stopSortWatchers) {
          stopSortWatchers();
          stopSortWatchers = null;
        }
        if (stopProductListWatch) {
          stopProductListWatch();
          stopProductListWatch = null;
        }
        stopProductListWatch = waitForElement(
          PRODUCT_LIST_SELECTOR,
          () => attemptInjection(),
          10_000,
          { logPrefix: LOG_PREFIX },
        );
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  if (globalThis.__SAINSBURYS_VALUE_SORT_TEST_MODE__) {
    globalThis.__SAINSBURYS_VALUE_SORT_TEST_HOOKS__ = {
      VALUE_OPTION_ID,
      findSortDropdown,
      injectValueOption,
      observeSelectRerender,
      waitForElement,
      attemptInjection,
      init,
      get valueSortActive() {
        return valueSortActive;
      },
      set valueSortActive(v: boolean) {
        valueSortActive = v;
      },
      sortByUnitPrice,
      observeProductList,
      getProductList,
      resetObservers: () => {
        deactivateValueSort();
        if (selectObserver) {
          selectObserver.disconnect();
          selectObserver = null;
        }
        if (stopSortWatchers) {
          stopSortWatchers();
          stopSortWatchers = null;
        }
        if (stopProductListWatch) {
          stopProductListWatch();
          stopProductListWatch = null;
        }
      },
    };
    return;
  }

  init();
})();
