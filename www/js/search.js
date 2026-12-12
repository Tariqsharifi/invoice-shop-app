// =====================================================================
// نرمال‌سازی متن فارسی و جستجوی فازی (نه فقط تطابق دقیق)
// =====================================================================

/**
 * یک رشته فارسی/عربی را برای مقایسه یکسان می‌کند:
 * - ی عربی → ی فارسی ، ك عربی → ک فارسی
 * - حذف اعراب و کشیده (ـ)
 * - همه ارقام عربی/فارسی → ارقام لاتین (برای مقایسه اعداد داخل نام کالا)
 * - چند فاصله پشت‌سرهم → یک فاصله ، حذف فاصله ابتدا/انتها
 * - حذف علائم نگارشی رایج
 */
function normalizePersian(str) {
  if (!str) return "";
  let s = String(str);

  s = s.replace(/[يى]/g, "ی").replace(/ك/g, "ک");
  s = s.replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, ""); // اعراب
  s = s.replace(/ـ+/g, ""); // کشیده

  const digitMap = {
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
    "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
    "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  };
  s = s.replace(/[۰-۹٠-٩]/g, (d) => digitMap[d] ?? d);

  s = s.replace(/[.,،؛;:!؟?()«»"']/g, " ");
  s = s.replace(/\s+/g, " ").trim().toLowerCase();

  return s;
}

/** تبدیل رشته نرمال‌شده به آرایه‌ای از کلمات، برای مقایسه توکن‌به‌توکن */
function tokenize(normalized) {
  return normalized.split(" ").filter(Boolean);
}

/**
 * بین عدد و حروف چسبیده فاصله می‌گذارد (فقط برای جستجو):
 * «12عددی» ← «12 عددی» ، «ترشی3لیتری» ← «ترشی 3 لیتری»
 */
function splitDigitsFromLetters(s) {
  return s
    .replace(/(\d)(?=[^\d\s])/g, "$1 ")
    .replace(/([^\d\s])(?=\d)/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
}

/** فاصله ویرایشی (Levenshtein) بین دو رشته کوتاه (نام کالا/کلمه) */
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      prev = tmp;
    }
  }
  return dp[n];
}

/** شباهت دو کلمه بین 0 و 1 (1 یعنی کاملاً یکسان) بر پایه فاصله ویرایشی */
function wordSimilarity(a, b) {
  if (a === b) return 1;
  const dist = levenshtein(a, b);
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - dist / maxLen;
}

/**
 * امتیاز شباهت بین عبارت جستجو و نام یک کالا (0 تا 1).
 * فقط برای صفحه‌ی «کالاهای ثبت‌شده» (فیلتر) استفاده می‌شود.
 * برای جستجوی اصلی از searchScore و برای تشخیص تکراری از findMatchingProduct.
 */
function fuzzyScore(query, productName) {
  const nq = normalizePersian(query);
  const np = normalizePersian(productName);
  if (!nq) return 0;

  // تطابق مستقیم زیررشته‌ای -> امتیاز بالا
  if (np.includes(nq)) return 0.95;

  const qTokens = tokenize(nq);
  const pTokens = tokenize(np);
  if (qTokens.length === 0 || pTokens.length === 0) return 0;

  let totalScore = 0;
  for (const qt of qTokens) {
    let best = 0;
    for (const pt of pTokens) {
      if (pt.includes(qt) || qt.includes(pt)) {
        best = Math.max(best, 0.9);
        continue;
      }
      const sim = wordSimilarity(qt, pt);
      // برای کلمات کوتاه (مثل اعداد یا واحد)، آستانه سخت‌گیرتر
      const threshold = qt.length <= 3 ? 0.75 : 0.55;
      if (sim >= threshold) best = Math.max(best, sim);
    }
    totalScore += best;
  }

  return totalScore / qTokens.length;
}

/**
 * امتیاز جستجوی کاربر: همه‌ی کلمه‌های سرچ باید در نام کالا باشند (با هر ترتیبی).
 * اعداد فقط با تطابق کامل (۱۲ ≠ ۱۲۰). غلط تایپی فقط برای کلمات ۴ حرف به بالا.
 * عددِ چسبیده به حروف (مثل «۱۲عددی») جدا حساب می‌شود.
 * خروجی 0 یعنی کالا نامربوط است و نمایش داده نمی‌شود.
 */
function searchScore(query, productName) {
  const nq = splitDigitsFromLetters(normalizePersian(query));
  const np = splitDigitsFromLetters(normalizePersian(productName));
  if (!nq || !np) return 0;

  const qTokens = tokenize(nq);
  const pTokens = tokenize(np);
  let total = 0;

  for (const qt of qTokens) {
    const isNum = /^\d+$/.test(qt);
    let best = 0;
    for (const pt of pTokens) {
      let s = 0;
      if (pt === qt) s = 1;
      else if (isNum) s = 0;
      else if (pt.startsWith(qt)) s = 0.85;
      else if (qt.length >= 2 && pt.includes(qt)) s = 0.7;
      else if (qt.length >= 4 && pt.length >= 4) {
        const sim = wordSimilarity(qt, pt);
        if (sim >= 0.75) s = sim * 0.6;
      }
      if (s > best) best = s;
    }
    if (best === 0) return 0; // یک کلمه پیدا نشد = کل کالا رد
    total += best;
  }

  let score = total / qTokens.length;
  if (np.includes(nq)) score += 0.3;   // عبارت پشت‌سرهم مثل سرچ
  if (np.startsWith(nq)) score += 0.1; // شروع نام کالا
  return score;
}

/**
 * فهرست کالاها را بر اساس شباهت به عبارت جستجو مرتب و فیلتر می‌کند.
 * products: [{id, name, ...}]
 * برمی‌گرداند: [{...product, score}] مرتب‌شده نزولی، فقط کالاهای مرتبط
 */
function fuzzySearchProducts(query, products, { limit = 30 } = {}) {
  if (!query || !query.trim()) return [];
  return products
    .map((p) => ({ ...p, score: searchScore(query, p.name) }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length)
    .slice(0, limit);
}

/**
 * برای جلوگیری از ساخت کالای تکراری هنگام ذخیره فاکتور.
 * سخت‌گیرانه: فقط اسم کاملاً یکسان (بعد از نرمال‌سازی) یا با حداکثر
 * ۱ تا ۲ حرف غلط تایپی، آن‌هم فقط وقتی همه‌ی اعداد دقیقاً برابر باشند.
 * اگر نبود null برمی‌گرداند یعنی باید کالای جدید ساخته شود.
 */
function findMatchingProduct(name, existingProducts) {
  const nq = normalizePersian(name);
  if (!nq) return null;

  // ۱) تطابق کامل بعد از نرمال‌سازی
  for (const p of existingProducts) {
    if (normalizePersian(p.name) === nq) return p;
  }

  // ۲) غلط تایپی خیلی کوچک: همه‌ی اعداد باید دقیقاً یکی باشند
  const nums = (s) => (s.match(/\d+/g) || []).join(",");
  const qNums = nums(nq);
  let best = null;
  let bestSim = 0;
  for (const p of existingProducts) {
    const np = normalizePersian(p.name);
    if (Math.abs(np.length - nq.length) > 2) continue;
    if (nums(np) !== qNums) continue;
    const sim = wordSimilarity(nq, np);
    if (sim > bestSim) {
      bestSim = sim;
      best = p;
    }
  }
  return bestSim >= 0.92 ? best : null;
}

window.SearchUtils = {
  normalizePersian,
  fuzzyScore,
  searchScore,
  fuzzySearchProducts,
  findMatchingProduct,
};
