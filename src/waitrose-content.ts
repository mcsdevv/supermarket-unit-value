import type { NormalizedPrice, ParsedPrice, SortableProduct } from "./types";
import {
  compareByUnitPrice,
  getAutoSortSetting,
  listingKeyForUrl,
  mergeSiteOrder,
  nativeSortLockedForUrl,
  normalizePrice,
  restoreSiteOrder,
  waitForElement,
} from "./shared";

(function () {
  "use strict";

  const LOG_PREFIX = "[Waitrose Unit Value]" as const;
  const VALUE_OPTION_NAME = "VALUE_UNIT_PRICE" as const;
  let valueSortActive = false;
  // Native-sort lock for the current listing (see shared.ts).
  // URL parameter found live: ?sortBy=<VALUE>, default MOST_POPULAR.
  const SORT_PARAM = "sortBy";
  const SORT_DEFAULT = "MOST_POPULAR";
  const SEARCH_PARAM = "searchTerm";
  let nativeSortLocked = false;
  let listingKey = "";
  // Site-rendered order, captured before Value sorting rearranges pods.
  let siteOrder: HTMLElement[] = [];

  // --- Selectors (partial class match for resilience to CSS hash changes) ---
  // Two-underscore substrings match both class generations.
  // Legacy search pages use name___hash classes.
  // New browse pages use Component_name__hash classes.
  const UNIT_PRICE_SELECTOR = '[class*="pricePerUnit__"]';
  const PRODUCT_GRID_SELECTOR = '[class*="flexGrid__"]';
  const PRODUCT_CARD_SELECTOR = 'article[class*="productPod__"]';
  const SORT_CONTAINER_SELECTOR = '[class*="sortBy__"]';
  const SORT_BUTTON_SELECTOR = '[class*="dropdownButton__"]';

  // --- Waitrose unit price regex ---
  // Handles: "£5.19/litre", "£3.32/kg", "46.7p each", "£1.20 each"
  // The text from the DOM includes "Price per unit" prefix which must be stripped first.
  const WAITROSE_UNIT_PRICE_REGEX = /^[£]?([\d.]+)p?\s*(?:\/|\s+)(.+)$/i;

  // --- Parsing ---

  function parseWaitroseUnitPrice(text: string): ParsedPrice | null {
    // Strip "Price per unit" sr-only prefix
    const cleaned = text.replace(/Price per unit/i, "").trim();

    // "per kg" with no numeric value → unparseable
    if (/^per\s+/i.test(cleaned)) {
      return null;
    }

    const match = cleaned.match(WAITROSE_UNIT_PRICE_REGEX);
    if (!match) {
      return null;
    }

    let price = parseFloat(match[1]);
    const unit = match[2].trim().toLowerCase();

    // Handle pence: "46.7p each" — no £ sign and text has 'p' before separator
    if (!cleaned.startsWith("£") && /^\d+(\.\d+)?p(?:\s*\/|\s+)/i.test(cleaned)) {
      price /= 100;
    }

    return { price, unit };
  }

  function extractUnitPrice(card: Element): NormalizedPrice | null {
    const el = card.querySelector(UNIT_PRICE_SELECTOR);
    if (!el) {
      return null;
    }

    const parsed = parseWaitroseUnitPrice(el.textContent ?? "");
    if (!parsed) {
      return null;
    }

    return normalizePrice(parsed.price, parsed.unit, LOG_PREFIX);
  }

  // --- DOM finders ---

  function findSortContainers(): Element[] {
    return [...document.querySelectorAll(SORT_CONTAINER_SELECTOR)];
  }

  function getProductGrid(): HTMLElement | null {
    return document.querySelector<HTMLElement>(PRODUCT_GRID_SELECTOR);
  }

  function getProductCards(grid: HTMLElement): HTMLElement[] {
    return [...grid.querySelectorAll<HTMLElement>(PRODUCT_CARD_SELECTOR)];
  }

  // --- Sorting ---

  function sortByUnitPrice(): void {
    const grid = getProductGrid();
    if (!grid) {
      console.error(`${LOG_PREFIX} Product grid not found`);
      return;
    }

    const cards = getProductCards(grid);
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

    // Reorder DOM — appendChild moves existing nodes (no cloning).
    // Pause observation while reordering to avoid self-triggered sort loops.
    const observerToResume = valueSortActive ? productObserver : null;
    if (observerToResume) {
      observerToResume.disconnect();
    }

    try {
      for (const item of sortable) {
        grid.append(item.element);
      }
    } finally {
      if (observerToResume) {
        const currentGrid = getProductGrid();
        if (currentGrid) {
          observerToResume.observe(currentGrid, { childList: true, subtree: true });
        }
      }
    }

    console.log(`${LOG_PREFIX} Sorted ${sortable.length} products by unit price`);
  }

  // --- Observers ---

  let productObserver: MutationObserver | null = null;

  function observeProductGrid(): void {
    if (productObserver) {
      productObserver.disconnect();
      productObserver = null;
    }

    const grid = getProductGrid();
    if (!grid) {
      return;
    }

    let sortTimeout: ReturnType<typeof setTimeout> | null = null;

    const mutationAddsProductCard = (mutation: MutationRecord): boolean => {
      if (mutation.type !== "childList" || mutation.addedNodes.length === 0) {
        return false;
      }

      for (const node of mutation.addedNodes) {
        if (
          node instanceof Element &&
          (node.matches(PRODUCT_CARD_SELECTOR) || node.querySelector(PRODUCT_CARD_SELECTOR))
        ) {
          return true;
        }
      }
      return false;
    };

    productObserver = new MutationObserver((mutations) => {
      const hasNewProducts = mutations.some((mutation) => mutationAddsProductCard(mutation));
      if (!hasNewProducts || !valueSortActive) {
        return;
      }

      if (sortTimeout !== null) {
        clearTimeout(sortTimeout);
      }
      sortTimeout = setTimeout(() => {
        if (valueSortActive) {
          sortByUnitPrice();
        }
      }, 300);
    });

    productObserver.observe(grid, { childList: true, subtree: true });
  }

  // --- Button text management ---

  function getButtonTextSpan(container: Element): Element | null {
    const btn = container.querySelector(SORT_BUTTON_SELECTOR);
    if (!btn) {
      return null;
    }
    // New frontend: Typography_typography__ span. Legacy search frontend:
    // A plain text___ span (the typography class is on the button itself).
    return btn.querySelector('[class*="typography__"]') ?? btn.querySelector("span");
  }

  function updateButtonText(container: Element, sortName: string): void {
    const span = getButtonTextSpan(container);
    if (!span) {
      return;
    }

    const hasSrOnlyChild = [...span.children].some((child) => child.classList.contains("sr-only"));
    if (!hasSrOnlyChild) {
      span.textContent = `Sort By, ${sortName}`;
      return;
    }

    // The span wraps sr-only "Sort By, " / " selected" around the visible name.
    // Replace only the visible text node.
    // The screen-reader announcement structure is preserved.
    let replaced = false;
    for (const node of span.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
        node.textContent = replaced ? "" : sortName;
        replaced = true;
      }
    }
    if (!replaced) {
      span.append(document.createTextNode(sortName));
    }
  }

  function updateAllButtonTexts(sortName: string): void {
    for (const container of findSortContainers()) {
      updateButtonText(container, sortName);
    }
  }

  // --- Button text observer (fights React re-renders) ---

  let buttonObserver: MutationObserver | null = null;

  function observeButtonRerender(): void {
    if (buttonObserver) {
      buttonObserver.disconnect();
      buttonObserver = null;
    }

    let syncScheduled = false;

    buttonObserver = new MutationObserver(() => {
      if (!valueSortActive || syncScheduled) {
        return;
      }
      syncScheduled = true;
      queueMicrotask(() => {
        syncScheduled = false;
        if (!valueSortActive) {
          return;
        }

        for (const container of findSortContainers()) {
          const span = getButtonTextSpan(container);
          if (span && !span.textContent?.includes("Value (Unit Price)")) {
            updateButtonText(container, "Value (Unit Price)");
          }
        }
      });
    });

    buttonObserver.observe(document.body, { childList: true, subtree: true });
  }

  // --- Dropdown injection ---

  const dropdownObservers: MutationObserver[] = [];

  function activateValueSortFromOption(
    label: HTMLElement,
    radio: HTMLInputElement | null,
    event: Event,
  ): void {
    event.stopImmediatePropagation();
    event.preventDefault();
    nativeSortLocked = false;
    valueSortActive = true;

    for (const container of findSortContainers()) {
      for (const r of container.querySelectorAll('input[type="radio"]')) {
        (r as HTMLInputElement).checked = false;
      }
    }

    if (radio) {
      radio.checked = true;
    }

    sortByUnitPrice();
    observeProductGrid();
    updateAllButtonTexts("Value (Unit Price)");

    const sortContainer = label.closest(SORT_CONTAINER_SELECTOR);
    if (sortContainer) {
      const btn = sortContainer.querySelector<HTMLElement>(SORT_BUTTON_SELECTOR);
      if (btn) {
        btn.click();
      }
    }

    observeButtonRerender();
  }

  function createValueOption(templateLabel: Element): Element {
    const label = templateLabel.cloneNode(true) as HTMLElement;

    // Update radio input
    const radio = label.querySelector('input[type="radio"]') as HTMLInputElement | null;
    if (radio) {
      radio.name = VALUE_OPTION_NAME;
      radio.checked = false;
    }

    // Update text
    const textEl = label.querySelector('[class*="paragraphHeading__"]');
    if (textEl) {
      textEl.textContent = "Value (Unit Price)";
    }

    // Handle click - capture phase to fire before Waitrose's React handler
    label.addEventListener(
      "click",
      (event) => activateValueSortFromOption(label, radio, event),
      true,
    );

    return label;
  }

  function injectValueOption(container: Element): void {
    // Find the content div (second child, holds options when dropdown is open)
    const btn = container.querySelector(SORT_BUTTON_SELECTOR);
    if (!btn) {
      return;
    }

    // The content div is a sibling of the button (or a child of the container)
    const contentDivs = container.querySelectorAll(":scope > div");
    let contentDiv: Element | null = null;
    for (const div of contentDivs) {
      if (div !== btn && div !== btn.parentElement) {
        contentDiv = div;
        break;
      }
    }
    if (!contentDiv) {
      return;
    }

    // Set up observer for when dropdown opens (content div gets children)
    const observer = new MutationObserver(() => {
      injectIntoOpenDropdown(container, contentDiv!);
    });

    observer.observe(contentDiv, { childList: true, subtree: true });
    dropdownObservers.push(observer);

    // Also inject immediately if dropdown is already open
    injectIntoOpenDropdown(container, contentDiv);

    // Listen for native sort option clicks to deactivate our sort
    observeNativeSortClicks(container);

    console.log(`${LOG_PREFIX} Set up dropdown injection observer`);
  }

  function syncValueOptionSelection(optionsContainer: Element, valueOption: Element): void {
    if (!valueSortActive) {
      return;
    }

    const radio = valueOption.querySelector('input[type="radio"]') as HTMLInputElement | null;
    if (radio) {
      radio.checked = true;
    }

    for (const r of optionsContainer.querySelectorAll('input[type="radio"]')) {
      if ((r as HTMLInputElement).name !== VALUE_OPTION_NAME) {
        (r as HTMLInputElement).checked = false;
      }
    }
  }

  function injectIntoOpenDropdown(_container: Element, contentDiv: Element): void {
    // Find the options container (div with label children)
    const labels = contentDiv.querySelectorAll('label[class*="label__"]');
    if (labels.length === 0) {
      return;
    }

    // Check if already injected
    const existing = contentDiv.querySelector(`input[name="${VALUE_OPTION_NAME}"]`);
    if (existing) {
      return;
    }

    const optionsContainer = labels[0].parentElement;
    if (!optionsContainer) {
      return;
    }

    // Clone last label as template
    const templateLabel = [...labels].at(-1);
    if (!templateLabel) {
      return;
    }
    const valueOption = createValueOption(templateLabel);

    // Add divider (empty <p> element like the others)
    const dividers = optionsContainer.querySelectorAll(':scope > p[class*="subtext__"]');
    if (dividers.length > 0) {
      const divider = dividers[0].cloneNode(true);
      optionsContainer.append(divider);
    }

    optionsContainer.append(valueOption);
    syncValueOptionSelection(optionsContainer, valueOption);

    console.log(`${LOG_PREFIX} Injected "Value (Unit Price)" option into dropdown`);
  }

  // --- Handle native sort option clicks (deactivate our sort) ---

  function observeNativeSortClicks(container: Element): void {
    container.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const label = target.closest?.('label[class*="label__"]');
      if (!label) {
        return;
      }

      const radio = label.querySelector('input[type="radio"]') as HTMLInputElement | null;
      if (!radio || radio.name === VALUE_OPTION_NAME) {
        return;
      }

      // User clicked a native sort option
      nativeSortLocked = true;
      const wasValueActive = valueSortActive;
      valueSortActive = false;
      if (buttonObserver) {
        buttonObserver.disconnect();
        buttonObserver = null;
      }
      if (productObserver) {
        productObserver.disconnect();
        productObserver = null;
      }
      if (wasValueActive) {
        restoreWaitroseSiteState(container, label, radio);
      }
    });
  }

  // Picking the option the site already has selected (usually the default)
  // Makes the site do nothing: no re-render, button text untouched. Put
  // Pods back in site order and show the picked option ourselves.
  // For other picks the site re-renders right after, overwriting this.
  function restoreWaitroseSiteState(
    container: Element,
    label: Element,
    radio: HTMLInputElement,
  ): void {
    const grid = getProductGrid();
    if (grid) {
      restoreSiteOrder(mergeSiteOrder(siteOrder, getProductCards(grid)));
    }

    radio.checked = true;
    for (const r of container.querySelectorAll('input[type="radio"]')) {
      if ((r as HTMLInputElement).name === VALUE_OPTION_NAME) {
        (r as HTMLInputElement).checked = false;
      }
    }

    const name =
      label.querySelector('[class*="paragraphHeading__"]')?.textContent?.trim() ||
      label.textContent?.replace(/\s+/g, " ").trim();
    if (name) {
      updateAllButtonTexts(name);
    }
  }

  // --- Injection orchestration ---

  let stopSortWatchers: (() => void) | null = null;
  let stopProductGridWatch: (() => void) | null = null;

  function autoActivateValueSort(): void {
    // Preserved across same-listing navigation: re-sort and re-observe
    // Against possibly replaced nodes, whatever the auto-sort setting.
    if (valueSortActive) {
      sortByUnitPrice();
      observeProductGrid();
      updateAllButtonTexts("Value (Unit Price)");
      observeButtonRerender();
      return;
    }
    if (nativeSortLocked) {
      return;
    }
    void (async () => {
      const autoSort = await getAutoSortSetting();
      if (autoSort && !nativeSortLocked && !valueSortActive) {
        valueSortActive = true;
        sortByUnitPrice();
        observeProductGrid();
        updateAllButtonTexts("Value (Unit Price)");
        observeButtonRerender();
      }
    })();
  }

  function attemptInjection(): void {
    if (stopSortWatchers) {
      stopSortWatchers();
      stopSortWatchers = null;
    }

    const containers = findSortContainers();
    if (containers.length > 0) {
      console.log(`${LOG_PREFIX} Found ${containers.length} sort container(s)`);
      for (const container of containers) {
        injectValueOption(container);
      }

      autoActivateValueSort();
      return;
    }

    console.log(`${LOG_PREFIX} Sort container not found, watching...`);

    stopSortWatchers = waitForElement(
      SORT_CONTAINER_SELECTOR,
      () => {
        const found = findSortContainers();
        if (found.length === 0) {
          return false;
        }

        console.log(`${LOG_PREFIX} Sort container(s) appeared`);
        for (const container of found) {
          injectValueOption(container);
        }

        autoActivateValueSort();
        return true;
      },
      10_000,
      { logPrefix: LOG_PREFIX },
    );
  }

  // --- Init ---

  function init(): void {
    const loc = document.location;
    console.log(`${LOG_PREFIX} Initializing on ${loc.href}`);

    const initialUrl = new URL(loc.href);
    listingKey = listingKeyForUrl(initialUrl, SEARCH_PARAM);
    nativeSortLocked = nativeSortLockedForUrl(initialUrl, SORT_PARAM, SORT_DEFAULT);

    // Gate on product grid before looking for sort controls
    stopProductGridWatch = waitForElement(PRODUCT_GRID_SELECTOR, () => attemptInjection(), 10_000, {
      logPrefix: LOG_PREFIX,
    });

    // Watch for SPA navigation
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
          resetObservers();
        } else {
          // Same listing: keep Value/lock state; rebind against replaced
          // Nodes (the grid observer watches a specific grid element).
          if (productObserver) {
            productObserver.disconnect();
            productObserver = null;
          }
        }
        stopProductGridWatch = waitForElement(
          PRODUCT_GRID_SELECTOR,
          () => attemptInjection(),
          10_000,
          { logPrefix: LOG_PREFIX },
        );
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  function resetObservers(): void {
    siteOrder = [];
    valueSortActive = false;
    if (productObserver) {
      productObserver.disconnect();
      productObserver = null;
    }
    if (buttonObserver) {
      buttonObserver.disconnect();
      buttonObserver = null;
    }
    for (const obs of dropdownObservers) {
      obs.disconnect();
    }
    dropdownObservers.length = 0;
    if (stopSortWatchers) {
      stopSortWatchers();
      stopSortWatchers = null;
    }
    if (stopProductGridWatch) {
      stopProductGridWatch();
      stopProductGridWatch = null;
    }
  }

  // --- Test mode ---

  if (globalThis.__WAITROSE_VALUE_SORT_TEST_MODE__) {
    globalThis.__WAITROSE_VALUE_SORT_TEST_HOOKS__ = {
      VALUE_OPTION_NAME,
      attemptInjection,
      extractUnitPrice,
      findSortContainers,
      getProductGrid,
      init,
      injectValueOption,
      observeDropdownOpen: injectValueOption,
      observeProductGrid,
      parseWaitroseUnitPrice,
      resetObservers,
      sortByUnitPrice,
      get valueSortActive() {
        return valueSortActive;
      },
      set valueSortActive(v: boolean) {
        valueSortActive = v;
      },
      waitForElement: (
        selector: string,
        callback: (el: Element) => boolean | void,
        maxWait?: number,
        options?: { warnOnTimeout?: boolean },
      ) => waitForElement(selector, callback, maxWait, { ...options, logPrefix: LOG_PREFIX }),
    };
    return;
  }

  init();
})();
