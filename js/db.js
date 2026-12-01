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

  /** حذف گروهی چند کالا با هم (برای حالت انتخاب چندتایی) */
  async deleteProducts(productIds) {
    if (!productIds || !productIds.length) return;
    const { error: purErr } = await client.from("purchases").delete().in("product_id", productIds);
    if (purErr) throw purErr;
    const { error: prodErr } = await client.from("products").delete().in("id", productIds);
    if (prodErr) throw prodErr;
  },
};
window.DB = DB;
// ===== ابزار موقت: کپی لیست کالاها (بعد از اصلاح اسم‌ها پاکش کن) =====
(function () {
  function addBtn() {
    const btn = document.createElement("button");
    btn.textContent = "📋 لیست کالاها";
    btn.style.cssText =
      "position:fixed;bottom:80px;left:12px;z-index:99999;padding:10px 14px;" +
      "border-radius:10px;border:0;background:#222;color:#fff;font-size:14px;";

    btn.onclick = async () => {
      try {
        btn.textContent = "...";
        const products = await DB.getAllProducts();
        const text = products
          .map((p) => {
            const sid = String(p.id);
            return (sid.length > 8 ? sid.slice(0, 8) : sid) + " | " + p.name;
          })
          .join("\n");
        btn.textContent = "📋 لیست کالاها";

        const box = document.createElement("div");
        box.style.cssText =
          "position:fixed;inset:0;z-index:100000;background:#fff;padding:12px;" +
          "display:flex;flex-direction:column;gap:8px;";
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.readOnly = true;
        ta.style.cssText = "flex:1;font-size:13px;direction:ltr;";
        const copy = document.createElement("button");
        copy.textContent = "کپی همه (" + products.length + " کالا)";
        copy.style.cssText = "padding:12px;font-size:16px;";
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(text);
          } catch (e) {
            ta.select();
            ta.setSelectionRange(0, text.length);
            document.execCommand("copy");
          }
          copy.textContent = "✅ کپی شد";
        };
        const close = document.createElement("button");
        close.textContent = "بستن";
        close.style.cssText = "padding:12px;font-size:16px;";
        close.onclick = () => box.remove();
        box.append(ta, copy, close);
        document.body.appendChild(box);
      } catch (e) {
        btn.textContent = "📋 لیست کالاها";
        alert("خطا: " + e.message);
      }
    };
    document.body.appendChild(btn);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addBtn);
  } else {
    addBtn();
  }
})();// ===== ابزار موقت: گزارش خریدها به تفکیک ماه شمسی (بعد از استفاده پاکش کن) =====
(function () {
  const MONTHS = ["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
  const pad = (n) => String(n).padStart(2, "0");

  function jalaliParts(isoDate) {
    const d = new Date(isoDate + "T12:00:00");
    const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
      year: "numeric", month: "numeric", day: "numeric",
    }).formatToParts(d);
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return { y: get("year"), m: get("month"), d: get("day") };
  }

  async function loadAll() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await window.DB_CLIENT
        .from("purchases")
        .select("id, quantity, unit_price, total_price, purchase_date, products(name)")
        .order("purchase_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      all.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return all;
  }

  function buildText(key, rows) {
    const y = Math.floor(key / 100), m = key % 100;
    const sum = rows.reduce((s, r) => s + (Number(r.total_price) || 0), 0);
    const lines = rows.map((r) => {
      const j = jalaliParts(r.purchase_date);
      return `${j.y}/${pad(j.m)}/${pad(j.d)} | ${r.products?.name ?? "—"} | ${r.quantity} | ${r.unit_price}`;
    });
    return `${MONTHS[m - 1]} ${y} — ${rows.length} ردیف — جمع ${sum}\n` + lines.join("\n");
  }

  function addBtn() {
    const btn = document.createElement("button");
    btn.textContent = "📅 گزارش ماه";
    btn.style.cssText =
      "position:fixed;bottom:130px;left:12px;z-index:99999;padding:10px 14px;" +
      "border-radius:10px;border:0;background:#222;color:#fff;font-size:14px;";

    btn.onclick = async () => {
      try {
        btn.textContent = "...";
        const rows = await loadAll();
        btn.textContent = "📅 گزارش ماه";

        const groups = new Map();
        for (const r of rows) {
          if (!r.purchase_date) continue;
          const j = jalaliParts(r.purchase_date);
          const key = j.y * 100 + j.m;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(r);
        }
        const keys = [...groups.keys()].sort((a, b) => b - a);
        if (!keys.length) { alert("خریدی ثبت نشده"); return; }

        const box = document.createElement("div");
        box.style.cssText =
          "position:fixed;inset:0;z-index:100000;background:#fff;padding:12px;" +
          "display:flex;flex-direction:column;gap:8px;";

        const sel = document.createElement("select");
        sel.style.cssText = "padding:12px;font-size:16px;";
        keys.forEach((k) => {
          const o = document.createElement("option");
          o.value = k;
          o.textContent = `${MONTHS[(k % 100) - 1]} ${Math.floor(k / 100)} (${groups.get(k).length} ردیف)`;
          sel.appendChild(o);
        });

        const ta = document.createElement("textarea");
        ta.readOnly = true;
        ta.style.cssText = "flex:1;font-size:13px;direction:rtl;";
        const show = () => { ta.value = buildText(Number(sel.value), groups.get(Number(sel.value))); };
        sel.onchange = show;
        show();

        const copy = document.createElement("button");
        copy.textContent = "کپی این ماه";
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
        close.textContent = "بستن";
        close.style.cssText = "padding:12px;font-size:16px;";
        close.onclick = () => box.remove();

        box.append(sel, ta, copy, close);
        document.body.appendChild(box);
      } catch (e) {
        btn.textContent = "📅 گزارش ماه";
        alert("خطا: " + e.message);
      }
    };
    document.body.appendChild(btn);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addBtn);
  } else {
    addBtn();
  }
})();
// ===== ابزار موقت: گزارش خریدها به تفکیک ماه شمسی (بعد از استفاده پاکش کن) =====
(function () {
  const MONTHS = ["فروردین","اردیبهشت","خرداد","تیر","مرداد","شهریور","مهر","آبان","آذر","دی","بهمن","اسفند"];
  const pad = (n) => String(n).padStart(2, "0");
  const fa = (n) => Number(n).toLocaleString("fa-IR");

  function jalaliParts(isoDate) {
    const d = new Date(isoDate + "T12:00:00");
    const parts = new Intl.DateTimeFormat("en-US-u-ca-persian", {
      year: "numeric", month: "numeric", day: "numeric",
    }).formatToParts(d);
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return { y: get("year"), m: get("month"), d: get("day") };
  }

  async function loadAll() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await window.DB_CLIENT
        .from("purchases")
        .select("id, invoice_id, quantity, unit_price, total_price, purchase_date, products(name)")
        .order("purchase_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + 999);
      if (error) throw error;
      all.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return all;
  }

  function stats(rows) {
    const sum = rows.reduce((s, r) => s + (Number(r.total_price) || 0), 0);
    const invoices = new Set(rows.map((r) => r.invoice_id).filter(Boolean)).size;
    return { count: rows.length, invoices, sum };
  }

  function buildText(key, rows) {
    const y = Math.floor(key / 100), m = key % 100;
    const st = stats(rows);
    const lines = rows.map((r) => {
      const j = jalaliParts(r.purchase_date);
      return `${j.y}/${pad(j.m)}/${pad(j.d)} | ${r.products?.name ?? "—"} | ${r.quantity} | ${r.unit_price}`;
    });
    return `${MONTHS[m - 1]} ${y} — ${st.count} قلم — ${st.invoices} فاکتور — جمع ${st.sum}\n` + lines.join("\n");
  }

  function addBtn() {
    const btn = document.createElement("button");
    btn.textContent = "📅 گزارش ماه";
    btn.style.cssText =
      "position:fixed;bottom:130px;left:12px;z-index:99999;padding:10px 14px;" +
      "border-radius:10px;border:0;background:#222;color:#fff;font-size:14px;";

    btn.onclick = async () => {
      try {
        btn.textContent = "...";
        const rows = await loadAll();
        btn.textContent = "📅 گزارش ماه";

        const groups = new Map();
        for (const r of rows) {
          if (!r.purchase_date) continue;
          const j = jalaliParts(r.purchase_date);
          const key = j.y * 100 + j.m;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(r);
        }
        const keys = [...groups.keys()].sort((a, b) => b - a);
        if (!keys.length) { alert("خریدی ثبت نشده"); return; }

        const box = document.createElement("div");
        box.style.cssText =
          "position:fixed;inset:0;z-index:100000;background:#fff;padding:12px;" +
          "display:flex;flex-direction:column;gap:8px;direction:rtl;";

        const sel = document.createElement("select");
        sel.style.cssText = "padding:12px;font-size:16px;";
        keys.forEach((k) => {
          const o = document.createElement("option");
          o.value = k;
          o.textContent = `${MONTHS[(k % 100) - 1]} ${Math.floor(k / 100)} (${groups.get(k).length} قلم)`;
          sel.appendChild(o);
        });

        const summary = document.createElement("div");
        summary.style.cssText =
          "background:#173B3F;color:#fff;border-radius:12px;padding:14px;" +
          "font-size:16px;line-height:2;font-weight:600;";

        const ta = document.createElement("textarea");
        ta.readOnly = true;
        ta.style.cssText = "flex:1;font-size:13px;direction:rtl;";

        const show = () => {
          const key = Number(sel.value);
          const list = groups.get(key);
          const st = stats(list);
          summary.innerHTML =
            `${MONTHS[(key % 100) - 1]} ${fa(Math.floor(key / 100))}<br>` +
            `📦 تعداد قلم: ${fa(st.count)}<br>` +
            `🧾 تعداد فاکتور: ${fa(st.invoices)}<br>` +
            `💰 جمع کل: ${fa(st.sum)} تومان`;
          ta.value = buildText(key, list);
        };
        sel.onchange = show;
        show();

        const copy = document.createElement("button");
        copy.textContent = "کپی این ماه";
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
        close.textContent = "بستن";
        close.style.cssText = "padding:12px;font-size:16px;";
        close.onclick = () => box.remove();

        box.append(sel, summary, ta, copy, close);
        document.body.appendChild(box);
      } catch (e) {
        btn.textContent = "📅 گزارش ماه";
        alert("خطا: " + e.message);
      }
    };
    document.body.appendChild(btn);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addBtn);
  } else {
    addBtn();
  }
})();
