require("dotenv").config();

const crypto = require("crypto");
const path = require("path");
const express = require("express");
const Database = require("better-sqlite3");
const { Telegraf, Markup } = require("telegraf");

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const WEBAPP_URL = process.env.WEBAPP_URL || "";

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const db = new Database(path.join(__dirname, "nft-simulator.db"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS players (
  telegram_id TEXT PRIMARY KEY,
  username TEXT,
  first_name TEXT,
  coins INTEGER NOT NULL DEFAULT 1000,
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS inventory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  gift_id TEXT NOT NULL,
  serial INTEGER NOT NULL,
  acquired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS market (
  gift_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rarity TEXT NOT NULL,
  price INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  description TEXT NOT NULL
);
`);

const gifts = [
  ["plush_pepe", "Plush Pepe", "Legendary", 850, "🐸", "Коллекционный зелёный талисман"],
  ["rocket", "Rocket", "Epic", 420, "🚀", "Подарок для тех, кто стремится выше"],
  ["diamond_ring", "Diamond Ring", "Epic", 360, "💍", "Редкое украшение с сияющим камнем"],
  ["berry_box", "Berry Box", "Rare", 190, "🫐", "Яркая коробочка с сюрпризом"],
  ["vintage_cigar", "Vintage Cigar", "Rare", 160, "🚬", "Коллекционный предмет в винтажном стиле"],
  ["bow_tie", "Bow Tie", "Common", 75, "🎀", "Аккуратный классический аксессуар"],
  ["cookie", "Cookie", "Common", 55, "🍪", "Сладкий предмет для коллекции"],
  ["love_potion", "Love Potion", "Rare", 220, "🧪", "Необычная колба из коллекции"]
];

const insertGift = db.prepare(`
INSERT INTO market (gift_id, name, rarity, price, emoji, description)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(gift_id) DO UPDATE SET
 name=excluded.name, rarity=excluded.rarity, price=excluded.price,
 emoji=excluded.emoji, description=excluded.description
`);
for (const gift of gifts) insertGift.run(...gift);

function validateTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const pairs = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
  const dataCheckString = pairs.join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const calculated = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  const a = Buffer.from(calculated, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || (Date.now() / 1000 - authDate) > 86400) return null;

  try {
    return JSON.parse(params.get("user") || "null");
  } catch {
    return null;
  }
}

function requirePlayer(req, res, next) {
  const initData = req.headers["x-telegram-init-data"] || "";
  const telegramUser = validateTelegramInitData(initData);

  // Local preview mode is intentionally limited to a clearly marked demo account.
  if (!telegramUser && process.env.NODE_ENV !== "production" && !BOT_TOKEN) {
    req.player = {
      id: "demo-10001",
      username: "demo_player",
      first_name: "Demo"
    };
    return next();
  }
  if (!telegramUser) return res.status(401).json({ error: "Telegram authentication failed" });
  req.player = telegramUser;
  next();
}

function ensurePlayer(user) {
  const id = String(user.id);
  db.prepare(`
    INSERT INTO players (telegram_id, username, first_name)
    VALUES (?, ?, ?)
    ON CONFLICT(telegram_id) DO UPDATE SET
      username=excluded.username,
      first_name=excluded.first_name
  `).run(id, user.username || "", user.first_name || "Player");
  return db.prepare("SELECT * FROM players WHERE telegram_id = ?").get(id);
}

function levelForXp(xp) {
  return Math.floor(xp / 250) + 1;
}

function playerSummary(player) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM inventory WHERE telegram_id=?").get(player.telegram_id).n;
  return {
    id: player.telegram_id,
    username: player.username || player.first_name || "Player",
    firstName: player.first_name,
    coins: player.coins,
    xp: player.xp,
    level: player.level,
    nextLevelXp: player.level * 250,
    nftCount: count
  };
}

app.get("/api/me", requirePlayer, (req, res) => {
  const player = ensurePlayer(req.player);
  res.json({ player: playerSummary(player) });
});

app.get("/api/market", requirePlayer, (req, res) => {
  const rows = db.prepare("SELECT * FROM market ORDER BY price ASC").all();
  res.json({ gifts: rows });
});

app.get("/api/inventory", requirePlayer, (req, res) => {
  const player = ensurePlayer(req.player);
  const rows = db.prepare(`
    SELECT inventory.id, inventory.serial, inventory.acquired_at,
           market.gift_id, market.name, market.rarity, market.emoji, market.description
    FROM inventory JOIN market ON market.gift_id=inventory.gift_id
    WHERE inventory.telegram_id=? ORDER BY inventory.id DESC
  `).all(player.telegram_id);
  res.json({ items: rows });
});

app.post("/api/buy", requirePlayer, (req, res) => {
  const player = ensurePlayer(req.player);
  const gift = db.prepare("SELECT * FROM market WHERE gift_id=?").get(String(req.body.giftId || ""));
  if (!gift) return res.status(404).json({ error: "Подарок не найден" });
  if (player.coins < gift.price) return res.status(400).json({ error: "Недостаточно монет" });

  const serial = db.prepare("SELECT COALESCE(MAX(serial), 0) + 1 AS n FROM inventory WHERE gift_id=?")
    .get(gift.gift_id).n;
  const transaction = db.transaction(() => {
    db.prepare("UPDATE players SET coins=coins-?, xp=xp+40 WHERE telegram_id=?")
      .run(gift.price, player.telegram_id);
    db.prepare("INSERT INTO inventory (telegram_id, gift_id, serial) VALUES (?, ?, ?)")
      .run(player.telegram_id, gift.gift_id, serial);
    const xp = db.prepare("SELECT xp FROM players WHERE telegram_id=?").get(player.telegram_id).xp;
    db.prepare("UPDATE players SET level=? WHERE telegram_id=?").run(levelForXp(xp), player.telegram_id);
  });
  transaction();
  res.json({ ok: true, message: "Подарок добавлен в коллекцию", player: playerSummary(ensurePlayer(req.player)) });
});

app.post("/api/sell", requirePlayer, (req, res) => {
  const player = ensurePlayer(req.player);
  const itemId = Number(req.body.itemId);
  const item = db.prepare(`
    SELECT inventory.id, inventory.gift_id, market.price
    FROM inventory JOIN market ON market.gift_id=inventory.gift_id
    WHERE inventory.id=? AND inventory.telegram_id=?
  `).get(itemId, player.telegram_id);
  if (!item) return res.status(404).json({ error: "Предмет не найден" });

  const payout = Math.max(1, Math.floor(item.price * 0.7));
  const transaction = db.transaction(() => {
    db.prepare("DELETE FROM inventory WHERE id=?").run(item.id);
    db.prepare("UPDATE players SET coins=coins+?, xp=xp+10 WHERE telegram_id=?")
      .run(payout, player.telegram_id);
    const xp = db.prepare("SELECT xp FROM players WHERE telegram_id=?").get(player.telegram_id).xp;
    db.prepare("UPDATE players SET level=? WHERE telegram_id=?").run(levelForXp(xp), player.telegram_id);
  });
  transaction();
  res.json({ ok: true, payout, player: playerSummary(ensurePlayer(req.player)) });
});

app.post("/api/daily", requirePlayer, (req, res) => {
  const player = ensurePlayer(req.player);
  // One reward per UTC date, stored in a small claim table.
  db.exec(`CREATE TABLE IF NOT EXISTS daily_claims (
    telegram_id TEXT NOT NULL, claim_date TEXT NOT NULL,
    PRIMARY KEY (telegram_id, claim_date)
  )`);
  const today = new Date().toISOString().slice(0, 10);
  try {
    db.prepare("INSERT INTO daily_claims (telegram_id, claim_date) VALUES (?, ?)").run(player.telegram_id, today);
  } catch {
    return res.status(400).json({ error: "Ежедневная награда уже получена" });
  }
  db.prepare("UPDATE players SET coins=coins+150, xp=xp+25 WHERE telegram_id=?").run(player.telegram_id);
  const xp = db.prepare("SELECT xp FROM players WHERE telegram_id=?").get(player.telegram_id).xp;
  db.prepare("UPDATE players SET level=? WHERE telegram_id=?").run(levelForXp(xp), player.telegram_id);
  res.json({ ok: true, player: playerSummary(ensurePlayer(req.player)) });
});

app.get("/api/leaderboard", requirePlayer, (req, res) => {
  const rows = db.prepare(`
    SELECT telegram_id, username, first_name, level, xp
    FROM players ORDER BY level DESC, xp DESC, telegram_id ASC LIMIT 100
  `).all();
  res.json({ players: rows.map((p, i) => ({
    rank: i + 1,
    name: p.username ? "@" + p.username : (p.first_name || "Player"),
    level: p.level,
    xp: p.xp
  })) });
});

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

if (BOT_TOKEN) {
  const bot = new Telegraf(BOT_TOKEN);
  bot.start(async (ctx) => {
    const keyboard = WEBAPP_URL
      ? Markup.inlineKeyboard([[Markup.button.webApp("🎮 Играть", WEBAPP_URL)]])
      : Markup.inlineKeyboard([[Markup.button.url("Инструкция по запуску", "https://core.telegram.org/bots/webapps")]]);
    await ctx.reply(
      "Добро пожаловать в NFT Simulator!\n\nСобирай коллекционные подарки, повышай уровень и попадай в TOP-100 игроков.",
      keyboard
    );
  });
  bot.command("help", (ctx) => ctx.reply("Нажми кнопку «Играть», чтобы открыть NFT Simulator."));
  bot.launch().then(() => console.log("Telegram bot started")).catch(console.error);
  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
}

app.listen(PORT, () => console.log(`NFT Simulator server running on http://localhost:${PORT}`));
