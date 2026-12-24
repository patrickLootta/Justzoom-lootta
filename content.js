(() => {
  const BASE_SPEED = 0.002; // at speed 1x, one wheel notch (100) is about 22%
  const MAX_SCALE = 4; // the browser allows no more
  const EASE = 0.45; // share of the remaining distance covered per frame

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

  window.addEventListener("wheel", (e) => {
    if (!e.isTrusted || e.ctrlKey) return;
    if (!(key === "Shift" ? e.shiftKey : e.altKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    usedAlt = e.altKey;
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const delta = (e.deltaY || e.deltaX) * unit; // Shift turns the wheel sideways
    if (!delta) return;
    const factor = Math.exp(-delta * BASE_SPEED * speed);
    if (isTop) {
      const v = toView(e);
      zoomBy(factor, v.x, v.y);
    } else {
      chrome.runtime
        .sendMessage({ type: "relay", factor, screenX: e.screenX, screenY: e.screenY })
        .catch(() => {});
    }
  }, { capture: true, passive: false });

  // Releasing Alt normally jumps to the browser menu; stop that after a zoom.
  window.addEventListener("keyup", (e) => {
    if (e.key === "Alt" && usedAlt) {
      e.preventDefault();
      usedAlt = false;
    }
  }, true);

  if (!isTop) return;

  // ---- Top frame only: zooming ----
  const vv = window.visualViewport;
  let target = 1; // zoom level being animated to
  let ax = 0, ay = 0; // cursor position in the visible window; this point stays put
  let running = false;
  let before = null; // view just before the zoom step now in progress
  let stepDone = null; // called once that step is positioned
  let mouse = null; // last known mouse position, to place iframe events

  function toView(e) {
    return { x: (e.clientX - vv.offsetLeft) * vv.scale, y: (e.clientY - vv.offsetTop) * vv.scale };
  }

  function zoomBy(factor, x, y) {
    zoomTo((running ? target : vv.scale) * factor, x, y);
  }

  function zoomTo(scale, x, y) {
    ax = x;
    ay = y;
    target = Math.min(MAX_SCALE, Math.max(1, scale));
    if (!running) animate();
  }

  async function animate() {
    running = true;
    try {
      while (Math.abs(target / vv.scale - 1) > 0.001) {
        const ratio = target / vv.scale;
        const next = Math.abs(ratio - 1) < 0.01 ? target : vv.scale * ratio ** EASE;
        before = { scale: vv.scale, left: vv.offsetLeft, top: vv.offsetTop };
        const drawn = new Promise((r) => {
          stepDone = r;
          setTimeout(r, 1000, false);
        });
        const res = await chrome.runtime.sendMessage({ type: "scale", scale: next });
        if (!res?.ok || !(await drawn)) break;
      }
    } catch {
      // Extension was reloaded; this old copy stops until the page is refreshed.
    }
    before = null;
    running = false;
  }

  // Runs before the new zoom level is painted, so the view never jumps.
  vv.addEventListener("resize", () => {
    if (!before || vv.scale === before.scale) return;
    const move = (off, a, size, full) =>
      Math.min(Math.max(0, full - size), Math.max(0, off + a / before.scale - a / vv.scale));
    const left = move(before.left, ax, vv.width, vv.width * vv.scale);
    const top = move(before.top, ay, vv.height, vv.height * vv.scale);
    before = null;
    panTo(left, top);
    stepDone(true);
  });

  // Pages can't set the pinch-zoom position directly, but scrolling a fixed
  // element into view moves it without scrolling the page itself.
  function panTo(left, top) {
    const el = document.createElement("div");
    el.style.cssText =
      `all:initial!important;position:fixed!important;visibility:hidden!important;` +
      `pointer-events:none!important;left:${left}px!important;top:${top}px!important;` +
      `width:${vv.width}px!important;height:${vv.height}px!important`;
    const { scrollX, scrollY } = window;
    document.documentElement.append(el);
    el.scrollIntoView({ block: "start", inline: "start", behavior: "instant" });
    el.remove();
    // Rounding at some page sizes can nudge the page by a pixel; undo that.
    if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
      window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    }
  }

  // A bar appearing above the page (such as the "debugging" notice) moves it down.
  let innerW = window.innerWidth, innerH = window.innerHeight;
  window.addEventListener("resize", () => {
    if (mouse && window.innerWidth === innerW) {
      mouse.y -= innerH - window.innerHeight;
    }
    innerW = window.innerWidth;
    innerH = window.innerHeight;
  });

  window.addEventListener("mousemove", (e) => {
    const v = toView(e);
    mouse = { x: v.x, y: v.y, sx: e.screenX - window.screenX, sy: e.screenY - window.screenY };
  }, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === "getZoom") reply({ scale: vv.scale });
    if (msg.type === "setZoom") {
      zoomTo(msg.scale, (vv.width * vv.scale) / 2, (vv.height * vv.scale) / 2);
      reply({ ok: true });
    }
    if (msg.type !== "relayed") return;
    const z = msg.pageZoom;
    let m = mouse;
    if (!m) {
      const border = (window.outerWidth - window.innerWidth * z) / 2;
      m = { x: 0, y: 0, sx: border, sy: window.outerHeight - window.innerHeight * z - border };
    }
    zoomBy(
      msg.factor,
      m.x + (msg.screenX - window.screenX - m.sx) / z,
      m.y + (msg.screenY - window.screenY - m.sy) / z,
    );
  });
})();
