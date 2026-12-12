const DEFAULT_SERVER = "http://127.0.0.1:8787";
const input = document.getElementById("server");
const saved = document.getElementById("saved");
document.getElementById("knit").append(globalThis.NutcrackerKnit(336, "full"));

document.getElementById("origin").textContent = `NC_ALLOWED_ORIGINS=chrome-extension://${chrome.runtime.id}`;
chrome.storage.local.get("server").then(({ server }) => { input.value = server || DEFAULT_SERVER; });

document.getElementById("save").addEventListener("click", async () => {
  const value = input.value.trim().replace(/\/+$/, "");
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(value)) {
    saved.textContent = "Use http://127.0.0.1:<port>";
    return;
  }
  await chrome.storage.local.set({ server: value });
  saved.textContent = "Saved";
});
