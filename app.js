const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); tg.setHeaderColor("#0b0b12"); tg.setBackgroundColor("#090910"); }

let player = null;
let toastTimer;
const headers = () => ({
  "Content-Type": "application/json",
  "X-Telegram-Init-Data": tg?.initData || ""
});
const fmt = n => Number(n || 0).toLocaleString("ru-RU");

async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...headers(), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Произошла ошибка");
  return data;
}
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}
function renderPlayer() {
  if (!player) return;
  document.getElementById("level").textContent = `LVL ${player.level}`;
  document.getElementById("coins").textContent = fmt(player.coins);
  document.getElementById("nftCount").textContent = fmt(player.nftCount);
  document.getElementById("xpText").textContent = `${player.xp % 250} / 250 XP`;
  document.getElementById("xpBar").style.width = `${(player.xp % 250) / 250 * 100}%`;
  document.getElementById("avatar").textContent = (player.firstName || "N").slice(0,1).toUpperCase();
}
async function loadPlayer() {
  const data = await api("/api/me");
  player = data.player;
  renderPlayer();
}
function giftCard(gift, owned = false) {
  const rarity = gift.rarity || "Common";
  const price = gift.price ? `<span class="price">◈ ${fmt(gift.price)}</span>` : `<span class="price">#${gift.serial}</span>`;
  const action = owned
    ? `<button class="action-btn" data-sell="${gift.id}">ПРОДАТЬ</button>`
    : `<button class="action-btn" data-buy="${gift.gift_id}">КУПИТЬ</button>`;
  return `<article class="gift-card"><div class="gift-art">${gift.emoji}</div><span class="rarity ${rarity}">${rarity}</span><h3>${escapeHtml(gift.name)}</h3><p>${escapeHtml(gift.description || "Коллекционный Telegram-style подарок")}</p><div class="card-bottom">${price}${action}</div></article>`;
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}
async function loadMarket() {
  const data = await api("/api/market");
  document.getElementById("marketGrid").innerHTML = data.gifts.map(g => giftCard(g)).join("");
}
async function loadInventory() {
  const data = await api("/api/inventory");
  document.getElementById("inventoryGrid").innerHTML = data.items.length
    ? data.items.map(g => giftCard(g, true)).join("")
    : `<div class="empty">Здесь пока пусто.<br>Загляни в маркет и собери свою первую коллекцию.</div>`;
}
async function loadLeaderboard() {
  const data = await api("/api/leaderboard");
  document.getElementById("leaderboard").innerHTML = data.players.map(p => `
    <div class="leader-row"><div class="rank ${p.rank<=3?["gold","silver","bronze"][p.rank-1]:""}">#${p.rank}</div>
    <div class="leader-avatar">${escapeHtml(p.name.replace("@","").slice(0,1).toUpperCase())}</div>
    <div class="leader-name">${escapeHtml(p.name)}</div><div class="leader-level">LVL ${p.level}</div></div>`).join("")
    || `<div class="empty">Пока нет игроков в рейтинге.</div>`;
}
document.querySelectorAll(".tab").forEach(button => button.addEventListener("click", async () => {
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b === button));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === button.dataset.tab));
  if (button.dataset.tab === "inventory") await loadInventory();
  if (button.dataset.tab === "rating") await loadLeaderboard();
}));
document.addEventListener("click", async event => {
  const buyId = event.target.dataset.buy;
  const sellId = event.target.dataset.sell;
  try {
    if (buyId) {
      const result = await api("/api/buy", { method: "POST", body: JSON.stringify({ giftId: buyId }) });
      player = result.player; renderPlayer(); await loadMarket(); toast(result.message); 
    }
    if (sellId) {
      const result = await api("/api/sell", { method: "POST", body: JSON.stringify({ itemId: sellId }) });
      player = result.player; renderPlayer(); await loadInventory(); toast(`Продано за ${fmt(result.payout)} монет`);
    }
  } catch (error) { toast(error.message); }
});
document.getElementById("dailyBtn").addEventListener("click", async () => {
  const button = document.getElementById("dailyBtn");
  button.disabled = true;
  try {
    const result = await api("/api/daily", { method: "POST", body: "{}" });
    player = result.player; renderPlayer(); toast("Получено: +150 монет и +25 XP");
    button.textContent = "ПОЛУЧЕНО";
  } catch (error) { toast(error.message); button.disabled = false; }
});
(async function init() {
  try {
    await loadPlayer();
    await loadMarket();
    const name = player.firstName || "Player";
    document.title = "NFT Simulator";
    if (tg?.initDataUnsafe?.user?.first_name) tg.MainButton?.hide();
  } catch (error) {
    toast(error.message);
    document.getElementById("marketGrid").innerHTML = `<div class="empty">Не удалось загрузить игру: ${escapeHtml(error.message)}</div>`;
  }
})();
