// =====================================================================
// لایه دسترسی به دیتابیس (Supabase). تمام کوئری‌های برنامه از اینجا رد می‌شود
// تا اگر بعداً دیتابیس یا ساختار عوض شد، فقط همین فایل تغییر کند.
// =====================================================================

const { createClient } = supabase; // از CDN بارگذاری شده (index.html)

const client = createClient(
  window.APP_CONFIG.SUPABASE_URL,
  window.APP_CONFIG.SUPABASE_ANON_KEY
);
window.DB_CLIENT = client; // برای ماژول‌های دیگر (مثل ocr.js) که به functions.invoke نیاز دارند

const DB = {
  // ---------------------------------------------------------------
  // محصولات
  // ---------------------------------------------------------------
  async getAllProducts() {
    const all = [];
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await client
        .from("products")
        .select("id, name, normalized_name, created_at")
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw error;
      all.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
    }
    return all;
  },

  async createProduct(name) {
    const { data, error } = await client
      .from("products")
      .insert({ name, normalized_name: SearchUtils.normalizePersian(name) })
      .select()
      .single();
    if (error) throw error;
    return data;
  },

  /** ویرایش نام یک محصول (مثلاً برای اصلاح غلط املایی) — روی همه فاکتورهایی که این کالا در آن‌ها هست اثر می‌گذارد.
   *  فقط برای وقتی استفاده شود که مطمئنی این محصول در هیچ فاکتور دیگری با معنای متفاوت استفاده نشده. */
  async updateProductName(productId, name) {
    const trimmed = (name || "").trim();
    if (!trimmed) throw new Error("نام کالا نمی‌تواند خالی باشد");
    const { error } = await client
      .from("products")
      .update({ name: trimmed, normalized_name: SearchUtils.normalizePersian(trimmed) })
      .eq("id", productId);
    if (error) throw error;
  },

  /**
   * ویرایش نام کالا از داخل یک ردیف خرید مشخص، بدون اثر روی بقیه ردیف‌هایی که
   * به همین محصول وصل بودند (مثلاً وقتی دو کالای متفاوت اشتباهی یکی شده‌اند).
   * دنبال محصولی با همین نام دقیق می‌گردد؛ اگر نبود، محصول جدید می‌سازد،
   * و فقط همین ردیف خرید را به آن وصل می‌کند.
   */
  async setPurchaseItemProductName(purchaseId, name) {
    const trimmed = (name || "").trim();
    if (!trimmed) throw new Error("نام کالا نمی‌تواند خالی باشد");
    const normalized = SearchUtils.normalizePersian(trimmed);

    const { data: existing, error: findErr } = await client
      .from("products")
      .select("id, name")
      .eq("normalized_name", normalized)
      .maybeSingle();
    if (findErr) throw findErr;

    let productId = existing?.id;
    if (!productId) {
      const created = await this.createProduct(trimmed);
      productId = created.id;
    }

    const { error } = await client
      .from("purchases")
      .update({ product_id: productId })
      .eq("id", purchaseId);
    if (error) throw error;

    return productId;
  },

  /** آخرین قیمت + کل سابقه خرید یک کالا */
  async getProductHistory(productId) {
    const { data, error } = await client
      .from("purchases")
      .select("id, unit_price, quantity, total_price, purchase_date, supplier_name, invoice_id")
      .eq("product_id", productId)
      .order("purchase_date", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },

  /** آی‌دی همه کالاهایی که حداقل یک بار با این تعداد خریده شده‌اند */
  async getProductIdsByQuantity(qty) {
    const q = Number(qty);
    if (!Number.isFinite(q)) return new Set();
    const ids = new Set();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client
        .from("purchases")
        .select("product_id")
        .eq("quantity", q)
        .range(from, from + 999);
      if (error) throw error;
      (data ?? []).forEach((r) => ids.add(r.product_id));
      if (!data || data.length < 1000) break;
    }
    return ids;
  },

  /** برای صفحه «کالاهای ثبت‌شده»: هر کالا + آخرین قیمتش در یک کوئری */
  async getProductsWithLastPrice() {
    const products = await this.getAllProducts();
    const purchases = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await client
        .from("purchases")
        .select("product_id, unit_price, purchase_date")
        .order("purchase_date", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + 999);
      if (error) throw error;
      purchases.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    const lastByProduct = new Map();
    for (const row of purchases ?? []) {
      if (!lastByProduct.has(row.product_id)) {
        lastByProduct.set(row.product_id, row);
      }
    }
    return products.map((p) => ({
      ...p,
      lastPrice: lastByProduct.get(p.id)?.unit_price ?? null,
      lastDate: lastByProduct.get(p.id)?.purchase_date ?? null,
    }));
  },

  // ---------------------------------------------------------------
  // فاکتورها
  // ---------------------------------------------------------------
  async getAllInvoices() {
    const { data, error } = await client
      .from("invoices")
      .select("id, invoice_date, supplier_name, image_path, total_amount, items_count, created_at")
      .order("invoice_date", { ascending: false });
    if (error) throw error;
    return data ?? [];
  },

  async getInvoiceWithItems(invoiceId) {
    const { data: invoice, error: invErr } = await client
      .from("invoices")
      .select("*")
      .eq("id", invoiceId)
      .single();
    if (invErr) throw invErr;

    const { data: items, error: itemsErr } = await client
      .from("purchases")
      .select("id, product_id, quantity, unit_price, total_price, products(id, name)")
      .eq("invoice_id", invoiceId);
    if (itemsErr) throw itemsErr;

    return { invoice, items: items ?? [] };
  },

  /** ویرایش نام فروشنده یک فاکتور */
  async updateInvoiceSupplier(invoiceId, supplierName) {
    const { error } = await client
      .from("invoices")
      .update({ supplier_name: (supplierName || "").trim() || null })
      .eq("id", invoiceId);
    if (error) throw error;
  },

  /**
   * ذخیره نهایی فاکتور تایید‌شده: خود فاکتور + همه ردیف‌های خرید.
   * برای هر ردیف، اول دنبال کالای مشابه می‌گردد، اگر نبود کالای جدید می‌سازد.
   * rows: [{ name, quantity, unitPrice, totalPrice }]
   */
  async saveInvoice({ invoiceDate, supplierName, imagePath, rows }) {
    const totalAmount = rows.reduce((sum, r) => sum + (Number(r.totalPrice) || 0), 0);

    const { data: invoice, error: invErr } = await client
      .from("invoices")
      .insert({
        invoice_date: invoiceDate,
        supplier_name: supplierName || null,
        image_path: imagePath || null,
        total_amount: totalAmount,
        items_count: rows.length,
      })
      .select()
      .single();
    if (invErr) throw invErr;

    const existingProducts = await this.getAllProducts();
    const purchaseRows = [];

    for (const row of rows) {
      let product = SearchUtils.findMatchingProduct(row.name, existingProducts);
      if (!product) {
        product = await this.createProduct(row.name);
        existingProducts.push(product); // تا در همین حلقه هم به‌عنوان تکراری شناخته بشه
      }
      purchaseRows.push({
        product_id: product.id,
        invoice_id: invoice.id,
        unit_price: Number(row.unitPrice) || 0,
        quantity: Number(row.quantity) || 0,
        total_price: Number(row.totalPrice) || 0,
        purchase_date: invoiceDate,
        supplier_name: supplierName || null,
      });
    }

    if (purchaseRows.length) {
      const { error: purErr } = await client.from("purchases").insert(purchaseRows);
      if (purErr) throw purErr;
    }

    return invoice;
  },

  /**
   * بعد از هر ویرایش/حذفِ یک قلم داخل فاکتور، جمع کل و تعداد اقلام
   * فاکتور را دوباره از روی ردیف‌های باقی‌مانده محاسبه و ذخیره می‌کند.
   */
  async recalcInvoiceTotals(invoiceId) {
    const { data: items, error } = await client
      .from("purchases")
      .select("total_price")
      .eq("invoice_id", invoiceId);
    if (error) throw error;

    const total = (items ?? []).reduce((s, r) => s + (Number(r.total_price) || 0), 0);
    const { error: updErr } = await client
      .from("invoices")
      .update({ total_amount: total, items_count: (items ?? []).length })
      .eq("id", invoiceId);
    if (updErr) throw updErr;
  },

  /** ویرایش تعداد/قیمت یک قلم داخل یک فاکتور (مثلاً وقتی قیمت اشتباه ثبت شده) */
  async updatePurchaseItem(purchaseId, invoiceId, { quantity, unitPrice }) {
    const qty = Number(quantity) || 0;
    const unit = Number(unitPrice) || 0;
    const totalPrice = Math.round(qty * unit);

    const { error } = await client
      .from("purchases")
      .update({ quantity: qty, unit_price: unit, total_price: totalPrice })
      .eq("id", purchaseId);
    if (error) throw error;

    await this.recalcInvoiceTotals(invoiceId);
  },

  /** حذف یک قلم از داخل فاکتور (بدون حذف کل فاکتور) */
  async deletePurchaseItem(purchaseId, invoiceId) {
    const { error } = await client.from("purchases").delete().eq("id", purchaseId);
    if (error) throw error;

    await this.recalcInvoiceTotals(invoiceId);
  },

  // ---------------------------------------------------------------
  // آپلود عکس فاکتور به Supabase Storage
  // ---------------------------------------------------------------
  async uploadInvoiceImage(file) {
    const ext = (file.name?.split(".").pop() || "jpg").toLowerCase();
    const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;
    const { error } = await client.storage.from("invoice-images").upload(path, file, {
      contentType: file.type || "image/jpeg",
      upsert: false,
    });
    if (error) throw error;
    return path;
  },

  async getInvoiceImageUrl(path) {
    if (!path) return null;
    const { data, error } = await client.storage
      .from("invoice-images")
      .createSignedUrl(path, 60 * 60); // یک ساعت اعتبار
    if (error) return null;
    return data?.signedUrl ?? null;
  },

  async deleteInvoice(invoiceId) {
    const { error: purErr } = await client.from("purchases").delete().eq("invoice_id", invoiceId);
    if (purErr) throw purErr;
    const { error: invErr } = await client.from("invoices").delete().eq("id", invoiceId);
    if (invErr) throw invErr;
  },

  async deleteProduct(productId) {
    const { error: purErr } = await client.from("purchases").delete().eq("product_id", productId);
    if (purErr) throw purErr;
    const { error: prodErr } = await client.from("products").delete().eq("id", productId);
    if (prodErr) throw prodErr;
  },

  /** حذف گروهی چند کالا با هم (برای حالت انتخاب چندتایی) — دسته‌ای تا آدرس درخواست زیاد طولانی نشود */
  async deleteProducts(productIds) {
    if (!productIds || !productIds.length) return;
    const chunkSize = 100;
    for (let i = 0; i < productIds.length; i += chunkSize) {
      const chunk = productIds.slice(i, i + chunkSize);
      const { error: purErr } = await client.from("purchases").delete().in("product_id", chunk);
      if (purErr) throw purErr;
      const { error: prodErr } = await client.from("products").delete().in("id", chunk);
      if (prodErr) throw prodErr;
    }
  },
  async deleteProducts(productIds) {
    if (!productIds || !productIds.length) return;
    const { error: purErr } = await client.from("purchases").delete().in("product_id", productIds);
    if (purErr) throw purErr;
    const { error: prodErr } = await client.from("products").delete().in("id", productIds);
    if (prodErr) throw prodErr;
  },
};
window.DB = DB;

