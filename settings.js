const $ = (id) => document.getElementById(id);
const showSpeed = () => ($("speedOut").textContent = `${Number($("speed").value)}x`);
const showZoom = () => ($("zoomOut").textContent = `${$("zoom").value}%`);

async function toPage(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 });
}

function setZoom(percent) {
  $("zoom").value = percent;
  showZoom();
  toPage({ type: "setZoom", scale: percent / 100 }).catch(() => ($("note").hidden = false));
}

$("speed").addEventListener("input", () => {
  showSpeed();
  chrome.storage.local.set({ speed: Number($("speed").value) });
});
$("key").addEventListener("change", () => chrome.storage.local.set({ key: $("key").value }));
$("zoom").addEventListener("input", () => setZoom($("zoom").value));
$("reset").addEventListener("click", () => setZoom(100));

(async () => {
  const { speed = 1, key = "Alt" } = await chrome.storage.local.get(["speed", "key"]);
  $("speed").value = speed;
  $("key").value = key;
  showSpeed();
  if (await chrome.tabs.getCurrent()) {
    $("zoomBox").hidden = true; // opened as a settings page: no website to zoom
    return;
  }
  try {
    const { scale } = await toPage({ type: "getZoom" });
    $("zoom").value = Math.round(scale * 100);
    $("zoomOut").textContent = `${Math.round(scale * 100)}%`;
  } catch {
    $("zoom").disabled = $("reset").disabled = true;
    $("note").hidden = false;
  }
})();
