
  // ===== UTILITIES =====
  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }

  // Listing cards render ~300px wide, so Unsplash demo photos are requested at 480px instead
  // of the 800px originals (≈3× fewer bytes). Any other URL (Firebase Storage) is unchanged.
  function cardThumbUrl(url) {
    const u = String(url || '');
    return /^https:\/\/images\.unsplash\.com\//.test(u) ? u.replace(/([?&])w=\d+/, '$1w=480').replace(/([?&])q=\d+/, '$1q=70') : u;
  }

  // Result-count label for list headers ("12 зар олдлоо"). Never shows a bare "0" — an empty
  // result reads as a sentence instead, so a visitor never lands on "0 зар олдлоо".
  function setResultCountLabel(labelId, n, noun, emptyText) {
    const el = document.getElementById(labelId);
    if (!el) return;
    el.innerHTML = n > 0 ? `<strong>${fmt(n)}</strong> ${noun} олдлоо` : esc(emptyText || 'Тохирох ' + noun + ' олдсонгүй');
  }
  // Strips everything but digits and keeps the last 8 (Mongolian mobile numbers are 8
  // digits; this lets "+976 8811-2233", "88112233" and "976-88112233" all compare equal.
  function normalizePhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.slice(-8);
  }

  // ===== VIDEO / 360° TOUR EMBED SAFETY =====
  // Only http(s) URLs are ever embedded, and video specifically only from YouTube/Vimeo
  // (converted to their real embed URL) — never a raw user-supplied src otherwise.
  function safeEmbedUrl(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      return u.href;
    } catch (e) { return null; }
  }
  function videoEmbedUrl(url) {
    try {
      const u = new URL(url);
      if (u.hostname.includes('youtu.be') || u.hostname.includes('youtube.com')) {
        let id = null;
        if (u.hostname.includes('youtu.be')) id = u.pathname.slice(1);
        else if (u.pathname === '/watch') id = u.searchParams.get('v');
        else if (u.pathname.startsWith('/embed/')) id = u.pathname.split('/embed/')[1];
        else if (u.pathname.startsWith('/shorts/')) id = u.pathname.split('/shorts/')[1];
        return id ? `https://www.youtube.com/embed/${id}` : null;
      }
      if (u.hostname.includes('vimeo.com')) {
        const seg = u.pathname.split('/').filter(Boolean)[0];
        return seg && /^\d+$/.test(seg) ? `https://player.vimeo.com/video/${seg}` : null;
      }
      return null;
    } catch (e) { return null; }
  }
  // Great-circle distance between two lat/lng points, in kilometers (Haversine formula).
  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  // Always computed live from current price/area (never a stale stored snapshot), so it
  // stays correct even for listings loaded from Firestore without a pre-computed field,
  // and updates automatically the instant price or area changes.
  function pricePerSqmText(l) {
    if (!l || l.cat === 'rent' || typeof l.price !== 'number' || !l.area) return '';
    const perSqm = (l.price * 1000000) / l.area;
    if (!isFinite(perSqm) || perSqm <= 0) return '';
    return fmt(perSqm) + ' ₮/м²';
  }
  function fmtPrice(p) {
    if (p >= 1000) return (p/1000).toFixed(1) + ' тэрбум ₮';
    return p + ' сая ₮';
  }

  // Real "posted X ago" for a listing card. _createdAtMs is a genuine Firestore
  // createdAt timestamp when present (0 otherwise). _bumpedAt is only trusted as a real
  // timestamp above REAL_MS_THRESHOLD — below that it's just the listing's own small
  // numeric id (the loaders' `d.bumpedAt || numId` fallback), not a real date. Demo
  // listings never carry either field, so this returns '' for them rather than a
  // guessed date — the caller omits the line entirely when it gets ''.
  function listingTimeAgo(l) {
    const REAL_MS_THRESHOLD = 1000000000000; // ~Sept 2001; rules out id-sized fallback values
    const ms = (l._bumpedAt > REAL_MS_THRESHOLD) ? l._bumpedAt : (l._createdAtMs || 0);
    if (!ms) return '';
    const diffMin = Math.floor((Date.now() - ms) / 60000);
    if (diffMin < 1) return 'Дөнгөж сая';
    if (diffMin < 60) return diffMin + ' минутын өмнө';
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + ' цагийн өмнө';
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1) return 'Өчигдөр';
    if (diffDay < 30) return diffDay + ' хоногийн өмнө';
    return new Date(ms).toLocaleDateString('mn-MN');
  }

  // A DISTRICT_MARKET_AVG (сая ₮/м² by district) lookup used to live here — invented
  // numbers with no real source, used by both Property Score and the add-listing price
  // suggestion. Removed. Both features now rely solely on computeValuation()'s real
  // comparable-sales analysis below, and openly report "insufficient data" instead of
  // falling back to a guessed average when there aren't enough real comparables yet.

  // ===== PROPERTY VALUATION (real comparable-sales analysis, not a hardcoded lookup) =====
  // This used to just read l.tag.type — which every user-submitted listing sets to 'new'
  // and never 'below'/'above', so the "verdict" was silently meaningless for every real
  // listing on the platform and only ever worked for hand-authored demo data. It now
  // finds actual comparable listings from the live `listings` array and computes a real
  // median ₮/м², narrowing the comparison as far as it can (same хотхон, then district +
  // similar size, then district, then city-wide) and openly reporting how many
  // comparables it found and how that narrowing affected confidence. If there simply
  // isn't enough real data to compare against, it says so instead of guessing.
  // Compares the listing against its complex's 1 м² average computed SERVER-SIDE by the
  // daily Cloud Function (complexStats/{complexId}, loaded by js/complexes.js). The browser
  // no longer aggregates listing prices itself — that old client-side median mixed demo
  // listings into a "market" figure. No server average (or one built on fewer than
  // MIN_LISTINGS unique listings) → "insufficient data", never a guessed number.
  function computeValuation(l) {
    if (!l || l.cat !== 'apartment' || typeof l.price !== 'number' || !l.area) {
      return { available: false, reason: 'not-applicable' };
    }
    const st = (typeof statsFor === 'function') ? statsFor(l.complexId) : null;
    if (!st || st.avgPpm2 == null || (st.listingCount || 0) < BairxPricing.MIN_LISTINGS) {
      return { available: false, reason: 'insufficient-data', sampleSize: st ? (st.listingCount || 0) : 0 };
    }
    const subjectPerSqm = (l.price * 1000000) / l.area;
    const marketPerSqm = st.avgPpm2 * 1000000;
    const diffPct = (subjectPerSqm - marketPerSqm) / marketPerSqm;
    let verdict, color;
    if (diffPct <= -(1 - BairxPricing.HOT_THRESHOLD)) { verdict = 'Сонирхолтой санал'; color = '#009878'; }
    else if (diffPct <= 0.08) { verdict = 'Зах зээлийн үнэ'; color = '#1E5BFF'; }
    else { verdict = 'Зах зээлээс дээгүүр'; color = '#FF4757'; }
    const n = st.listingCount;
    const confidence = n >= 8 ? 'high' : n >= 5 ? 'medium' : 'low';
    return {
      available: true, verdict, color, confidence, tier: 'complex',
      basisText: `тухайн хотхоны ${n} идэвхтэй зарын 1 м²-ийн дундажтай (сервер дээр өдөр бүр тооцоолсон, шинэчилсэн: ${st.updatedDate || '—'})`,
      sampleSize: n, subjectPerSqm, marketPerSqm, diffPct,
      compsPriceMin: null, compsPriceMax: null
    };
  }

  // Thin wrapper kept for callers (compare table) that only need a verdict + color and
  // don't need the full comparable breakdown; falls back to a neutral "not enough data"
  // state instead of fabricating a verdict when computeValuation() can't find comparables.
  function aiVerdictFor(l) {
    const v = computeValuation(l);
    if (!v.available) return { verdict: 'Мэдээлэл хүрэлцэхгүй', color: 'var(--ink-3)' };
    return { verdict: v.verdict, color: v.color };
  }

  // A transparent 0-100 composite score computed purely from the listing's own data —
  // not a machine-learned model, just a documented rule-based blend of price fairness,
  // verification/trust signals, feature completeness, and photo coverage.
  function propertyScore(l) {
    let score = 50;
    // Price-fairness component only applies when there are enough real comparable
    // listings to judge against (computeValuation). No comparables yet → this component
    // is simply skipped rather than guessed from an invented district average; the score
    // still reflects the other real, verifiable criteria below.
    const val = computeValuation(l);
    const diffPct = val.available ? val.diffPct : null;
    if (diffPct != null) {
      if (diffPct <= -0.05) score += 20;
      else if (diffPct <= 0.05) score += 10;
      else if (diffPct <= 0.15) score += 0;
      else score -= 10;
    }
    if (l.sellerVerified) score += 8;
    // Was badges.includes('verified') — legacy metadata some demo listings still carry
    // with no real verification behind it. listingVerified (real admin approval, set in
    // admin.js) is the other real verification signal, independent of sellerVerified.
    if (l.listingVerified) score += 7;
    const feats = ['parking', 'elevator', 'balcony', 'furnished', 'loan'];
    const haveFeats = feats.filter(f => Array.isArray(l.features) && l.features.includes(f)).length;
    score += haveFeats * 4;
    const photoCount = (l.images && l.images.length) || (l._gallery && l._gallery.length) || (l.img ? 1 : 0);
    if (photoCount >= 5) score += 10; else if (photoCount >= 2) score += 5;
    const infoFields = [l.buildingType, l.heating, l.insulation, l.condition];
    score += infoFields.filter(Boolean).length * 2.5;
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  // Generic horizontal-swipe detector, shared by the in-page listing gallery and the
  // fullscreen gallery modal — a plain left/right threshold, not a full drag-tracking
  // gesture library, since both just need "swiped left" -> next / "swiped right" -> prev.
  let _swipeStartX = null;
  function swipeStart(e) { _swipeStartX = e.changedTouches[0].clientX; }
  function swipeEnd(e, prevFn, nextFn) {
    if (_swipeStartX == null) return;
    const dx = e.changedTouches[0].clientX - _swipeStartX;
    _swipeStartX = null;
    if (Math.abs(dx) < 40) return;
    if (dx > 0) prevFn(); else nextFn();
  }

  function showToast(msg, type) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast show' + (type === 'success' ? ' success' : '');
    setTimeout(() => t.classList.remove('show'), 2600);
  }

  // ===== PAGE ROUTER =====
  function showPage(id) {
    const target = id || 'home';
    if (target !== 'home' && typeof runDeferredInit === 'function') runDeferredInit();
    document.querySelectorAll('section').forEach(s => s.classList.remove('page-active'));
    if (target === 'home') {
      ['home', 'banks', 'home-portal', 'features'].forEach(function(sid) {
        const el = document.getElementById(sid);
        if (el) el.classList.add('page-active');
      });
      // Always land on the root path — a hash page opened from /privacy or /complex/x must
      // not keep that path in the URL (it would re-open the path route on reload).
      if (history.pushState) history.pushState(null, '', '/');
      // The banks strip may have rendered while hidden (width 0) — re-check its arrows.
      if (typeof updateBanksArrows === 'function') setTimeout(updateBanksArrows, 0);
    } else {
      const el = document.getElementById(target);
      if (el) {
        el.classList.add('page-active');
        if (history.pushState) history.pushState(null, '', '/#' + target);
      }
    }
    if (typeof resetMetaForHashPages === 'function') resetMetaForHashPages();
    if (typeof trackEvent === 'function') trackEvent('page_view', { page: target });
    document.querySelectorAll('.nav-links a').forEach(a => a.classList.remove('active'));
    const activeLink = document.querySelector(`.nav-links a[onclick*="'${target}'"]`);
    if (activeLink) activeLink.classList.add('active');
    window.scrollTo(0, 0);
    // The compact admin-only chrome (see css .admin-mode rules) only ever applies while
    // guardAdminRoute() below confirms access — leaving /admin for any other page always
    // restores the normal site nav/footer immediately, not just on the next admin check.
    if (target !== 'admin') document.body.classList.remove('admin-mode');
    if (target === 'dashboard' && typeof renderDashboard === 'function') renderDashboard();
    if (target === 'admin' && typeof guardAdminRoute === 'function' && guardAdminRoute()
        && typeof renderAdminDashboard === 'function') renderAdminDashboard();
  }

  function scrollToSection(id) {
    showPage(id);
  }

  function toggleMobileMenu() {
    document.getElementById('mobileMenu').classList.toggle('open');
  }

  // ===== EXTRA LISTING METADATA (gallery + map coords) =====
  // Filled per real listing (ingestListingDoc / user submissions) — no demo galleries.
  const listingExtras = {};

  // ===== SELLER DATA (phone, name, type per listing) =====
  // Filled per real listing from its own document — the invented demo sellers and phone
  // numbers that used to be here could otherwise attach to a real listing sharing an id.
  const sellerData = {};

