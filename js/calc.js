  // ===== CALCULATOR =====
  // Суурь хүү (currentRate, доор) Монголбанкны нийтлэдэг арилжааны банкуудын орон сууцны
  // ипотекийн зээлийн жигнэсэн дундаж хүүний тайланд (stat.mongolbank.mn/finance, 2026 оны
  // 4-р сарын мэдээллээр) үндэслэсэн ойролцоо тоо. Энэ статистикийн хуудас JavaScript-аар
  // рендерлэгддэг тул script-ээр шинэчилж чадаагүй — 2026-08-13-нд дахин шалгахыг оролдоход
  // ч шинэ мэдээлэл олдоогүй тул огноог UI дээр тодорхой харуулж байна (доорх сануулга).
  //
  // ЭХ СУРВАЛЖ: банкны жагсаалт кодод hardcode хийгдэхгүй — /data/banks.json-оос ачаална.
  // Банк бүрийн хүү/нөхцөл ЗӨВХӨН тухайн банкны албан ёсны вэбсайтаас шалгасан утга
  // (verified: true) эсвэл "Тодорхойгүй" (verified: false); checkedAt нь сүүлд шалгасан огноо.
  // Банк нэмэх/хасах, хүү шинэчлэхдээ зөвхөн тэр JSON файлыг засна — нүүрний банкны мөр,
  // тооцоолуурын таб, "N банк" гэсэн тоо бүгд тэндээс автоматаар үүснэ.
  let banks = [];
  let banksMeta = { updatedAt: null };
  let _banksLoaded = false;

  async function loadBanks() {
    try {
      const res = await fetch("/data/banks.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = await res.json();
      banks = Array.isArray(json.banks) ? json.banks : [];
      banksMeta = { updatedAt: json.updatedAt || null };
    } catch (e) {
      console.error("loadBanks failed:", e.message);
      banks = [];
    }
    _banksLoaded = true;
    renderBankTabs();
    if (banks.length) selectBank(currentBankIdx >= banks.length ? 0 : currentBankIdx);
    else selectBank(-1);
    renderBanksStrip();
    // Count of registered bank products — the synthetic "Бэлэн мөнгө" tab is not a bank.
    document.querySelectorAll("[data-bank-count]").forEach(el => { el.textContent = banks.length; });
    // Manual check date from banks.json — there is no automatic feed, so never "real-time".
    document.querySelectorAll("[data-bank-updated]").forEach(el => { el.textContent = banksMeta.updatedAt ? "мэдээллийг " + banksMeta.updatedAt + "-нд гараар шалгасан" : "шалгасан огноо тодорхойгүй"; });
  }

  // ---- Bank status: ONE derivation used by the tab, the info card, the home strip and the
  // comparison, so a bank can never read "Шалгасан" in one place and something else in another.
  //   verified    — the official product page was read on checkedAt and the rate is on it
  //   unconfirmed — the official page could not be read (404, captcha, error) → we say exactly
  //                 that; we never guess that the bank "did not publish" a rate
  //   no_rate     — only when banks.json explicitly records rateNotPublished: true
  // Dates are manual check dates from banks.json; nothing here is "real-time".
  function bankStatus(b) {
    if (!b) return { key: 'cash', short: '', label: '' };
    if (b.verified && b.checkedAt) {
      const re = b.recheck && b.recheck.result === 'unreachable' ? ` (${b.recheck.date}-нд дахин шалгахад албан хуудас нээгдээгүй)` : '';
      return { key: 'verified', short: 'Шалгасан: ' + b.checkedAt, label: 'Албан эх сурвалжаас ' + b.checkedAt + '-нд шалгасан' + re };
    }
    if (b.referenceTerms) return { key: 'reference', short: 'Жишиг хүү · албан тариф баталгаажаагүй', label: 'Албан тариф баталгаажаагүй. Урьдчилсан тооцоо.' };
    if (b.rateNotPublished && b.checkedAt) return { key: 'no_rate', short: 'Хүү нийтлэгдээгүй · ' + b.checkedAt, label: 'Эх сурвалжийг ' + b.checkedAt + '-нд шалгасан боловч хүү нийтлэгдээгүй' };
    return { key: 'unconfirmed', short: 'Нөхцөлийг баталгаажуулж чадсангүй', label: 'Албан хүүг баталгаажуулж чадаагүй тул банкнаас санал болгосон хүүгээ оруулж тооцно уу.' };
  }
  function bankCheckedText(b) { return bankStatus(b).short; }
  function bankRateShort(b) {
    if (b.verified && b.annualRateText) return b.annualRateText.split('(')[0].trim();
    if (b.referenceTerms) return `сарын ${b.referenceTerms.monthlyRatePctMin}–${b.referenceTerms.monthlyRatePctMax}%`;
    return 'Албан хүү тодорхойгүй';
  }
  // Annuity with a MONTHLY rate given directly (Zary.mn quotes 1.7–1.8% per month → 0.017 / 0.018).
  function monthlyPaymentAtMonthlyRate(principalT, monthlyRate, months) {
    if (!(principalT > 0) || !(months > 0)) return 0;
    if (monthlyRate === 0) return principalT / months;
    const f = Math.pow(1 + monthlyRate, months);
    return principalT * monthlyRate * f / (f - 1);
  }
  const PRODUCT_TYPE_LABEL = { standard: 'Орон сууцны энгийн зээл', amin: 'Амины орон сууцны зээл', subsidized: 'Хөнгөлөлттэй ипотек (6%)' };
  // A product type is only shown when banks.json carries one; a missing/null type means it
  // could not be confirmed from the bank's own product page — said so, never guessed.
  function productTypeLabel(b) { return PRODUCT_TYPE_LABEL[b && b.productType] || 'Бүтээгдэхүүний төрөл баталгаажаагүй'; }
  function productTypeSourceNote(b) {
    if (b && b.productTypeSource && b.productTypeCheckedAt) return 'Төрлийг албан хуудсаар ' + b.productTypeCheckedAt + '-нд шалгасан';
    if (b && b.productTypeNote) return b.productTypeNote;
    return '';
  }

  // Нүүр хуудасны "Банк" мөр — banks.json-оос үүснэ (өмнө нь index.html-д гараар 8 ширхэг бичигдсэн байсан).
  function renderBanksStrip() {
    const row = document.getElementById("banksRow");
    if (!row) return;
    if (!banks.length) { row.innerHTML = "<div class=\"banks-empty\">Банкны мэдээлэл ачаалж чадсангүй.</div>"; return; }
    // Logo + name only — rates, check dates and notes live in the calculator (#calc).
    row.innerHTML = banks.map(b => {
      return `<a class="bank-pill" href="${esc(b.sourceUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(b.name + " — албан ёсны хуудас")}">
        <div class="bp-logo" style="background:${b.color};${b.dark ? "color:#0A1628;" : ""}">${esc(b.short)}</div>
        <div class="bp-name">${esc(b.name)}</div>
      </a>`;
    }).join("");
    row.removeAttribute("aria-busy");
    if (!row._banksBound) {
      row._banksBound = true;
      row.addEventListener("scroll", updateBanksArrows, { passive: true });
      window.addEventListener("resize", updateBanksArrows);
    }
    updateBanksArrows();
  }
  // Arrows only when the single row is wider than the screen, and only on pointer (non-touch) devices.
  function updateBanksArrows() {
    const row = document.getElementById("banksRow");
    const prev = document.getElementById("banksPrev"), next = document.getElementById("banksNext");
    if (!row || !prev || !next) return;
    const overflow = row.scrollWidth - row.clientWidth > 2;
    const pointer = !(window.matchMedia && window.matchMedia("(hover: none)").matches);
    prev.hidden = next.hidden = !(overflow && pointer);
    prev.disabled = row.scrollLeft <= 2;
    next.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
  }
  function scrollBanks(dir) {
    const row = document.getElementById("banksRow");
    if (row) row.scrollBy({ left: dir * Math.max(160, row.clientWidth * 0.7), behavior: "smooth" });
  }

  // Derived purely from the verified text fields above at render/select time — never a
  // second, separately-maintained copy of a number that could drift out of sync with the
  // audited source string. Returns null whenever the underlying field is itself
  // "Тодорхойгүй" (or the bank overall unverified), so callers can tell "known" from
  // "unknown" instead of silently defaulting to something invented.
  function parseBankRateRange(bank) {
    if (!bank.verified) return null;
    const text = bank.annualRateText.split('(')[0]; // drop a "(бодит өртөг ...)" parenthetical
    const nums = text.match(/\d+(\.\d+)?/g);
    if (!nums || !nums.length) return null;
    const vals = nums.map(Number);
    return { min: Math.min.apply(null, vals), max: Math.max.apply(null, vals) };
  }
  function parseBankDownMinPct(bank) {
    if (!bank.verified) return null;
    const m = bank.downPaymentText.match(/(\d+)\s*%/);
    return m ? parseInt(m[1], 10) : null;
  }
  function parseBankMaxTermMonths(bank) {
    if (!bank.verified) return null;
    const m = bank.loanTermText.match(/(\d+)\s*сар/);
    return m ? parseInt(m[1], 10) : null;
  }

  // Annuity payment in ₮ for principalT (₮) at annualPct over `months`.
  function monthlyPayment(principalT, annualPct, months) {
    if (!(principalT > 0) || !(months > 0)) return 0;
    const r = annualPct / 100 / 12;
    if (r === 0) return principalT / months;
    const f = Math.pow(1 + r, months);
    return principalT * r * f / (f - 1);
  }

  // ---- A rate the buyer typed in (from their bank) for a product whose official rate we could
  // not confirm. Session-only and per product: never written to banks.json, never mixed with
  // official data, never carried to another bank.
  const userRates = new Map();
  const productKey = (b) => b.name + '|' + b.productName;
  function getUserRate(b) { const v = b ? userRates.get(productKey(b)) : null; return typeof v === 'number' ? v : null; }
  function setUserRate(idx, raw) {
    const b = banks[idx];
    if (!b) return;
    const v = parseFloat(String(raw).replace(',', '.'));
    if (Number.isFinite(v) && v > 0 && v < 100) userRates.set(productKey(b), v); else userRates.delete(productKey(b));
    calculate();
  }

  // One product evaluated against the buyer's own inputs (all amounts ₮, term in years).
  // Pure: used by both the single-bank calculator and the comparison, so they always agree.
  // Rate source, in order: the bank's official tier for the buyer's down payment → the
  // official rate (range) → the rate the buyer typed in → none (no payment shown).
  // Meeting the down-payment minimum is reported as exactly that — never as an approval.
  function evaluateProduct(b, priceT, downT, termY) {
    const official = parseBankRateRange(b);
    const downPct = priceT > 0 ? downT / priceT * 100 : 0;
    let rate = null, rateSource = null, tier = null, tierNote = '';
    if (official && Array.isArray(b.rateTiers) && b.rateTiers.length) {
      const sorted = b.rateTiers.slice().sort((x, y) => x.downMinPct - y.downMinPct);
      tier = sorted.filter(t => downPct + 1e-9 >= t.downMinPct).pop() || null;
      if (!tier) { tier = sorted[0]; tierNote = `Урьдчилгаа хамгийн доод шатлалд (${sorted[0].downMinPct}%) хүрээгүй тул тэр шатлалын хүүгээр тооцов.`; }
      rate = { min: tier.rate, max: tier.rate }; rateSource = 'tier';
    } else if (official) {
      rate = official; rateSource = 'official';
    } else if (getUserRate(b) != null) {
      rate = { min: getUserRate(b), max: getUserRate(b) }; rateSource = 'user';
    } else if (b.referenceTerms) {
      // Third-party reference, kept apart from the official tariff and labelled as such.
      const rt = b.referenceTerms;
      rate = { min: rt.monthlyRatePctMin * 12, max: rt.monthlyRatePctMax * 12, monthlyMin: rt.monthlyRatePctMin / 100, monthlyMax: rt.monthlyRatePctMax / 100 };
      rateSource = 'reference';
    }
    const ref = !b.verified && b.referenceTerms ? b.referenceTerms : null;
    const downSource = parseBankDownMinPct(b) != null ? 'official' : (ref ? 'reference' : null);
    const downMinPct = downSource === 'official' ? parseBankDownMinPct(b) : (ref ? ref.downMinPct : null);
    const maxTermMo = parseBankMaxTermMonths(b) || (ref ? ref.maxTermMonths : null);
    const requiredDown = downMinPct != null ? Math.round(priceT * downMinPct / 100) : null;
    const shortfall = requiredDown != null ? Math.max(0, requiredDown - downT) : null;
    const loan = Math.max(0, priceT - downT);
    const capT = b.cap ? b.cap * 1000000 : null;
    const capGap = capT && loan > capT ? loan - capT : 0;
    const financed = capGap ? capT : loan;
    const maxTermY = maxTermMo ? maxTermMo / 12 : null;
    const usedTermY = maxTermY && termY > maxTermY ? maxTermY : termY;
    const termNote = maxTermY && termY > maxTermY
      ? (ref && !parseBankMaxTermMonths(b)
        ? `Хүссэн ${termY} жил нь Жишиг нөхцөлийн дээд хугацаа ${maxTermY} жилээс урт тул ${maxTermY} жилээр тооцов.`
        : `Хүссэн ${termY} жил нь банкны дээд хугацаа ${maxTermY} жилээс урт тул ${maxTermY} жилээр тооцов.`)
      : (maxTermY == null ? 'Дээд хугацаа баталгаажаагүй тул хүссэн хугацаагаар тооцов.' : '');
    // "5 жил тутам хувьсах" belongs to the official product; the Zary reference is not tied to it.
    const variable = !!b.rateVariable && rateSource !== 'reference';
    const n = usedTermY * 12;
    const monthly = !rate ? null : (rate.monthlyMin != null
      ? { min: monthlyPaymentAtMonthlyRate(financed, rate.monthlyMin, n), max: monthlyPaymentAtMonthlyRate(financed, rate.monthlyMax, n) }
      : { min: monthlyPayment(financed, rate.min, n), max: monthlyPayment(financed, rate.max, n) });
    return { b, status: bankStatus(b), rate, rateSource, tier, tierNote, downPct, variable, downMinPct, downSource, requiredDown, shortfall, loan, capT, capGap, financed, maxTermY, usedTermY, termNote, monthly };
  }
  function downRequirementText(ev) {
    if (ev.requiredDown == null) return 'Доод урьдчилгаа баталгаажаагүй — шаардлага хангасан эсэхийг дүгнэхгүй';
    if (ev.downSource === 'reference') {
      return ev.shortfall > 0
        ? `Жишиг нөхцөлийн ${ev.downMinPct}%-ийн урьдчилгаанд ${fmt(ev.shortfall)} ₮ дутна`
        : `Жишиг нөхцөлийн ${ev.downMinPct}%-ийн урьдчилгаа (${fmt(ev.requiredDown)} ₮) хангагдсан — албан нөхцөл биш`;
    }
    return ev.shortfall > 0
      ? `Шаардлагатай: ${fmt(ev.requiredDown)} ₮ · Дутуу: ${fmt(ev.shortfall)} ₮`
      : `Шаардлагатай: ${fmt(ev.requiredDown)} ₮ · Урьдчилгааны доод шаардлага хангагдсан`;
  }
  function pctText(v) { return (Math.round(v * 100) / 100).toString() + '%'; }
  // The one sentence that says where the rate came from — shown next to the amount in both views.
  function rateSourceText(ev) {
    if (!ev.rate) return '';
    if (ev.rateSource === 'user') return `Таны оруулсан жилийн хүүгээр тооцов (${pctText(ev.rate.min)})` + (ev.variable ? ' · эхний үеийн сарын төлбөр' : '');
    if (ev.rateSource === 'reference') return `Урьдчилсан тооцоо · сарын хүү ${pctText(ev.rate.monthlyMin * 100)}–${pctText(ev.rate.monthlyMax * 100)}`;
    if (ev.rateSource === 'tier') return `${ev.tier.label} шатлалын албан хүү ${pctText(ev.rate.min)}` + (ev.tierNote ? ' · ' + ev.tierNote : '');
    return ev.rate.min === ev.rate.max ? `Албан хүү ${pctText(ev.rate.min)}` : `Албан хүүгийн муж ${pctText(ev.rate.min)}–${pctText(ev.rate.max)}`;
  }

  let currentRate = null;       // null = no rate to compute with — never fabricated
  let currentLoanName = '';     // used in the loan-cap notice sentence + Afford section's detail text
  let currentLoanCap = null;    // сая ₮ — some 6% programs are capped by the program's own limit
  let currentBankIdx = 0;       // index into `banks`, or -1 for the synthetic "Бэлэн мөнгө" tab
  let currentBankDisplayName = '';
  let currentRateSource = null; // 'official' (slider within the published range) | 'tier' | 'user' | null
  // The buyer's own down payment in ₮, typed once. Switching banks never changes it; null
  // until they enter one (then 30% of the price is used as the starting value).
  let userDownT = null;

  // Сайт даяар ганц стандарт орлогын дарамтын (DTI) аюулгүй дээд хязгаар — Afford (Чадварын
  // үнэлгээ, #afford) хэсэг үүнийг ашигладаг. Энэ тооцоолуур өөрөө DTI-г харуулахгүй болсон
  // ч (Zary.mn-ийн жишээ шиг Үнэ→Банк→Төлбөр урсгалыг холихгүйн тулд) SAFE_DTI тогтмол хэвээр
  // — өөр газар зөрчилдсөн 4 тоо байсныг нэгтгэсэн шийдвэр хэвээр хадгалагдана.
  const SAFE_DTI = 40;

  // ===== BANK TABS =====
  function renderBankTabs() {
    const el = document.getElementById('bankTabs');
    if (!el) return;
    el.innerHTML = banks.map((b, i) => `
      <button type="button" class="bank-tab${i === currentBankIdx ? ' active' : ''}" data-idx="${i}" onclick="selectBank(${i}, true)">
        <div class="bank-logo" style="width:24px;height:24px;font-size:10px;background:${b.color};${b.dark ? 'color:#0A1628;' : ''}">${esc(b.short)}</div>
        <span class="bank-tab-text"><span class="bank-tab-name">${esc(b.name)}</span>
        <span class="bank-tab-rate">${esc(bankRateShort(b))} · ${esc(bankCheckedText(b))}</span></span>
      </button>
    `).join('') + `
      <button type="button" class="bank-tab${currentBankIdx === -1 ? ' active' : ''}" data-idx="-1" onclick="selectBank(-1)">
        <div class="bank-logo" style="width:24px;height:24px;font-size:10px;background:#5B6B85;">БМ</div>
        <span class="bank-tab-name">Бэлэн мөнгө</span>
      </button>
    `;
  }

  function renderBankInfoCard(bank) {
    const el = document.getElementById('bankInfoCard');
    if (!el) return;
    if (!bank) {
      el.innerHTML = `
        <div class="bank-info-head">
          <div class="bank-logo" style="background:#5B6B85;">БМ</div>
          <div style="flex:1;min-width:0;"><div class="bank-info-name">Бэлэн мөнгөөр</div><div class="bank-info-product">Зээлгүй шууд худалдан авалт</div></div>
        </div>
      `;
      return;
    }
    const st = bankStatus(bank);
    if (!bank.verified) {
      el.innerHTML = `
        <div class="bank-info-head">
          <div class="bank-logo" style="background:${bank.color};${bank.dark ? 'color:#0A1628;' : ''}">${esc(bank.short)}</div>
          <div style="flex:1;min-width:0;"><div class="bank-info-name">${esc(bank.name)}</div><div class="bank-info-product">${esc(bank.productName)}</div></div>
          <span class="bank-info-unverified">${esc(st.short)}</span>
        </div>
        ${bank.referenceTerms ? `<div class="bank-info-grid bank-info-ref">
          <div><div class="bank-info-item-label">Сарын хүү · жишиг</div><div class="bank-info-item-value">${esc(bank.referenceTerms.monthlyRatePctMin + '–' + bank.referenceTerms.monthlyRatePctMax + '%')}</div></div>
          <div><div class="bank-info-item-label">Урьдчилгаа · жишиг</div><div class="bank-info-item-value">${esc(bank.referenceTerms.downMinPct + '%')}</div></div>
          <div><div class="bank-info-item-label">Хугацаа · жишиг</div><div class="bank-info-item-value">${esc(bank.referenceTerms.maxTermMonths + ' сар хүртэл')}</div></div>
          <div><div class="bank-info-item-label">Албан тариф</div><div class="bank-info-item-value">Баталгаажаагүй</div></div>
        </div>` : ''}
        <div class="bank-info-status">${esc(st.label)}${bank.referenceTerms ? ' ' + esc(bank.referenceTerms.linkNote) : (bank.rateVariable ? ' Хүү нь 5 жил тутам өөрчлөгдөнө.' : '')}</div>
        <a class="bank-info-source" href="${esc(bank.sourceUrl)}" target="_blank" rel="noopener">Банкны албан ёсны хуудас →</a>`;
      return;
    }
    const badge = st.key === 'verified'
      ? `<span class="bank-info-verified">✓ ${esc(st.short)}</span>`
      : `<span class="bank-info-unverified">${esc(st.short)}</span>`;
    const tiers = Array.isArray(bank.rateTiers) && bank.rateTiers.length
      ? `<div style="grid-column:1/-1;"><div class="bank-info-item-label">Хүүгийн шатлал (албан)</div><div class="bank-info-item-value bank-info-tiers">${bank.rateTiers.map(t => `${esc(t.label)}: ${esc(pctText(t.rate))}`).join(' · ')}</div></div>` : '';
    el.innerHTML = `
      <div class="bank-info-head">
        <div class="bank-logo" style="background:${bank.color};${bank.dark ? 'color:#0A1628;' : ''}">${esc(bank.short)}</div>
        <div style="flex:1;min-width:0;"><div class="bank-info-name">${esc(bank.name)}</div><div class="bank-info-product">${esc(bank.productName)} · ${esc(productTypeLabel(bank))}</div></div>
        ${badge}
      </div>
      <div class="bank-info-grid">
        <div><div class="bank-info-item-label">Жилийн хүү</div><div class="bank-info-item-value">${bank.verified ? esc(bank.annualRateText) : 'Тодорхойгүй'}</div></div>
        <div><div class="bank-info-item-label">Урьдчилгаа</div><div class="bank-info-item-value">${esc(bank.downPaymentText)}</div></div>
        <div><div class="bank-info-item-label">Хугацаа</div><div class="bank-info-item-value">${esc(bank.loanTermText)}</div></div>
        <div><div class="bank-info-item-label">Нэмэлт нөхцөл</div><div class="bank-info-item-value" style="font-size:11.5px;font-weight:500;">${esc(bank.feeText)}</div></div>
        ${tiers}
        <div style="grid-column:1/-1;"><div class="bank-info-item-label">Холбоо барих утас</div><div class="bank-info-item-value">${bank.phone ? esc(bank.phone) : 'Тодорхойгүй'}</div></div>
      </div>
      <div class="bank-info-status">${esc(st.label)}${bank.rateVariable ? ' · Бүтээгдэхүүний нэрээр хүү нь 5 жил тутам хувьсах.' : ''}</div>
      <a class="bank-info-source" href="${esc(bank.sourceUrl)}" target="_blank" rel="noopener">Банкны албан ёсны хуудас →</a>
    `;
  }

  // Manual-rate field for a product whose official rate could not be confirmed. Built once per
  // bank selection (not on every keystroke) so typing never loses focus.
  function manualRateFieldHtml(b, idx, id) {
    const v = getUserRate(b);
    return `<label class="manual-rate">
      <span class="manual-rate-label">${b.referenceTerms ? 'Нэмэлт сонголт: ' : ''}${esc(b.name)}наас танд санал болгосон <strong>ЖИЛИЙН</strong> хүү (% / жил)</span>
      <span class="manual-rate-input-wrap"><input type="text" inputmode="decimal" id="${id}" class="form-input manual-rate-input" value="${v != null ? esc(String(v)) : ''}" placeholder="жнь 20.4" aria-label="${esc(b.name)}: банкнаас авсан жилийн хүү, жилийн хувиар" oninput="setUserRate(${idx}, this.value)"><span class="manual-rate-suffix">% / жил</span></span>
      <span class="manual-rate-help">Зөвхөн ${esc(b.name)}-ны энэ бүтээгдэхүүнд, зөвхөн энэ хуудсанд хэрэглэнэ. Албан мэдээлэл биш.</span>
    </label>`;
  }

  function selectBank(idx, fromUser) {
    currentBankIdx = idx;
    document.querySelectorAll('.bank-tab').forEach(t => t.classList.toggle('active', parseInt(t.dataset.idx, 10) === idx));

    const rateRow = document.getElementById('rateRow');
    const rateSlider = document.getElementById('rateSlider');
    const rateUnverifiedNotice = document.getElementById('rateUnverifiedNotice');

    if (idx === -1) {
      const heroEntryCash = document.getElementById('heroRateEntry');
      if (heroEntryCash) heroEntryCash.innerHTML = '';
      currentRate = 0;
      currentRateSource = null;
      currentLoanName = 'Бэлэн мөнгөөр';
      currentLoanCap = null;
      currentBankDisplayName = 'Бэлэн мөнгө';
      renderBankInfoCard(null);
      calculate();
      return;
    }

    const bank = banks[idx];
    const rateRange = parseBankRateRange(bank);
    currentBankDisplayName = bank.name;
    currentLoanName = bank.name + ' — ' + bank.productName;
    currentLoanCap = bank.cap || null;

    if (rateRange) {
      currentRate = rateRange.min;
      rateRow.style.display = '';
      rateUnverifiedNotice.style.display = 'none';
      rateUnverifiedNotice.innerHTML = '';
      rateSlider.min = rateRange.min;
      rateSlider.max = rateRange.max;
      rateSlider.value = rateRange.min;
      rateSlider.disabled = rateRange.min === rateRange.max;
      document.getElementById('rateMinMark').textContent = rateRange.min + '%';
      document.getElementById('rateMaxMark').textContent = rateRange.max + '%';
    } else {
      currentRate = null;
      rateRow.style.display = 'none';
      rateUnverifiedNotice.style.display = 'none';
      rateUnverifiedNotice.innerHTML = '';
    }
    // Rate entry sits directly under the monthly payment, where its result appears.
    const heroEntry = document.getElementById('heroRateEntry');
    if (heroEntry) heroEntry.innerHTML = rateRange ? '' : manualRateFieldHtml(bank, idx, 'manualRateInput');

    // The buyer's down payment and desired term are THEIR inputs — a bank switch never
    // rewrites them. Bank limits are shown as notices in calculate() instead.
    renderBankInfoCard(bank);
    calculate();
    if (fromUser && !rateRange && window.matchMedia && window.matchMedia('(max-width: 900px)').matches) {
      const f = document.getElementById('manualRateInput');
      if (f) f.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // ===== PROPERTY PRICE — ₮-denominated input kept in sync with the сая-₮ range slider.
  // The slider (#priceSlider) stays the single source of truth so Listing Detail's
  // ldOpenFullCalc(price) keeps working unmodified — it only ever sets the slider's value
  // and calls calculate(). =====
  function syncPriceInputFromSlider(priceM) {
    const input = document.getElementById('priceInput');
    if (input && document.activeElement !== input) input.value = fmt(priceM * 1000000);
  }
  function handlePriceInputChange() {
    const input = document.getElementById('priceInput');
    const raw = parseInt(String(input.value).replace(/[^\d]/g, ''), 10) || 0;
    const priceM = Math.max(80, Math.min(2000, Math.round(raw / 1000000)));
    document.getElementById('priceSlider').value = priceM;
    calculate();
  }
  // Down payment: typed in ₮ (#downInput) or dragged as % of the price (#downSlider).
  function handleDownInputChange() {
    const raw = parseInt(String(document.getElementById('downInput').value).replace(/[^\d]/g, ''), 10);
    userDownT = Number.isFinite(raw) ? raw : 0;
    calculate();
  }
  function handleDownSliderChange() {
    const priceT = parseInt(document.getElementById('priceSlider').value, 10) * 1000000;
    userDownT = Math.round(priceT * parseInt(document.getElementById('downSlider').value, 10) / 100);
    calculate();
  }
  function currentDownT(priceT) {
    const d = userDownT == null ? Math.round(priceT * 0.3) : userDownT;
    return Math.max(0, Math.min(d, priceT));
  }

  function setRowVisible(id, on) { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; }

  function calculate() {
    const price = parseInt(document.getElementById('priceSlider').value); // сая ₮
    const priceT = price * 1000000;
    syncPriceInputFromSlider(price);

    const cash = currentBankIdx === -1;
    const section = document.getElementById('calc');
    if (section) section.classList.toggle('calc-cash-mode', cash);
    document.getElementById('monthlyBankName').textContent = currentBankDisplayName;
    const heroLabel = document.getElementById('monthlyHeroLabel');
    const rateNote = document.getElementById('monthlyRateNote');
    const explainEl = document.getElementById('calcExplain');

    // ---- Бэлэн мөнгө: no loan at all — only the amount paid up front is shown; the loan
    // inputs, schedule and early-payoff simulator are hidden by .calc-cash-mode (CSS).
    if (cash) {
      if (heroLabel) heroLabel.textContent = 'Шууд төлөх дүн';
      if (rateNote) rateNote.textContent = '';
      document.getElementById('monthlyAmt').textContent = fmt(priceT) + ' ₮';
      explainEl.innerHTML = `<div class="calc-explain-step"><span class="calc-explain-num">1</span><span><strong>${fmt(priceT)}₮</strong> үнэтэй байрыг бэлэн мөнгөөр, зээлгүйгээр худалдан авна. Зээл, хүү, сарын төлбөр байхгүй.</span></div>`;
      clearEarlyPayoff('Бэлэн мөнгөөр авахад зээл, хүү байхгүй тул хэмнэх хүү ч байхгүй.', '0 ₮', '0 сар');
      if (_bankCompareOpen) renderBankCompare();
      return;
    }

    const downT = currentDownT(priceT);
    const downPct = priceT ? Math.round(downT / priceT * 100) : 0;
    const termWanted = parseInt(document.getElementById('termSlider').value);
    const downInput = document.getElementById('downInput');
    if (downInput && document.activeElement !== downInput) downInput.value = fmt(downT);
    const downSlider = document.getElementById('downSlider');
    if (downSlider && document.activeElement !== downSlider) downSlider.value = Math.min(90, downPct);
    document.getElementById('downVal').textContent = downPct + '% · ' + fmt(downT) + '₮';
    document.getElementById('termVal').textContent = (termWanted * 12) + ' сар (' + termWanted + ' жил)';

    const bank = banks[currentBankIdx];
    if (!bank) {
      // banks.json not loaded yet (init.js calls calculate() before loadBanks() resolves) or
      // failed to load — nothing to compute against, and never an invented rate.
      document.getElementById('monthlyAmt').textContent = '—';
      document.getElementById('breakdownWrap').style.display = 'none';
      document.getElementById('summaryRows').style.display = 'none';
      if (rateNote) rateNote.textContent = '';
      explainEl.innerHTML = '';
      return;
    }
    // A rate typed in a comparison card shows up in the detail field too (same product, same value).
    const mri = document.getElementById('manualRateInput');
    if (mri && document.activeElement !== mri) { const u = getUserRate(bank); mri.value = u != null ? String(u) : ''; }
    const ev = evaluateProduct(bank, priceT, downT, termWanted);
    const term = ev.usedTermY;
    const loanAmt = ev.financed / 1000000; // сая ₮
    const capShortfall = ev.capGap / 1000000;
    const neededLoan = ev.loan / 1000000;

    // Effective rate: official range → the slider position; tier / buyer's own → fixed.
    currentRateSource = ev.rateSource;
    if (ev.rateSource === 'tier' || ev.rateSource === 'user' || ev.rateSource === 'reference') currentRate = ev.rate.min;
    else if (ev.rateSource !== 'official') currentRate = null;
    if (ev.rateSource === 'tier') {
      const rs = document.getElementById('rateSlider');
      rs.min = ev.rate.min; rs.max = ev.rate.min; rs.value = ev.rate.min; rs.disabled = true;
      document.getElementById('rateMinMark').textContent = ev.tier.label;
      document.getElementById('rateMaxMark').textContent = pctText(ev.rate.min);
    }

    const downReq = document.getElementById('downReqNotice');
    if (downReq) {
      downReq.textContent = downRequirementText(ev);
      downReq.className = 'calc-req-notice ' + (ev.requiredDown == null ? 'is-unknown' : ev.shortfall > 0 ? 'is-short' : 'is-ok');
    }
    const termNotice = document.getElementById('termLimitNotice');
    if (termNotice) { termNotice.textContent = ev.termNote; termNotice.style.display = ev.termNote ? '' : 'none'; }

    const capNotice = document.getElementById('loanCapNotice');
    if (capNotice) {
      if (capShortfall > 0) {
        document.getElementById('loanCapNoticeText').textContent =
          `Танд ${fmt(neededLoan)} сая ₮ санхүүжилт хэрэгтэй, гэвч "${currentLoanName}" дээд тал нь ${fmt(currentLoanCap)} сая ₮ хүртэл олгодог тул үлдэгдэл ~${fmt(capShortfall)} сая ₮-ийг өөр эх үүсвэрээс (бэлэн мөнгө/нэмэлт зээл) бүрдүүлэх шаардлагатай.`;
        capNotice.style.display = 'flex';
      } else {
        capNotice.style.display = 'none';
      }
    }

    const breakdownWrap = document.getElementById('breakdownWrap');
    const summaryRows = document.getElementById('summaryRows');
    if (_bankCompareOpen) renderBankCompare();

    if (currentRate === null) {
      // No official rate and the buyer has not typed one — never fabricate a payment.
      if (heroLabel) heroLabel.textContent = 'Сарын төлбөр';
      if (rateNote) { rateNote.textContent = 'Доорх талбарт хүүгээ оруулбал сарын төлбөр энд гарна.'; rateNote.className = 'monthly-rate-note'; }
      clearEarlyPayoff('Хүү оруулаагүй тул хугацаанаас өмнө төлөх хэмнэлтийг тооцохгүй.', '—', '—');
      document.getElementById('monthlyAmt').textContent = '—';
      breakdownWrap.style.display = 'none';
      summaryRows.style.display = 'none';
      explainEl.innerHTML = '';
      return;
    }

    if (ev.rateSource === 'reference') {
      if (heroLabel) heroLabel.textContent = 'Сарын төлбөр (урьдчилсан)';
      document.getElementById('monthlyAmt').textContent = `${fmt(ev.monthly.min)} – ${fmt(ev.monthly.max)} ₮`;
      if (rateNote) { rateNote.textContent = rateSourceText(ev); rateNote.className = 'monthly-rate-note is-reference'; }
      document.getElementById('loanAmt').textContent = fmt(ev.financed) + '₮';
      setRowVisible('totalInterestRow', false);
      setRowVisible('totalPayRow', false);
      breakdownWrap.style.display = 'none';
      summaryRows.style.display = '';
      explainEl.innerHTML = `<div class="calc-explain-step"><span class="calc-explain-num">1</span><span><strong>${fmt(ev.financed)}₮</strong>-г ${ev.usedTermY * 12} сараар, сарын ${pctText(ev.rate.monthlyMin * 100)}–${pctText(ev.rate.monthlyMax * 100)} хүүгээр тооцсон урьдчилсан муж. Албан тариф биш; банкнаас бодит нөхцөлөө лавлана уу.</span></div>`;
      clearEarlyPayoff('Урьдчилсан тооцоо тул хугацаанаас өмнө төлөх хэмнэлтийг тооцохгүй.', '—', '—');
      return;
    }

    const rateText = pctText(currentRate);
    document.getElementById('rateVal').textContent = rateText;

    const monthlyRate = currentRate / 100 / 12;
    const months = term * 12;
    const monthly = monthlyPayment(loanAmt * 1000000, currentRate, months);
    const totalPay = monthly * months;
    const totalInterest = totalPay - loanAmt * 1000000;
    // A rate that changes later (e.g. "5 жил тутам хувьсах") makes every whole-term figure a guess.
    const firstPeriodOnly = ev.variable;

    if (heroLabel) heroLabel.textContent = firstPeriodOnly ? 'Оруулсан хүүгээр тооцсон эхний үеийн сарын төлбөр' : 'Сарын төлбөр';
    document.getElementById('monthlyAmt').textContent = fmt(monthly) + ' ₮';
    if (rateNote) {
      const t = ev.rateSource === 'official' ? `Албан хүү ${rateText}` : rateSourceText(ev);
      rateNote.textContent = t;
      rateNote.className = 'monthly-rate-note' + (ev.rateSource === 'user' ? ' is-user' : '');
    }
    document.getElementById('loanAmt').textContent = fmt(loanAmt * 1000000) + '₮';
    setRowVisible('totalInterestRow', !firstPeriodOnly);
    setRowVisible('totalPayRow', !firstPeriodOnly);
    breakdownWrap.style.display = firstPeriodOnly ? 'none' : '';
    summaryRows.style.display = '';
    document.getElementById('totalInterest').textContent = fmt(totalInterest) + '₮';
    document.getElementById('totalPay').textContent = fmt(totalPay) + '₮';

    const principalPct = totalPay > 0 ? (loanAmt * 1000000 / totalPay) * 100 : 100;
    document.getElementById('breakdownPrincipal').style.width = principalPct + '%';
    document.getElementById('breakdownInterest').style.width = (100 - principalPct) + '%';

    // Auto-generated from the same values just computed above — never a second, separately
    // hand-written copy of the numbers that could drift out of sync with them.
    explainEl.innerHTML = `
      <div class="calc-explain-step"><span class="calc-explain-num">1</span><span><strong>${fmt(priceT)}₮</strong>-ийн <strong>${downPct}%</strong> буюу <strong>${fmt(downT)}₮</strong> урьдчилгаа төлж, үлдсэн <strong>${fmt(loanAmt * 1000000)}₮</strong>-г <strong>${rateText}</strong> хүүтэй зээлнэ${ev.rateSource === 'user' ? ' (<strong>таны оруулсан хүү</strong>)' : ''}.</span></div>
      ${firstPeriodOnly
        ? `<div class="calc-explain-step"><span class="calc-explain-num">2</span><span>Эхний үед сар бүр <strong>${fmt(monthly)} ₮</strong>. Хүү нь цаашид өөрчлөгдөх бүтээгдэхүүн тул нийт хугацааны хүү, эрт хаалтын хэмнэлтийг тооцохгүй.</span></div>`
        : `<div class="calc-explain-step"><span class="calc-explain-num">2</span><span>Сар бүр <strong>${fmt(monthly)} ₮</strong> төлж, <strong>${term} жил</strong> үргэлжилнэ. Нийт <strong>${fmt(totalPay)}₮</strong> төлөхөөс <strong>${fmt(totalInterest)}₮</strong> нь хүү.</span></div>`}
      ${ev.shortfall > 0 ? `<div class="calc-explain-step"><span class="calc-explain-num">!</span><span>Банкны доод урьдчилгаанд <strong>${fmt(ev.shortfall)}₮</strong> дутуу тул энэ нөхцөлөөр зээл олгогдохгүй байж болно. Тооцоо нь зөвхөн мэдээллийн зорилготой.</span></div>` : ''}
    `;

    if (firstPeriodOnly) {
      clearEarlyPayoff('Хүү нь цаашид өөрчлөгдөх тул хугацаанаас өмнө төлөх хэмнэлтийг баталгаатай тооцох боломжгүй.', '—', '—');
      return;
    }
    const earlyEl = document.querySelector('.early-payoff');
    if (earlyEl) { earlyEl.style.opacity = '1'; earlyEl.style.pointerEvents = 'auto'; }
    calculateEarlyPayoff(loanAmt * 1000000, monthlyRate, monthly, months);
  }

  // ===== BANK COMPARISON — every registered product against the same buyer inputs =====
  let _bankCompareOpen = false;
  function toggleBankCompare(force) {
    _bankCompareOpen = force == null ? !_bankCompareOpen : !!force;
    const btn = document.getElementById('bankCompareBtn');
    if (btn) { btn.setAttribute('aria-expanded', String(_bankCompareOpen)); btn.textContent = _bankCompareOpen ? 'Банкны харьцуулалтыг хаах' : 'Банкны харьцуулалт'; }
    const el = document.getElementById('bankCompare');
    if (el) el.hidden = !_bankCompareOpen;
    if (_bankCompareOpen) renderBankCompare();
  }
  function openBankCompare() {
    showPage('calc');
    setTimeout(() => { toggleBankCompare(true); document.getElementById('bankCompare')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
  }
  function renderBankCompare() {
    const el = document.getElementById('bankCompare');
    if (!el) return;
    // Keep the caret in a rate field the buyer is typing in while the cards re-render.
    const active = document.activeElement && el.contains(document.activeElement) ? { id: document.activeElement.id, pos: document.activeElement.selectionStart } : null;
    const priceT = parseInt(document.getElementById('priceSlider').value, 10) * 1000000;
    const downT = currentDownT(priceT);
    const termY = parseInt(document.getElementById('termSlider').value, 10);
    if (!banks.length) { el.innerHTML = '<p class="muted-note">Банкны мэдээлэл ачаалж чадсангүй.</p>'; return; }
    const pay = (ev) => {
      if (!ev.monthly) return `<span class="bc-empty">—</span><span class="bc-why">${esc(ev.status.label)}</span>`;
      const amount = ev.monthly.min === ev.monthly.max
        ? `<strong class="bc-amount">${fmt(ev.monthly.min)} ₮</strong>`
        : `<strong class="bc-amount">${fmt(ev.monthly.min)} – ${fmt(ev.monthly.max)} ₮</strong>`;
      return amount + `<span class="bc-why ${ev.rateSource === 'user' ? 'bc-user-rate' : ''}">${esc(rateSourceText(ev))}</span>`;
    };
    el.innerHTML = `
      <div class="bc-head">
        <div><strong>Таны оруулсан:</strong> байр ${fmt(priceT)} ₮ · урьдчилгаа ${fmt(downT)} ₮ · хүсэж буй зээл ${fmt(Math.max(0, priceT - downT))} ₮ · ${termY} жил</div>
        <div class="muted-note">Банкны албан ёсны хуудсанд нийтлэгдсэн нөхцөлөөр хийсэн ойролцоо тооцоо. Урьдчилгааны шаардлага хангагдсан нь зээл батлагдсан гэсэн үг биш — шийдвэрийг банк гаргана. Мэдээлэл автоматаар шинэчлэгддэггүй; огноо нь гараар шалгасан өдөр.</div>
      </div>
      <div class="bc-list">${banks.map((b, i) => {
        const ev = evaluateProduct(b, priceT, downT, termY);
        const needsUserRate = !parseBankRateRange(b);
        return `<div class="bc-card bc-${ev.status.key}" data-bank="${esc(b.name)}">
          <div class="bc-title"><span class="bank-logo" style="width:28px;height:28px;font-size:10px;background:${b.color};${b.dark ? 'color:#0A1628;' : ''}">${esc(b.short)}</span>
            <div><div class="bc-bank">${esc(b.name)}</div><div class="bc-product">${esc(b.productName)}</div><div class="bc-type${b.productType ? '' : ' is-unverified'}">${esc(productTypeLabel(b))}</div>${productTypeSourceNote(b) ? `<div class="bc-why">${b.productTypeSource ? `<a href="${esc(b.productTypeSource)}" target="_blank" rel="noopener">${esc(productTypeSourceNote(b))}</a>` : esc(productTypeSourceNote(b))}</div>` : ''}</div></div>
          <dl class="bc-rows">
            <div><dt>Урьдчилгаа</dt><dd class="${ev.requiredDown == null ? '' : ev.shortfall > 0 ? 'neg' : 'pos'}">${esc(downRequirementText(ev))}<span class="bc-why">${esc(b.downPaymentText)}</span></dd></div>
            <div><dt>Жилийн хүү</dt><dd>${b.verified ? esc(b.annualRateText) : (b.referenceTerms ? `Албан тариф баталгаажаагүй<span class="bc-why">Жишиг сарын ${esc(b.referenceTerms.monthlyRatePctMin + '–' + b.referenceTerms.monthlyRatePctMax)}% · урьдчилгаа ${esc(b.referenceTerms.downMinPct)}% · ${esc(b.referenceTerms.maxTermMonths)} сар хүртэл</span>` : 'Албан хүү тодорхойгүй')}</dd></div>
            <div><dt>${ev.variable ? 'Эхний үеийн сарын төлбөр' : 'Сарын төлбөр'} (${ev.usedTermY} жил)</dt><dd>${pay(ev)}${ev.termNote ? `<span class="bc-why">${esc(ev.termNote)}</span>` : ''}${ev.capGap ? `<span class="bc-why">Хөтөлбөрийн дээд хэмжээ ${fmt(ev.capT)} ₮ — ${fmt(ev.capGap)} ₮-г өөр эх үүсвэрээс.</span>` : ''}${needsUserRate ? manualRateFieldHtml(b, i, 'bcRate_' + i) : ''}</dd></div>
            <div><dt>Шимтгэл</dt><dd>${esc(b.feeText)}</dd></div>
            <div><dt>Эх сурвалж</dt><dd><a href="${esc(b.sourceUrl)}" target="_blank" rel="noopener">Албан ёсны хуудас →</a><span class="bc-why">${esc(ev.status.label)}</span></dd></div>
          </dl>
          <button type="button" class="btn btn-ghost bc-pick" onclick="selectBank(${i}); document.getElementById('bankInfoCard').scrollIntoView({behavior:'smooth', block:'center'});">Дэлгэрэнгүй тооцоолох</button>
        </div>`;
      }).join('')}</div>`;
    if (active && active.id) {
      const again = document.getElementById(active.id);
      if (again) { again.focus(); try { again.setSelectionRange(active.pos, active.pos); } catch (e) {} }
    }
  }

  // No loan (cash) or no verified rate: the previous bank's savings must not stay on screen.
  function clearEarlyPayoff(reason, interestText, timeText) {
    document.getElementById('savedInterest').textContent = interestText;
    document.getElementById('savedTime').textContent = timeText;
    document.getElementById('earlySummary').textContent = reason;
    const earlyEl = document.querySelector('.early-payoff');
    if (earlyEl) { earlyEl.style.opacity = '0.4'; earlyEl.style.pointerEvents = 'none'; }
  }

  // ===== EARLY PAYOFF SIMULATOR (unchanged) =====
  function calculateEarlyPayoff(principal, monthlyRate, baseMonthly, baseMonths) {
    const extraK = parseInt(document.getElementById('extraSlider').value); // in thousands
    const extra = extraK * 1000;

    document.getElementById('extraVal').textContent = extra === 0 ? '0 ₮' : '+ ' + fmt(extra) + ' ₮';

    if (extra === 0) {
      document.getElementById('savedInterest').textContent = '0 ₮';
      document.getElementById('savedTime').textContent = '0 сар';
      document.getElementById('earlySummary').innerHTML = 'Сар бүр илүү дүн төлвөл хэдий хэмжээний хүү хэмнэх, хэдэн жилээр зээлийн хугацаа богиносохыг харуулна. <strong>Slider-ийг хөдөлгөж туршаарай!</strong>';
      return;
    }

    // Simulate amortization with extra payments
    const newMonthly = baseMonthly + extra;
    let balance = principal;
    let months = 0;
    let totalInterestPaid = 0;
    const maxMonths = baseMonths * 2; // safety limit

    while (balance > 0 && months < maxMonths) {
      const interestThisMonth = balance * monthlyRate;
      const principalThisMonth = newMonthly - interestThisMonth;

      if (principalThisMonth <= 0) break; // safety

      totalInterestPaid += interestThisMonth;

      if (balance <= principalThisMonth) {
        // Last payment
        totalInterestPaid -= interestThisMonth;
        const finalInterest = balance * monthlyRate;
        totalInterestPaid += finalInterest;
        months += 1;
        balance = 0;
      } else {
        balance -= principalThisMonth;
        months += 1;
      }
    }

    const baseTotalInterest = (baseMonthly * baseMonths) - principal;
    const savedInterest = baseTotalInterest - totalInterestPaid;
    const savedMonths = baseMonths - months;

    const savedYears = Math.floor(savedMonths / 12);
    const savedMonthsRemainder = savedMonths % 12;
    const newYears = Math.floor(months / 12);
    const newMonthsRemainder = months % 12;

    const formatTime = (y, m) => {
      if (y === 0 && m === 0) return '0 сар';
      if (y === 0) return m + ' сар';
      if (m === 0) return y + ' жил';
      return y + ' жил ' + m + ' сар';
    };

    document.getElementById('savedInterest').textContent = (savedInterest / 1000000).toFixed(1) + ' сая ₮';
    document.getElementById('savedTime').textContent = formatTime(savedYears, savedMonthsRemainder);

    document.getElementById('earlySummary').innerHTML = `
      Сар бүр <strong>${fmt(extra)} ₮</strong> илүү төлвөл, та зээлээсээ
      <strong style="color:var(--accent);">${formatTime(newYears, newMonthsRemainder)}-нд</strong> бүрэн салах ба нийт
      <strong style="color:var(--accent);">${(savedInterest / 1000000).toFixed(1)} сая ₮</strong> хүү хэмнэнэ.
      <br><span style="font-size:12px; color:rgba(255,255,255,0.6); display:inline-block; margin-top:6px;">
      ${baseMonths} сар → ${months} сар (${formatTime(savedYears, savedMonthsRemainder)} богиносно)
      </span>
    `;
  }

  // ===== AFFORDABILITY (unchanged section, #afford — not part of this redesign) =====
  function calculateAfford() {
    const income = parseInt(document.getElementById('affIncome').value) || 0;
    const down = parseInt(document.getElementById('affDown').value) || 0;
    const history = document.getElementById('affHistory').value;
    const otherDebt = parseInt(document.getElementById('affOther').value) || 0;

    // Same site-wide safe DTI threshold as calculate() above, minus other debts
    const maxMonthly = (income * SAFE_DTI / 100) - otherDebt;

    // Adjust for credit history
    const historyMult = history === 'A' ? 1.0 : history === 'B' ? 0.9 : history === 'C' ? 0.75 : 0.6;
    const adjMonthly = maxMonthly * historyMult;

    // Uses the same loan rate currently selected in the calculator above, falling back to the
    // market-average rate only when the selected bank's own rate is unverified (currentRate
    // null) — a bank tab with no verified rate shouldn't silently zero out this section's
    // math (null/100/12 would otherwise coerce to a 0%-rate/cash-like result here).
    const rate = (currentRate === null) ? 17.5 : currentRate;
    const r = rate / 100 / 12;
    const n = 240;
    const maxLoan = r === 0 ? adjMonthly * n : adjMonthly * (Math.pow(1 + r, n) - 1) / (r * Math.pow(1 + r, n));

    const maxPriceLow = (maxLoan + down) / 1000000;
    const maxPriceHigh = maxPriceLow * 1.12;

    document.getElementById('affResultAmt').textContent = `${Math.round(maxPriceLow)} — ${Math.round(maxPriceHigh)} сая ₮`;
    const affDetailEl = document.getElementById('affResultDetail');
    if (affDetailEl) affDetailEl.textContent = `${rate}% хүү (${currentLoanName}, дээрх тооцоолуурын сонголт), 20 жилийн хугацаатай. Орлогын ${SAFE_DTI}% хүртэл сар бүрийн төлбөр гэж тооцов.`;
    document.getElementById('affMaxLoan').textContent = `${Math.round(maxLoan / 1000000)} сая ₮`;
    document.getElementById('affMonthly').textContent = `${(adjMonthly / 1000000).toFixed(2)} сая ₮`;
    document.getElementById('affDownDisp').textContent = `${Math.round(down / 1000000)} сая ₮`;

    let risk, riskColor, advice;
    const downPct = (down / (maxPriceLow * 1000000)) * 100;
    if (downPct >= 30 && history === 'A') { risk = 'Бага'; riskColor = 'var(--accent)'; }
    else if (downPct >= 20) { risk = 'Дунд'; riskColor = 'var(--warning)'; }
    else { risk = 'Өндөр'; riskColor = 'var(--danger)'; }
    document.getElementById('affRisk').textContent = risk;
    document.getElementById('affRisk').style.color = riskColor;

    if (maxPriceLow >= 400) advice = `Таны нөхцөл хангалттай сайн! ${Math.round(maxPriceLow)}-${Math.round(maxPriceHigh)} сая ₮ үнийн хязгаарт тохирох заруудыг Listings хэсгээс үнэ, талбай, байршлаар шүүж үзээрэй.`;
    else if (maxPriceLow >= 200) advice = `Сайн сонголтууд бий. ${Math.round(maxPriceLow)} сая ₮-н орчмын байрыг Listings хэсгээс хайж үзээрэй.`;
    else if (maxPriceLow >= 100) advice = `Эхэлж буй хүний хувьд сайн боломж. Байршлын сонголтыг тухайн үеийн бодит зарын үнэ, дэд бүтэц, замын нөхцөлтэй харьцуулж сонгоорой.`;
    else advice = `Илүү их урьдчилгаа төлбөр, эсвэл хадгаламжтай болсны дараа хайх нь зүйтэй.`;
    document.getElementById('affAdvice').textContent = advice;

    showToast('Үнэлгээ амжилттай хийгдлээ', 'success');
  }

  // ===== INIT + EVENT LISTENERS =====
  renderBankTabs();
  loadBanks();

  const priceInputEl = document.getElementById('priceInput');
  if (priceInputEl) priceInputEl.addEventListener('input', handlePriceInputChange);

  ['priceSlider', 'termSlider', 'extraSlider'].forEach(id => {
    document.getElementById(id).addEventListener('input', calculate);
  });
  document.getElementById('downSlider').addEventListener('input', handleDownSliderChange);
  const downInputEl = document.getElementById('downInput');
  if (downInputEl) downInputEl.addEventListener('input', handleDownInputChange);
  // Re-format to 60,000,000 once the buyer leaves the field (not while typing).
  if (downInputEl) downInputEl.addEventListener('blur', calculate);
  document.getElementById('rateSlider').addEventListener('input', () => {
    currentRate = parseFloat(document.getElementById('rateSlider').value);
    calculate();
  });

  // Two independent .filter-pill[data-cat] surfaces exist on the Listings page now (the
  // top category tabs and the sidebar's "Үл хөдлөхийн төрөл" list) — sync every element
  // sharing the clicked data-cat, not just the one actually clicked, the same pattern
  // already used everywhere else this state is set (home.js, search.js, saved-searches.js).
  document.querySelectorAll('.filter-pill[data-cat]').forEach(t => {
    t.addEventListener('click', () => {
      currentCat = t.dataset.cat;
      document.querySelectorAll('.filter-pill[data-cat]').forEach(x => x.classList.toggle('active', x.dataset.cat === currentCat));
      applyListingFilter();
    });
  });

  // The old hero's quick-filter chips (instant-apply, one navigate-to-Listings per
  // click) were replaced by the new home search bar's chip row (index.html) — those
  // now just mark themselves active/inactive and only take effect once "Хайх" is
  // pressed, via performSearch() in search.js.

  // ESC to close modal
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeModal();
  });
