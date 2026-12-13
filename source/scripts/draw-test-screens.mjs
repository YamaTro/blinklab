// Draws 4 original mock screens for the BlinkLab user test (see TEST_PLAN.md).
// These are original fixtures drawn with code — NOT screenshots of real sites.
// Reason: this VM's local browsers cannot reach external sites (proxy tunnel
// failure, verified 2026-12-07), and the cloud browser cannot deliver
// screenshot files. The screens are labelled as mock screens in all materials.
import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync } from "node:fs";

function ctx2d(w, h, bg) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = bg; x.fillRect(0, 0, w, h);
  return [c, x];
}
function bar(x, px, py, w, h, color, r = 4) {
  x.fillStyle = color;
  x.beginPath(); x.roundRect(px, py, w, h, r); x.fill();
}
function text(x, s, px, py, font, color, align = "left") {
  x.fillStyle = color; x.font = font; x.textAlign = align; x.textBaseline = "top";
  x.fillText(s, px, py); x.textAlign = "left";
}
function lines(x, px, py, widths, color = "#c9ced6", h = 10, gap = 18) {
  widths.forEach((w, i) => bar(x, px, py + i * gap, w, h, color, 5));
}
function button(x, px, py, w, h, label, bg, fg = "#ffffff", font = "600 17px sans-serif") {
  bar(x, px, py, w, h, bg, h / 2);
  x.fillStyle = fg; x.font = font; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(label, px + w / 2, py + h / 2 + 1); x.textAlign = "left"; x.textBaseline = "top";
}
const OUT_DIR = "/home/hatch/workspace/contests/silicon-valley-buildathon/test-data/screens";
function save(c, name) { writeFileSync(`${OUT_DIR}/${name}`, c.toBuffer("image/png")); console.log("wrote", name); }

// ---------- tune-01: online course landing (1280x800) ----------
{
  const [c, x] = ctx2d(1280, 800, "#ffffff");
  bar(x, 0, 0, 1280, 64, "#0f172a", 0);
  text(x, "SkillForge", 48, 20, "700 22px sans-serif", "#ffffff");
  ["Courses", "Mentors", "Pricing", "Blog"].forEach((s, i) => text(x, s, 300 + i * 110, 24, "500 16px sans-serif", "#cbd5e1"));
  button(x, 1060, 14, 170, 38, "Start free", "#2563eb");
  text(x, "Learn data science", 64, 130, "800 54px sans-serif", "#0f172a");
  text(x, "by building real projects", 64, 195, "800 54px sans-serif", "#0f172a");
  lines(x, 64, 285, [430, 380, 300], "#d4d9e2", 12, 24);
  button(x, 64, 380, 240, 54, "Browse courses", "#2563eb", "#ffffff", "600 19px sans-serif");
  button(x, 324, 380, 200, 54, "Watch intro", "#ffffff", "#0f172a", "600 19px sans-serif");
  x.strokeStyle = "#cbd5e1"; x.lineWidth = 2; x.beginPath(); x.roundRect(324, 380, 200, 54, 27); x.stroke();
  // price card right
  bar(x, 800, 120, 400, 380, "#f1f5f9", 16);
  text(x, "Pro plan", 836, 148, "700 24px sans-serif", "#0f172a");
  text(x, "$19 / month", 836, 190, "800 40px sans-serif", "#2563eb");
  lines(x, 836, 260, [300, 270, 310, 240], "#c3cad6", 11, 26);
  button(x, 836, 400, 328, 52, "Get Pro", "#f59e0b", "#111827", "700 19px sans-serif");
  // logos row
  text(x, "Trusted by teams at", 64, 560, "600 15px sans-serif", "#64748b");
  for (let i = 0; i < 5; i++) bar(x, 64 + i * 180, 596, 120, 34, "#e2e8f0", 8);
  // course cards bottom
  for (let i = 0; i < 3; i++) {
    bar(x, 64 + i * 400, 668, 360, 100, "#f8fafc", 12);
    bar(x, 84 + i * 400, 688, 90, 60, ["#93c5fd", "#86efac", "#fca5a5"][i], 8);
    lines(x, 190 + i * 400, 692, [150, 110], "#c3cad6", 10, 20);
  }
  save(c, "tune-01-course.png");
}