// =====================================================================
// ⚙️ ابزارهای موقت (یک دکمه‌ی شناور + منو)
// وقتی کارت با این ابزارها تموم شد، همه‌ی این بخش (از همین خط تا آخر فایل) رو پاک کن.
// =====================================================================
(function () {
  const MONTHS = ["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
  const pad = (n) => String(n).padStart(2, "0");
  const fa = (n) => Number(n).toLocaleString("fa-IR");
  const num = (v) => Number(v) || 0;
  const nm = (r) => r.products?.name ?? "—";
  const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

  // ---------- ابزارهای مشترک ----------
  function jalaliParts(isoDate) {
    const d = new Date(isoDate + "T12:00:00");
    const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
      year: "numeric", month: "numeric", day: "numeric",
    }).formatToParts(d);
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return { y: get("year"), m: get("month"), d: get("day") };
  }
  const jdate = (iso) => {
    const j = jalaliParts(iso);
    return `${j.y}/${pad(j.m)}/${pad(j.d)}`;
  };
  const monthKey = (iso) => {
    const j = jalaliParts(iso);
    return j.y * 100 + j.m;
  };
  const monthLabel = (k) => `${MONTHS[(k % 100) - 1]} ${Math.floor(k / 100)}`;

  async function loadPurchases() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await window.DB_CLIENT
        .from("purchases")
        .select("id, invoice_id, product_id, quantity, unit_price, total_price, purchase_date, supplier_name, products(name)")
        .order("purchase_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      all.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return all;
  }

  function monthGroups(rows) {
    const groups = new Map();
    for (const r of rows) {
      if (!r.purchase_date) continue;
      const k = monthKey(r.purchase_date);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const keys = [...groups.keys()].sort((a, b) => b - a);
    return { groups, keys };
  }

  /**
   * پنجره‌ی گزارش تمام‌صفحه
   * selects: [{ options: [[value, label], ...] }]
   * update(values) => { summary, extra, text }
   */
  function reportModal({ selects = [], update }) {
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;inset:0;z-index:100000;background:#fff;padding:12px;" +
      "display:flex;flex-direction:column;gap:8px;direction:rtl;";

    const selRow = document.createElement("div");
    selRow.style.cssText = "display:flex;gap:8px;";
    const sels = selects.map((s) => {
      const el = document.createElement("select");
      el.style.cssText = "flex:1;min-width:0;padding:12px;font-size:15px;";
      s.options.forEach(([v, label]) => {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = label;
        el.appendChild(o);
      });
      selRow.appendChild(el);
      return el;
    });
    if (sels.length) box.appendChild(selRow);

    const summary = document.createElement("div");
    summary.style.cssText =
      "background:#173B3F;color:#fff;border-radius:12px;padding:12px 14px;" +
      "font-size:14px;line-height:1.9;font-weight:600;";

    const extra = document.createElement("div");
    extra.style.cssText =
      "background:#fff7e6;border:1px solid #f0c36d;border-radius:12px;padding:10px;" +
      "font-size:13px;line-height:1.8;max-height:16vh;overflow:auto;";

    const ta = document.createElement("textarea");
    ta.readOnly = true;
    ta.style.cssText = "flex:1;font-size:13px;direction:rtl;";

    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "کپی";
    copy.style.cssText = "padding:12px;font-size:16px;";
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(ta.value);
      } catch (e) {
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        document.execCommand("copy");
      }
      copy.textContent = "✅ کپی شد";
    };

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "بستن";
    close.style.cssText = "padding:12px;font-size:16px;";
    close.onclick = () => box.remove();

    const show = () => {
      const r = update(sels.map((s) => s.value)) || {};
      summary.innerHTML = r.summary || "";
      summary.hidden = !r.summary;
      extra.innerHTML = r.extra || "";
      extra.hidden = !r.extra;
      ta.value = r.text || "";
      copy.textContent = "کپی";
    };
    sels.forEach((s) => { s.onchange = show; });

    box.append(summary, extra, ta, copy, close);
    document.body.appendChild(box);
    show();
  }

  // ---------- ابزار ۱: لیست کالاها ----------
  async function toolProductList() {
    const products = await DB.getAllProducts();
    const text = products.map((p) => String(p.id).slice(0, 8) + " | " + p.name).join("\n");
    reportModal({
      update: () => ({ summary: `کل کالاها: ${fa(products.length)}`, text }),
    });
  }

  // ---------- ابزار ۲: گزارش ماه ----------
  const sumOf = (rows) => rows.reduce((s, r) => s + num(r.total_price), 0);

  function stats(rows) {
    const invoices = new Set(rows.map((r) => r.invoice_id).filter(Boolean)).size;
    return { count: rows.length, invoices, sum: sumOf(rows) };
  }

  function nameDuplicates(rows) {
    const map = new Map();
    for (const r of rows) {
      const name = nm(r);
      const key = SearchUtils.normalizePersian(name);
      if (!map.has(key)) map.set(key, { name, count: 0 });
      map.get(key).count++;
    }
    return [...map.values()]
      .filter((x) => x.count > 1)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "fa"));
  }

  function invoiceGroups(rows) {
    const map = new Map();
    for (const r of rows) {
      const id = r.invoice_id ?? "none";
      if (!map.has(id)) {
        map.set(id, { id, date: r.purchase_date, supplier: r.supplier_name || "—", rows: [] });
      }
      map.get(id).rows.push(r);
    }
    return [...map.values()]
      .map((g) => ({ ...g, count: g.rows.length, sum: sumOf(g.rows) }))
      .sort((a, b) => a.date.localeCompare(b.date) || b.sum - a.sum);
  }
  const invKey = (v) => `${v.date}|${v.count}|${v.sum}`;

  /** فاکتورهایی که تاریخ، تعداد قلم و جمعشان دقیقاً یکی است = احتمالاً دوبار ثبت شده */
  function dupInvoiceInfo(invs) {
    const counts = new Map();
    invs.forEach((v) => counts.set(invKey(v), (counts.get(invKey(v)) || 0) + 1));
    const keys = new Set([...counts].filter(([, c]) => c > 1).map(([k]) => k));
    let extra = 0;
    const seen = new Set();
    for (const v of invs) {
      const k = invKey(v);
      if (!keys.has(k)) continue;
      if (seen.has(k)) extra += v.sum;
      else seen.add(k);
    }
    return { keys, extra, groups: keys.size };
  }

  /** ردیف‌هایی که تعداد × قیمت واحد با مبلغ کلشان نمی‌خواند */
  function badRows(rows) {
    return rows.filter((r) => {
      const calc = num(r.quantity) * num(r.unit_price);
      const tot = num(r.total_price);
      return Math.abs(calc - tot) > Math.max(10, tot * 0.01);
    });
  }

  const rowLine = (r) => `${jdate(r.purchase_date)} | ${nm(r)} | ${r.quantity} | ${r.unit_price} | ${r.total_price}`;

  function monthText(key, rows, view) {
    const st = stats(rows);
    const head = `${monthLabel(key)} — ${st.count} قلم — ${st.invoices} فاکتور — جمع ${st.sum}`;

    if (view === "invoices") {
      const invs = invoiceGroups(rows);
      const info = dupInvoiceInfo(invs);
      const lines = invs.map((v) =>
        `${jdate(v.date)} | ${v.supplier} | ${v.count} قلم | ${v.sum}${info.keys.has(invKey(v)) ? " ⚠️ تکراری؟" : ""}`
      );
      return head + "\n(تاریخ | فروشنده | تعداد قلم | جمع فاکتور)\n" + lines.join("\n");
    }

    if (view === "suspects") {
      const invs = invoiceGroups(rows);
      const info = dupInvoiceInfo(invs);
      const dupList = invs.filter((v) => info.keys.has(invKey(v)));
      const bad = badRows(rows);
      const top = [...rows].sort((a, b) => num(b.total_price) - num(a.total_price)).slice(0, 10);

      let t = head + "\n\n";
      t += `۱) فاکتورهای احتمالاً تکراری: ${dupList.length} فاکتور (اگه تکراری‌ها حذف بشن ${info.extra} کم می‌شه)\n`;
      t += dupList.length
        ? dupList.map((v) => `${jdate(v.date)} | ${v.supplier} | ${v.count} قلم | ${v.sum}`).join("\n")
        : "هیچ موردی نیست";
      t += `\n\n۲) ردیف‌هایی که تعداد × قیمت واحد با مبلغ کل نمی‌خونه: ${bad.length} ردیف\n`;
      t += bad.length ? bad.map(rowLine).join("\n") : "هیچ موردی نیست";
      t += `\n\n۳) ۱۰ ردیف با بیشترین مبلغ:\n` + top.map(rowLine).join("\n");
      return t;
    }

    return head + "\n(تاریخ | کالا | تعداد | قیمت واحد | مبلغ کل)\n" + rows.map(rowLine).join("\n");
  }

  async function toolMonthly() {
    const rows = await loadPurchases();
    const { groups, keys } = monthGroups(rows);
    if (!keys.length) { alert("خریدی ثبت نشده"); return; }

    reportModal({
      selects: [
        { options: keys.map((k) => [k, `${monthLabel(k)} (${groups.get(k).length} قلم)`]) },
        { options: [["rows", "لیست ردیف‌ها"], ["invoices", "به تفکیک فاکتور"], ["suspects", "⚠️ موارد مشکوک"]] },
      ],
      update: ([k, view]) => {
        const key = Number(k);
        const list = groups.get(key);
        const st = stats(list);
        const info = dupInvoiceInfo(invoiceGroups(list));
        const bad = badRows(list);
        const dups = nameDuplicates(list);
        const dupRows = dups.reduce((s, x) => s + x.count, 0);

        return {
          summary:
            `${monthLabel(key)}<br>` +
            `📦 تعداد قلم: ${fa(st.count)} &nbsp; 🧾 فاکتور: ${fa(st.invoices)}<br>` +
            `💰 جمع کل: ${fa(st.sum)} تومان<br>` +
            `⚠️ فاکتور احتمالاً تکراری: ${fa(info.groups)} مورد` +
            (info.extra ? ` (${fa(info.extra)} تومان)` : "") +
            `<br>⚠️ ردیف ناسازگار: ${fa(bad.length)}`,
          extra: dups.length
            ? `<b>🔁 اسم‌های تکراری: ${fa(dups.length)} مورد (جمعاً ${fa(dupRows)} ردیف)</b>` +
              dups.map((x) => `<div>${esc(x.name)} <b>× ${fa(x.count)}</b></div>`).join("")
            : `<b>🔁 اسم تکراری‌ای تو این ماه نیست</b>`,
          text: monthText(key, list, view),
        };
      },
    });
  }

  // ---------- ابزار ۳: کالاهای با قیمت یکسان/نزدیک ----------
  function tokens(name) {
    const n = SearchUtils.normalizePersian(name)
      .replace(/(\d)(?=[^\d\s])/g, "$1 ")
      .replace(/([^\d\s])(?=\d)/g, "$1 ");
    return new Set(n.split(/\s+/).filter(Boolean));
  }

  function similar(a, b) {
    let common = 0;
    for (const t of a) if (b.has(t)) common++;
    const min = Math.min(a.size, b.size);
    return min > 0 && common / min >= 0.6;
  }

  function priceGroups(products, tolPct, needSimilar) {
    const sorted = [...products].sort((a, b) => a.price - b.price);
    const clusters = [];
    let cur = [];
    let anchor = 0;
    for (const p of sorted) {
      if (cur.length && p.price <= anchor * (1 + tolPct / 100)) {
        cur.push(p);
      } else {
        if (cur.length) clusters.push(cur);
        cur = [p];
        anchor = p.price;
      }
    }
    if (cur.length) clusters.push(cur);

    const out = [];
    for (const c of clusters) {
      if (c.length < 2) continue;
      if (!needSimilar) { out.push(c); continue; }
      const tk = c.map((p) => tokens(p.name));
      const keep = c.filter((_, i) => tk.some((t, j) => j !== i && similar(tk[i], t)));
      if (keep.length >= 2) out.push(keep);
    }
    return out;
  }

  function priceText(groups) {
    return groups.map((g) => {
      const lo = g[0].price, hi = g[g.length - 1].price;
      const head = lo === hi ? `💲 ${lo}` : `💲 ${lo} تا ${hi}`;
      return head + ` — ${g.length} کالا\n` +
        g.map((p) => `${String(p.id).slice(0, 8)} | ${p.name} | ${p.price}`).join("\n");
    }).join("\n\n");
  }

  const PRICE_MODES = {
    same_sim: { label: "قیمت یکسان + اسم شبیه", tol: 0, sim: true },
    same: { label: "فقط قیمت یکسان", tol: 0, sim: false },
    near_sim: { label: "قیمت تا ۲٪ فرق + اسم شبیه", tol: 2, sim: true },
  };

  async function toolSamePrices() {
    const rows = await loadPurchases(); // مرتب‌شده از قدیم به جدید، پس آخری = آخرین قیمت
    const last = new Map();
    for (const r of rows) {
      last.set(r.product_id, { id: r.product_id, name: nm(r), price: num(r.unit_price) });
    }
    const products = [...last.values()].filter((p) => p.price > 0);

    reportModal({
      selects: [{ options: Object.entries(PRICE_MODES).map(([k, m]) => [k, m.label]) }],
      update: ([mode]) => {
        const m = PRICE_MODES[mode];
        const groups = priceGroups(products, m.tol, m.sim);
        const count = groups.reduce((s, g) => s + g.length, 0);
        return {
          summary: `کل کالاهای دارای قیمت: ${fa(products.length)}<br>${fa(groups.length)} گروه — ${fa(count)} کالا`,
          text: groups.length ? priceText(groups) : "موردی پیدا نشد",
        };
      },
    });
  }

  // ---------- ابزار ۴: قیمت‌های قاطی‌شده و ردیف‌های تکراری ----------
  function analyze(rows) {
    // الف) یک کالا با چند قیمت مختلف
    const byProduct = new Map();
    for (const r of rows) {
      if (!byProduct.has(r.product_id)) byProduct.set(r.product_id, []);
      byProduct.get(r.product_id).push(r);
    }
    const mixed = [];
    for (const list of byProduct.values()) {
      const prices = list.map((r) => num(r.unit_price)).filter((p) => p > 0);
      if (!prices.length) continue;
      if (Math.max(...prices) / Math.min(...prices) > 1.02) mixed.push(list);
    }
    mixed.sort((a, b) => nm(a[0]).localeCompare(nm(b[0]), "fa"));

    // ب) ردیف کاملاً تکراری (همان کالا، تاریخ، تعداد و قیمت)
    const exact = new Map();
    for (const r of rows) {
      const k = `${r.product_id}|${r.purchase_date}|${num(r.quantity)}|${num(r.unit_price)}`;
      if (!exact.has(k)) exact.set(k, []);
      exact.get(k).push(r);
    }
    const dups = [...exact.values()].filter((g) => g.length > 1);
    const dupExtra = dups.reduce((s, g) => s + num(g[0].total_price) * (g.length - 1), 0);
    const dupRows = dups.reduce((s, g) => s + g.length - 1, 0);

    // ج) تعداد و قیمت یکسان زیر چند کالای مختلف (احتمال اسم اشتباه)
    const same = new Map();
    for (const r of rows) {
      if (num(r.quantity) * num(r.unit_price) < 300000) continue;
      const k = `${num(r.quantity)}|${num(r.unit_price)}`;
      if (!same.has(k)) same.set(k, []);
      same.get(k).push(r);
    }
    const cross = [...same.values()].filter((g) => new Set(g.map((r) => r.product_id)).size > 1);

    return { mixed, dups, dupExtra, dupRows, cross };
  }

  function mixedText(view, a) {
    if (view === "mixed") {
      if (!a.mixed.length) return "موردی نیست";
      return a.mixed.map((list) =>
        `■ ${nm(list[0])}\n` +
        [...list].sort((x, y) => x.purchase_date.localeCompare(y.purchase_date))
          .map((r) => `${jdate(r.purchase_date)} | ${r.quantity} × ${r.unit_price}`).join("\n")
      ).join("\n\n");
    }
    if (view === "dups") {
      if (!a.dups.length) return "موردی نیست";
      return [...a.dups]
        .sort((x, y) => nm(x[0]).localeCompare(nm(y[0]), "fa"))
        .map((g) => `${nm(g[0])} | ${jdate(g[0].purchase_date)} | ${g[0].quantity} × ${g[0].unit_price} | ${g.length} بار`)
        .join("\n");
    }
    if (!a.cross.length) return "موردی نیست";
    return a.cross.map((g) => {
      const lines = [...new Set(g.map((r) => `${nm(r)} | ${jdate(r.purchase_date)}`))];
      return `■ ${g[0].quantity} × ${g[0].unit_price}\n` + lines.join("\n");
    }).join("\n\n");
  }

  async function toolMixed() {
    const rows = await loadPurchases();
    const { groups, keys } = monthGroups(rows);
    if (!keys.length) { alert("خریدی ثبت نشده"); return; }

    reportModal({
      selects: [
        { options: keys.map((k) => [k, monthLabel(k)]) },
        { options: [["mixed", "یک کالا با چند قیمت"], ["dups", "ردیف کاملاً تکراری"], ["cross", "قیمت و تعداد یکسان زیر کالاهای مختلف"]] },
      ],
      update: ([k, view]) => {
        const list = groups.get(Number(k));
        const a = analyze(list);
        return {
          summary:
            `کل ردیف‌های این ماه: ${fa(list.length)}<br>` +
            `🔸 کالای با چند قیمت: ${fa(a.mixed.length)}<br>` +
            `🔁 ردیف تکراری: ${fa(a.dupRows)} ردیف (${fa(a.dupExtra)} تومان اضافه)<br>` +
            `❓ گروه قیمت یکسان زیر چند اسم: ${fa(a.cross.length)}`,
          text: mixedText(view, a),
        };
      },
    });
  }

  // ---------- ابزار ۵: حذف یک ماه ----------
  function downloadJson(filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function deleteIn(table, col, ids) {
    for (let i = 0; i < ids.length; i += 100) {
      const { error } = await window.DB_CLIENT.from(table).delete().in(col, ids.slice(i, i + 100));
      if (error) throw error;
    }
  }

  async function toolDeleteMonth() {
    const rows = await loadPurchases();
    const invoices = await DB.getAllInvoices();
    const keySet = new Set();
    rows.forEach((r) => r.purchase_date && keySet.add(monthKey(r.purchase_date)));
    invoices.forEach((v) => v.invoice_date && keySet.add(monthKey(v.invoice_date)));
    const keys = [...keySet].sort((a, b) => b - a);
    if (!keys.length) { alert("چیزی ثبت نشده"); return; }

    const pick = () => {
      const k = Number(sel.value);
      return {
        k,
        rs: rows.filter((r) => r.purchase_date && monthKey(r.purchase_date) === k),
        iv: invoices.filter((v) => v.invoice_date && monthKey(v.invoice_date) === k),
      };
    };

    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;inset:0;z-index:100000;background:#fff;padding:12px;" +
      "display:flex;flex-direction:column;gap:10px;direction:rtl;";

    const sel = document.createElement("select");
    sel.style.cssText = "padding:12px;font-size:15px;";
    keys.forEach((k) => {
      const o = document.createElement("option");
      o.value = k;
      o.textContent = monthLabel(k);
      sel.appendChild(o);
    });

    const info = document.createElement("div");
    info.style.cssText =
      "background:#173B3F;color:#fff;border-radius:12px;padding:12px 14px;" +
      "font-size:14px;line-height:1.9;font-weight:600;";

    const del = document.createElement("button");
    del.type = "button";
    del.style.cssText = "padding:14px;font-size:16px;background:#c0392b;color:#fff;border:0;border-radius:10px;";

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "بستن";
    close.style.cssText = "padding:12px;font-size:16px;";
    close.onclick = () => box.remove();

    const show = () => {
      const { k, rs, iv } = pick();
      info.innerHTML =
        `${monthLabel(k)}<br>🧾 فاکتور: ${fa(iv.length)} &nbsp; 📦 قلم: ${fa(rs.length)}<br>` +
        `💰 جمع: ${fa(sumOf(rs))} تومان`;
      del.textContent = `🗑 حذف کامل ${monthLabel(k)}`;
    };
    sel.onchange = show;

    del.onclick = async () => {
      const { k, rs, iv } = pick();
      if (!rs.length && !iv.length) return;
      if (!confirm(
        `${fa(iv.length)} فاکتور و ${fa(rs.length)} قلم از ${monthLabel(k)} برای همیشه پاک می‌شود.\n` +
        `اول یک فایل پشتیبان دانلود می‌شود. ادامه؟`
      )) return;
      del.disabled = true;
      del.textContent = "در حال حذف…";
      try {
        downloadJson(`backup-${k}.json`, { month: monthLabel(k), invoices: iv, purchases: rs });
        await new Promise((r) => setTimeout(r, 1500));
        const ivIds = iv.map((v) => v.id);
        await deleteIn("purchases", "id", rs.map((r) => r.id));
        await deleteIn("purchases", "invoice_id", ivIds);
        await deleteIn("invoices", "id", ivIds);
        alert("✅ حذف شد");
        box.remove();
        location.reload();
      } catch (e) {
        alert("خطا: " + (e?.message || e));
        del.disabled = false;
        show();
      }
    };

    box.append(sel, info, del, close);
    document.body.appendChild(box);
    show();
  }

  // ---------- منوی شناور ⚙️ ----------
  const TOOLS = [
    ["📋 لیست کالاها", toolProductList],
    ["📅 گزارش ماه", toolMonthly],
    ["💲 قیمت‌های یکسان", toolSamePrices],
    ["🔍 قیمت‌های قاطی", toolMixed],
    ["🗑 حذف ماه", toolDeleteMonth],
  ];

  async function runTool(fn) {
    const hasLoading = typeof setLoading === "function";
    try {
      if (hasLoading) setLoading(true, "در حال آماده‌سازی…");
      await fn();
    } catch (e) {
      alert("خطا: " + (e?.message || e));
    } finally {
      if (hasLoading) setLoading(false);
    }
  }

  function initHub() {
    const KEY = "tools-gear-pos";
    const gear = document.createElement("button");
    gear.type = "button";
    gear.textContent = "⚙️";
    gear.setAttribute("aria-label", "ابزارها");
    gear.style.cssText =
      "position:fixed;left:12px;top:" + Math.max(80, window.innerHeight - 150) + "px;" +
      "width:46px;height:46px;border-radius:50%;border:0;padding:0;background:#222;color:#fff;" +
      "font-size:22px;line-height:46px;text-align:center;z-index:99999;opacity:.85;" +
      "touch-action:none;user-select:none;-webkit-user-select:none;" +
      "box-shadow:0 2px 8px rgba(0,0,0,.35);";

    const place = (l, t) => {
      const w = gear.offsetWidth || 46, h = gear.offsetHeight || 46;
      gear.style.left = clamp(l, 0, window.innerWidth - w) + "px";
      gear.style.top = clamp(t, 0, window.innerHeight - h) + "px";
    };

    document.body.appendChild(gear);
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s) place(s.l, s.t);
    } catch (e) {}

    let menu = null;
    const closeMenu = () => {
      if (menu) { menu.remove(); menu = null; }
    };
    const openMenu = () => {
      menu = document.createElement("div");
      menu.style.cssText =
        "position:fixed;z-index:99998;background:#222;color:#fff;border-radius:14px;padding:6px;" +
        "display:flex;flex-direction:column;gap:4px;direction:rtl;box-shadow:0 4px 16px rgba(0,0,0,.4);";
      TOOLS.forEach(([label, fn]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText =
          "padding:12px 16px;font-size:15px;border:0;border-radius:10px;background:#333;" +
          "color:#fff;text-align:right;white-space:nowrap;";
        b.onclick = () => { closeMenu(); runTool(fn); };
        menu.appendChild(b);
      });
      document.body.appendChild(menu);

      const r = gear.getBoundingClientRect();
      const mw = menu.offsetWidth, mh = menu.offsetHeight;
      let top = r.top > window.innerHeight / 2 ? r.top - mh - 8 : r.bottom + 8;
      top = clamp(top, 8, window.innerHeight - mh - 8);
      const left = clamp(r.left, 8, window.innerWidth - mw - 8);
      menu.style.top = top + "px";
      menu.style.left = left + "px";
    };

    document.addEventListener("pointerdown", (e) => {
      if (menu && !menu.contains(e.target) && e.target !== gear) closeMenu();
    }, true);

    let active = false, moved = false, sx = 0, sy = 0, bl = 0, bt = 0;

    gear.addEventListener("pointerdown", (e) => {
      active = true;
      moved = false;
      sx = e.clientX;
      sy = e.clientY;
      const r = gear.getBoundingClientRect();
      bl = r.left;
      bt = r.top;
      try { gear.setPointerCapture(e.pointerId); } catch (err) {}
    });

    gear.addEventListener("pointermove", (e) => {
      if (!active) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      if (!moved) closeMenu();
      moved = true;
      e.preventDefault();
      place(bl + dx, bt + dy);
    });

    gear.addEventListener("pointerup", () => {
      if (!active) return;
      active = false;
      if (moved) {
        try {
          const r = gear.getBoundingClientRect();
          localStorage.setItem(KEY, JSON.stringify({ l: r.left, t: r.top }));
        } catch (err) {}
      } else {
        if (menu) closeMenu();
        else openMenu();
      }
    });

    gear.addEventListener("pointercancel", () => { active = false; });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initHub);
  } else {
    initHub();
  }
})();
