(() => {
  const BASE_SPEED = 0.002; // at speed 1x, one wheel notch (100) is about 22%
  const MAX_SCALE = 4;
  const EASE_MS = 45; // smaller = snappier, larger = smoother

  const isTop = window === window.top;
  let key = "Alt";
  let speed = 1;
  let usedAlt = false;

  chrome.storage.local.get(["key", "speed"]).then((s) => {
    key = s.key || "Alt";
    speed = s.speed || 1;
  });
  chrome.storage.onChanged.addListener((c) => {
    if (c.key) key = c.key.newValue || "Alt";
    if (c.speed) speed = c.speed.newValue || 1;
  });

  const isZoomKey = (e) => (key === "Shift" ? e.shiftKey : e.altKey);
  const pixels = (e, delta) => delta * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  window.addEventListener("wheel", (e) => {
    if (!e.isTrusted || e.ctrlKey || !isZoomKey(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    usedAlt = e.altKey;
    const delta = pixels(e, e.deltaY || e.deltaX); // Shift turns the wheel sideways
    if (!delta) return;
    const factor = Math.exp(-delta * BASE_SPEED * speed);
    if (isTop) {
      zoomTo(target * factor, e.clientX, e.clientY);
    } else {
      tellParent({ do: "zoom", factor, x: e.clientX, y: e.clientY });
    }
  }, { capture: true, passive: false });

  // Inside an iframe, the top frame does the work. Each frame passes the message to
  // its parent, which converts the position to its own coordinates.
  const TAG = "justzoom-lootta";
  const tellParent = (msg) => window.parent.postMessage({ ...msg, [TAG]: true }, "*");

  window.addEventListener("message", (e) => {
    if (!e.data?.[TAG]) return;
    e.stopImmediatePropagation();
    const frame = findFrame(document, e.source);
    if (!frame) return;
    const r = frame.getBoundingClientRect();
    const size = r.width / frame.offsetWidth || 1; // how much it is magnified
    const msg = {
      ...e.data,
      x: r.left + (frame.clientLeft + Number(e.data.x)) * size,
      y: r.top + (frame.clientTop + Number(e.data.y)) * size,
    };
    if (!Number.isFinite(msg.x + msg.y)) return;
    if (isTop) fromFrame(msg);
    else tellParent(msg);
  }, true);

  function findFrame(scope, source) {
    for (const f of scope.querySelectorAll("iframe, frame")) {
      if (f.contentWindow === source) return f;
    }
    for (const el of scope.querySelectorAll("*")) {
      const inner = chrome.dom?.openOrClosedShadowRoot(el);
      const f = inner && findFrame(inner, source);
      if (f) return f;
    }
    return null;
  }

  // Shift + hold right button: drag the page around, like Photoshop's hand.
  let hand = false; // dragging now
  let blockMenu = false; // the right-click menu would open on release
  let cover = null; // keeps the hand cursor and stops the page reacting

  const swallow = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  function endHand() {
    hand = false;
    cover?.remove();
    cover = null;
  }

  window.addEventListener("pointerdown", (e) => {
    if (e.isTrusted && e.button === 2 && e.shiftKey) e.stopImmediatePropagation();
  }, true);

  window.addEventListener("mousedown", (e) => {
    blockMenu = false;
    if (!e.isTrusted || e.button !== 2 || !e.shiftKey) return;
    swallow(e);
    blockMenu = true;
    hand = true;
    if (isTop) startDrag(e.clientX, e.clientY);
    else tellParent({ do: "grab", x: e.clientX, y: e.clientY });
    cover ??= document.createElement("div");
    cover.style.cssText =
      "all:initial!important;position:fixed!important;inset:0!important;" +
      "z-index:2147483647!important;cursor:grabbing!important";
    document.documentElement.append(cover);
  }, true);

  window.addEventListener("mousemove", (e) => {
    if (!hand) return;
    if (!(e.buttons & 2)) return endHand(); // released outside the window
    e.stopImmediatePropagation();
    if (isTop) dragTo(e.clientX, e.clientY);
    else tellParent({ do: "drag", x: e.clientX, y: e.clientY });
  }, true);

  window.addEventListener("mouseup", (e) => {
    if (!hand || e.button !== 2) return;
    swallow(e);
    endHand();
  }, true);

  window.addEventListener("contextmenu", (e) => {
    if (!blockMenu) return;
    swallow(e);
    blockMenu = false;
  }, true);

  window.addEventListener("blur", endHand);

  // Releasing Alt normally jumps to the browser menu; stop that after a zoom.
  window.addEventListener("keyup", (e) => {
    if (e.key === "Alt" && usedAlt) {
      e.preventDefault();
      usedAlt = false;
    }
  }, true);

  if (!isTop) return;

  // ---- Top frame only: zooming ----
  //
  // <html> is made exactly as big as the window and moved to the current scroll
  // position, then magnified. <body> is shifted back by the same amount, so the
  // content stays put. Because <html> now matches the window, "fixed" elements,
  // including ones that appear later, keep their normal place and size. The real
  // scroll position is untouched, so sticky elements and page scripts still work.

  const root = document.documentElement;
  let scale = 1; // zoom on screen now
  let target = 1; // zoom being animated to
  let ax = 0, ay = 0; // window point that stays put while zooming
  let ox = 0, oy = 0; // top-left corner of the magnified view, in page pixels
  let panX = 0, panY = 0; // scrolling still to be animated, in screen pixels
  let frame = 0, lastTime = 0;
  let pinned = null; // page measurements while zoomed, or null at 100%
  let dragX = 0, dragY = 0; // where the hand last was
  const saved = new Map(); // element -> its own inline styles, to put back

  function setStyle(el, styles) {
    let old = saved.get(el);
    if (!old) saved.set(el, (old = {}));
    for (const [name, value] of Object.entries(styles)) {
      if (!(name in old)) {
        old[name] = [el.style.getPropertyValue(name), el.style.getPropertyPriority(name)];
      }
      el.style.setProperty(name, value, "important");
    }
  }

  function restoreStyles() {
    for (const [el, old] of saved) {
      for (const [name, [value, priority]] of Object.entries(old)) {
        if (value) el.style.setProperty(name, value, priority);
        else el.style.removeProperty(name);
      }
      if (!el.getAttribute("style")) el.removeAttribute("style");
    }
    saved.clear();
  }

  function pin() {
    const rs = getComputedStyle(root);
    const bs = getComputedStyle(document.body);
    // Overflow set on <body> applies to the window unless <html> sets its own.
    const overflowY = rs.overflowY === "visible" ? bs.overflowY : rs.overflowY;
    pinned = {
      x: window.scrollX,
      y: -1, // set by followScroll
      width: root.clientWidth,
      height: root.clientHeight,
      marginTop: parseFloat(rs.marginTop) || 0,
      marginLeft: parseFloat(rs.marginLeft) || 0,
      pageHeight: root.scrollHeight,
      canScroll: overflowY !== "hidden" && overflowY !== "clip",
      bodyStatic: bs.position === "static",
      bodyFlows: bs.position === "static" || bs.position === "relative",
      bodyTop: bs.position === "relative" ? parseFloat(bs.top) || 0 : 0,
      bodyLeft: bs.position === "relative" ? parseFloat(bs.left) || 0 : 0,
    };
    const y = window.scrollY;
    const bodyHeight = document.body.offsetHeight;
    setStyle(root, {
      "box-sizing": "border-box",
      width: `${pinned.width}px`,
      height: `${pinned.height}px`,
      "min-width": "0",
      "min-height": "0",
      "max-width": "none",
      "max-height": "none",
      "margin-right": "0",
      "margin-bottom": "0",
      "transform-origin": "0 0",
      transition: "none",
      "scrollbar-width": "none", // a scrollbar appearing would squeeze the page
      "scroll-behavior": "auto",
      "scroll-snap-type": "none",
      "overflow-anchor": "none",
    });
    followScroll(y);
    if (document.body.offsetHeight !== bodyHeight) {
      setStyle(document.body, { "box-sizing": "border-box", height: `${bodyHeight}px` });
    }
    window.addEventListener("scroll", onScroll);
    window.addEventListener("wheel", onPanWheel, { passive: false });
  }

  function unpin() {
    const { x, y } = pinned;
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("wheel", onPanWheel);
    restoreStyles();
    pinned = null;
    if (window.scrollX !== x || window.scrollY !== y) {
      window.scrollTo({ left: x, top: y, behavior: "instant" });
    }
  }

  // Keep <html> over the window when the page itself scrolls to y.
  function followScroll(y) {
    if (y === pinned.y) return;
    pinned.y = y;
    const { x } = pinned;
    setStyle(root, { "margin-top": `${y + (y ? 0 : pinned.marginTop)}px`, "margin-left": `${x + (x ? 0 : pinned.marginLeft)}px` });
    if (pinned.bodyFlows && (x || y || !pinned.bodyStatic || saved.has(document.body))) {
      setStyle(document.body, {
        position: "relative",
        transition: "none",
        right: "auto",
        bottom: "auto",
        top: `${pinned.bodyTop - y + (y ? pinned.marginTop : 0)}px`,
        left: `${pinned.bodyLeft - x + (x ? pinned.marginLeft : 0)}px`,
      });
    }
  }

  const maxScroll = () =>
    Math.max(0, Math.max(pinned.pageHeight, document.body.scrollHeight) - pinned.height);

  function draw() {
    ox = clamp(ox, 0, Math.max(0, pinned.width - window.innerWidth / scale));
    oy = clamp(oy, 0, Math.max(0, pinned.height - window.innerHeight / scale));
    setStyle(root, { transform: `translate(${-ox * scale}px, ${-oy * scale}px) scale(${scale})` });
  }

  function zoomTo(newTarget, x, y) {
    if (!document.body || document.fullscreenElement) return;
    target = clamp(newTarget, 1, MAX_SCALE);
    ax = x;
    ay = y;
    wake();
  }

  function wake() {
    if (frame) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(step);
  }

  function step(now) {
    frame = 0;
    const share = 1 - Math.exp(-clamp(now - lastTime, 8, 50) / EASE_MS);
    lastTime = now;

    if (scale !== target) {
      if (!pinned) pin();
      const old = scale;
      const ratio = target / scale;
      scale = Math.abs(ratio - 1) < 0.002 ? target : scale * ratio ** share;
      ox += ax / old - ax / scale;
      oy += ay / old - ay / scale;
    }
    if (!pinned) return;

    const take = (left) => (Math.abs(left) < 1 ? left : left * share);
    const dx = take(panX), dy = take(panY);
    panX -= dx;
    panY -= dy;
    move(dx, dy);

    if (scale === 1 && target === 1) {
      ox = oy = panX = panY = 0;
      unpin();
      return;
    }
    draw();
    if (scale !== target || panX || panY) wake();
  }

  // Move the magnified view by screen pixels.
  function move(dx, dy) {
    ox += dx / scale;
    oy += dy / scale;
    // Past the edge of the magnified view, the page itself scrolls.
    const maxOy = Math.max(0, pinned.height - window.innerHeight / scale);
    const extra = dy ? oy - clamp(oy, 0, maxOy) : 0;
    if (extra && pinned.canScroll) {
      window.scrollTo({
        left: pinned.x, top: clamp(pinned.y + extra, 0, maxScroll()), behavior: "instant",
      });
      followScroll(window.scrollY);
    }
  }

  // The hand follows the mouse exactly, so no easing here.
  function startDrag(x, y) {
    dragX = x;
    dragY = y;
  }

  function dragTo(x, y) {
    const dx = dragX - x, dy = dragY - y;
    dragX = x;
    dragY = y;
    if (!pinned) {
      window.scrollBy({ left: dx, top: dy, behavior: "instant" });
      return;
    }
    panX = panY = 0;
    move(dx, dy);
    draw();
  }

  function fromFrame(msg) {
    if (msg.do === "grab") startDrag(msg.x, msg.y);
    if (msg.do === "drag") dragTo(msg.x, msg.y);
    if (msg.do === "zoom" && msg.factor > 0) {
      // Mid-animation the iframe's own position lags a little, so keep the first point.
      const moving = scale !== target;
      zoomTo(target * msg.factor, moving ? ax : msg.x, moving ? ay : msg.y);
    }
  }

  // The page scrolled some other way: keyboard, find in page, a link, a script.
  function onScroll() {
    if (!pinned) return;
    const y = Math.min(window.scrollY, maxScroll());
    const overX = window.scrollX - pinned.x;
    const overY = window.scrollY - y;
    if (overX || overY) {
      // Only the magnified view can go there, so move that instead.
      ox += overX / scale;
      oy += overY / scale;
      window.scrollTo({ left: pinned.x, top: y, behavior: "instant" });
    }
    followScroll(y);
    draw();
  }

  // Plain wheel while zoomed: move around the magnified page.
  function onPanWheel(e) {
    if (!pinned || e.defaultPrevented || e.ctrlKey || document.fullscreenElement) return;
    let dx = pixels(e, e.deltaX), dy = pixels(e, e.deltaY);
    if (e.shiftKey && !dx) [dx, dy] = [dy, 0];
    if (innerScrollerTakes(e, dx, dy)) return;
    e.preventDefault();
    panX += dx;
    panY += dy;
    wake();
  }

  // A scrollable box under the cursor scrolls first, as it normally would.
  function innerScrollerTakes(e, dx, dy) {
    for (const el of e.composedPath()) {
      if (el === document.body || el === root) return false;
      if (!(el instanceof Element)) continue;
      const canY = dy && el.scrollHeight > el.clientHeight;
      const canX = dx && el.scrollWidth > el.clientWidth;
      if (!canX && !canY) continue;
      const s = getComputedStyle(el);
      const scrolls = (v) => v === "auto" || v === "scroll";
      if (canY && scrolls(s.overflowY) &&
        (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1)) return true;
      if (canX && scrolls(s.overflowX) &&
        (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1)) return true;
    }
    return false;
  }

  window.addEventListener("resize", () => {
    if (!pinned) return;
    unpin(); // measure the page again at its new size
    pin();
    draw();
  });

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === "getZoom") reply({ scale: target });
    if (msg.type === "setZoom") {
      zoomTo(msg.scale, window.innerWidth / 2, window.innerHeight / 2);
      reply({ ok: true });
    }
  });
})();