// ---------- holdout-01: e-commerce product page (1280x800) ----------
{
  const [c, x] = ctx2d(1280, 800, "#ffffff");
  bar(x, 0, 0, 1280, 60, "#131921", 0);
  text(x, "shopzone", 40, 18, "700 24px sans-serif", "#ffffff");
  bar(x, 240, 12, 560, 36, "#ffffff", 6);
  text(x, "Search products…", 256, 21, "400 15px sans-serif", "#6b7280");
  button(x, 800, 12, 70, 36, "Go", "#febd69", "#111827", "700 15px sans-serif");
  text(x, "Cart (2)", 1140, 20, "600 17px sans-serif", "#ffffff");
  // product image left
  bar(x, 48, 100, 520, 520, "#f3f4f6", 12);
  bar(x, 148, 170, 320, 300, "#9ca3af", 24);
  bar(x, 188, 210, 240, 60, "#6b7280", 12);
  text(x, "AURA X5", 308, 500, "800 30px sans-serif", "#374151", "center");
  for (let i = 0; i < 4; i++) bar(x, 48 + i * 90, 644, 72, 72, "#e5e7eb", 8);
  // details right
  text(x, "Aura X5 Wireless Headphones", 620, 110, "700 32px sans-serif", "#111827");
  text(x, "with Active Noise Cancelling", 620, 152, "700 32px sans-serif", "#111827");
  text(x, "★★★★★  4.8  ·  12,438 ratings", 620, 205, "600 18px sans-serif", "#b45309");
  text(x, "$129.99", 620, 250, "800 42px sans-serif", "#b12704");
  text(x, "List price $189.99 — save 32%", 620, 305, "400 16px sans-serif", "#6b7280");
  lines(x, 620, 350, [480, 440, 380], "#d4d9e2", 11, 24);
  button(x, 620, 450, 280, 56, "Add to Cart", "#ffd814", "#111827", "700 19px sans-serif");
  button(x, 620, 520, 280, 56, "Buy Now", "#ffa41c", "#111827", "700 19px sans-serif");
  bar(x, 940, 440, 290, 190, "#fef3c7", 12);
  text(x, "Deal ends in 04:12:33", 968, 462, "700 20px sans-serif", "#92400e");
  lines(x, 968, 505, [220, 180], "#e7d8ae", 11, 24);
  button(x, 968, 560, 234, 44, "See all deals", "#ffffff", "#92400e", "600 16px sans-serif");
  save(c, "holdout-01-shop.png");
}

