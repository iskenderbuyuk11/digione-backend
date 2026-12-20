import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";
import postcss from "postcss";

const source = await fs.readFile(
  new URL("../../frontend/assets/js/community.js", import.meta.url),
  "utf8",
);
const css = postcss.parse(
  await fs.readFile(
    new URL("../../frontend/assets/css/community.css", import.meta.url),
    "utf8",
  ),
);
function declarationFor(width, selector, property) {
  let result;
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return;
    for (
      let parent = rule.parent;
      parent && parent.type !== "root";
      parent = parent.parent
    ) {
      if (parent.type !== "atrule" || parent.name !== "media") return;
      const conditions = [
        ...parent.params.matchAll(/(min|max)-width:\s*(\d+)px/g),
      ];
      if (
        !conditions.length ||
        conditions.some(([, kind, n]) =>
          kind === "min" ? width < Number(n) : width > Number(n),
        )
      )
        return;
    }
    rule.walkDecls(property, (decl) => {
      result = decl.value;
    });
  });
  return result;
}
test("mobile news uses two columns even at 320px, then every third card spans the grid", () => {
  for (const width of [320, 390, 540, 767]) {
    assert.equal(
      declarationFor(width, ".dc-news-grid", "grid-template-columns"),
      "repeat(2,minmax(0,1fr))",
    );
    assert.equal(
      declarationFor(
        width,
        ".dc-news-grid .dc-news-card:nth-child(3n)",
        "grid-column",
      ),
      "1/-1",
    );
    assert.equal(
      declarationFor(
        width,
        ".dc-news-grid .dc-news-card:last-child:nth-child(3n + 1)",
        "grid-column",
      ),
      "1/-1",
    );
    assert.equal(
      declarationFor(width, ".dc-news-grid .dc-news-card:last-child:nth-child(odd)", "grid-column"),
      undefined,
      "No more-specific legacy rule may override the third card's full width",
    );
  }
});
test("desktop news keeps three equal columns and does not apply mobile spanning", () => {
  for (const width of [768, 1024, 1440]) {
    assert.equal(
      declarationFor(width, ".dc-news-grid", "grid-template-columns"),
      "repeat(3,minmax(0,1fr))",
    );
    assert.equal(
      declarationFor(
        width,
        ".dc-news-grid .dc-news-card:nth-child(3n)",
        "grid-column",
      ),
      undefined,
    );
  }
});

function carousel(reducedMotion = false, viewportWidth = 390) {
  class Element extends EventTarget {
    constructor() {
      super();
      this.dataset = {};
      this.attributes = {};
      this.classList = { add() {}, remove() {} };
    }
    setAttribute(k, v) {
      this.attributes[k] = v;
    }
  }
  const viewport = new Element(),
    section = new Element(),
    toggle = new Element(),
    prev = new Element(),
    next = new Element();
  const calls = [];
  let tick;
  let intersect;
  let clock = 100000;
  viewport.id = "dc-review-viewport";
  viewport.clientWidth = viewportWidth;
  viewport.scrollWidth = viewportWidth * 3;
  viewport.scrollLeft = 0;
  viewport.isConnected = true;
  viewport.scrollBy = ({ left, behavior }) => {
    calls.push({ left, behavior });
    viewport.scrollLeft = Math.min(
      viewport.scrollWidth - viewport.clientWidth,
      Math.max(0, viewport.scrollLeft + left),
    );
  };
  viewport.scrollTo = ({ left, behavior }) => {
    calls.push({ left, behavior });
    viewport.scrollLeft = left;
  };
  viewport.querySelector = () => ({
    getBoundingClientRect: () => ({
      width: viewportWidth < 768 ? viewportWidth * 0.85 : viewportWidth / 4,
    }),
  });
  viewport.closest = () => section;
  section.querySelector = () => ({ append() {} });
  section.contains = () => false;
  prev.dataset.reviewDirection = "-1";
  next.dataset.reviewDirection = "1";
  const root = {
    querySelector: () => viewport,
    querySelectorAll: () => [prev, next],
  };
  const start = source.indexOf("  function setupReviews(root)"),
    end = source.indexOf("\n  const footer =", start);
  vm.runInNewContext(source.slice(start, end) + "\nsetupReviews(root);", {
    root,
    motion: { matches: reducedMotion, addEventListener() {} },
    document: {
      hidden: false,
      activeElement: null,
      createElement: () => toggle,
    },
    window: new EventTarget(),
    requestAnimationFrame: (f) => {
      f();
      return 1;
    },
    cancelAnimationFrame() {},
    ResizeObserver: class {
      observe() {}
    },
    IntersectionObserver: class {
      constructor(fn) {
        intersect = fn;
      }
      observe() {}
    },
    setInterval(fn) {
      tick = fn;
      return 1;
    },
    clearInterval() {},
    Date: class extends Date {
      static now() {
        return clock;
      }
    },
  });
  return {
    calls,
    prev,
    next,
    toggle,
    section,
    viewport,
    show: () => intersect([{ isIntersecting: true }]),
    tick: () => tick(),
    advance: (ms) => (clock += ms),
  };
}
test("mobile review carousel waits until visible, auto-advances, pauses and supports manual scrolling", () => {
  const c = carousel(false, 390);
  c.tick();
  assert.equal(c.calls.length, 0);
  c.show();
  c.tick();
  assert.equal(c.calls[0].behavior, "smooth");
  c.section.dispatchEvent(new Event("pointerenter"));
  c.tick();
  assert.equal(c.calls.length, 1);
  c.section.dispatchEvent(new Event("pointerleave"));
  c.toggle.dispatchEvent(new Event("click"));
  c.tick();
  assert.equal(c.calls.length, 1);
  c.next.dispatchEvent(new Event("click"));
  assert.equal(c.calls.length, 2);
  c.toggle.dispatchEvent(new Event("click"));
  c.tick();
  assert.equal(c.calls.length, 2);
  c.advance(10001);
  c.tick();
  assert.equal(c.calls.length, 3);
});
test("desktop review carousel respects reduced motion and manual navigation", () => {
  const c = carousel(true, 1280);
  c.show();
  c.tick();
  assert.equal(c.calls.length, 0);
  c.next.dispatchEvent(new Event("click"));
  assert.equal(c.calls[0].behavior, "instant");
  assert.equal(c.calls[0].left, 336);
});
