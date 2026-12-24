// Sets the browser's native pinch-zoom level, which magnifies the page without
// reflowing it. Only the debugger API can do that from an extension.
const IDLE_DETACH_MS = 60_000;
const idleTimers = new Map(); // tabId -> timer

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  if (msg.type === "scale") {
    setScale(tabId, msg.scale).then(
      () => reply({ ok: true }),
      (e) => reply({ ok: false, error: e.message }),
    );
    return true; // reply comes later
  }
  if (msg.type === "relay") relay(tabId, msg);
});

async function setScale(tabId, pageScaleFactor) {
  const target = { tabId };
  const send = () =>
    chrome.debugger.sendCommand(target, "Emulation.setPageScaleFactor", { pageScaleFactor });
  try {
    await send();
  } catch {
    await chrome.debugger.attach(target, "1.3"); // first zoom in this tab
    await send();
  }
  clearTimeout(idleTimers.get(tabId));
  idleTimers.set(tabId, setTimeout(() => {
    idleTimers.delete(tabId);
    chrome.debugger.detach(target).catch(() => {});
  }, IDLE_DETACH_MS));
}

// The wheel turned inside an iframe: the top frame does the zooming.
async function relay(tabId, msg) {
  try {
    const pageZoom = await chrome.tabs.getZoom(tabId);
    await chrome.tabs.sendMessage(tabId, { ...msg, type: "relayed", pageZoom }, { frameId: 0 });
  } catch {
    // Tab closed or navigated away.
  }
}