// ---------- holdout-02: food delivery app, mobile (390x780) ----------
{
  const [c, x] = ctx2d(390, 780, "#ffffff");
  bar(x, 0, 0, 390, 92, "#00ccbc", 0);
  text(x, "DeliverNow", 20, 18, "800 22px sans-serif", "#06302b");
  text(x, "Home · 12 Sakura St", 20, 52, "500 14px sans-serif", "#06302b");
  bar(x, 20, 112, 350, 46, "#f3f4f6", 23);
  text(x, "Search sushi, burgers…", 42, 126, "400 15px sans-serif", "#6b7280");
  // category chips
  ["All", "Sushi", "Burger", "Pizza", "Vegan"].forEach((s, i) => {
    const w = 16 + s.length * 9 + 18;
    const px = 20 + i * 76;
    bar(x, px, 178, Math.min(w, 70), 34, i === 0 ? "#111827" : "#eef0f3", 17);
    text(x, s, px + Math.min(w, 70) / 2, 187, "600 13px sans-serif", i === 0 ? "#ffffff" : "#374151", "center");
  });
  // big promo banner
  bar(x, 20, 232, 350, 130, "#ff6b35", 14);
  text(x, "50% OFF", 40, 252, "800 34px sans-serif", "#ffffff");
  text(x, "first 3 orders", 40, 296, "600 19px sans-serif", "#ffe9df");
  button(x, 40, 322, 130, 30, "Order now", "#ffffff", "#c2410c", "700 14px sans-serif");
  // restaurant cards
  const cards = [["Sakura Sushi", "#fca5a5", "4.9 · 15-25 min"], ["Burger Barn", "#fcd34d", "4.7 · 10-20 min"], ["Nonna's Pizza", "#86efac", "4.8 · 20-30 min"]];
  cards.forEach(([name, col, meta], i) => {
    const py = 386 + i * 118;
    bar(x, 20, py, 350, 102, "#ffffff", 12);
    x.strokeStyle = "#e5e7eb"; x.lineWidth = 1.5; x.beginPath(); x.roundRect(20, py, 350, 102, 12); x.stroke();
    bar(x, 32, py + 12, 92, 78, col, 10);
    text(x, name, 140, py + 16, "700 17px sans-serif", "#111827");
    text(x, meta, 140, py + 44, "400 13px sans-serif", "#6b7280");
    lines(x, 140, py + 68, [120], "#d4d9e2", 8, 14);
  });
  // bottom nav
  bar(x, 0, 716, 390, 64, "#111827", 0);
  ["Home", "Search", "Orders", "Profile"].forEach((s, i) => text(x, s, 48 + i * 88, 740, "600 13px sans-serif", i === 0 ? "#00ccbc" : "#9ca3af", "center"));
  save(c, "holdout-02-delivery-mobile.png");
}

// ---------- holdout-03: news article page (1280x800) ----------
{
  const [c, x] = ctx2d(1280, 800, "#ffffff");
  bar(x, 0, 0, 1280, 70, "#ffffff", 0);
  text(x, "The Daily Circuit", 440, 16, "800 34px serif", "#111827", "center");
  x.strokeStyle = "#111827"; x.lineWidth = 3; x.beginPath(); x.moveTo(0, 70); x.lineTo(1280, 70); x.stroke();
  ["World", "Tech", "Business", "Culture", "Science"].forEach((s, i) => text(x, s, 300 + i * 140, 84, "600 16px sans-serif", "#374151", "center"));
  button(x, 1050, 80, 170, 38, "Subscribe", "#b91c1c");
  text(x, "City council approves plan", 90, 150, "800 44px serif", "#111827");
  text(x, "for a new riverfront library", 90, 205, "800 44px serif", "#111827");
  lines(x, 90, 275, [560, 500], "#c9ced6", 12, 22);
  text(x, "By A. Reporter · Dec 6, 2026 · 4 min read", 90, 330, "400 15px sans-serif", "#6b7280");
  // hero image
  bar(x, 90, 366, 640, 330, "#a8c3e8", 8);
  bar(x, 240, 450, 340, 150, "#5b84b8", 8);
  text(x, "Rendering of the proposed library", 90, 706, "italic 14px sans-serif", "#6b7280");
  // article column right of hero? article text below-left, sidebar right
  lines(x, 90, 736, [620, 640, 590], "#d4d9e2", 11, 22);
  // sidebar
  bar(x, 790, 366, 400, 210, "#fef2f2", 10);
  text(x, "Get the morning briefing", 816, 386, "700 21px sans-serif", "#7f1d1d");
  lines(x, 816, 428, [300, 250], "#e8caca", 11, 24);
  bar(x, 816, 492, 348, 40, "#ffffff", 6);
  text(x, "Your email address", 830, 503, "400 14px sans-serif", "#9ca3af");
  button(x, 816, 540 - 8, 348, 0 + 0, "", "#ffffff"); // noop keep layout
  button(x, 816, 524, 160, 38, "Sign up free", "#b91c1c", "#ffffff", "600 15px sans-serif");
  text(x, "Most read", 790, 610, "800 20px sans-serif", "#111827");
  lines(x, 790, 650, [360, 320, 380, 290], "#d4d9e2", 11, 26);
  save(c, "holdout-03-news.png");
}
console.log("ALL DONE");
