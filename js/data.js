  // ===== LISTINGS DATA =====
  let favorites = (function() {
    try {
      // v2: the demo seed is gone, so the browser-local list saved before it (numeric ids of
      // demo listings) would now point at unrelated real listings — start that local list
      // fresh once. Firestore favorites documents are not touched.
      if (localStorage.getItem('bairxFavoritesV') !== '2') {
        localStorage.setItem('bairxFavorites', '[]');
        localStorage.setItem('bairxFavoritesV', '2');
      }
      return JSON.parse(localStorage.getItem('bairxFavorites') || '[]');
    } catch(e) { return []; }
  })();
  // Only real listings: Firestore (loadPublicListings) and the visitor's own submissions.
  // The hardcoded demo seed that used to live here was removed — an empty catalogue now
  // reads "Одоогоор зар байхгүй" instead of showing invented listings.
  const listings = [];
  // 'loading' until the first Firestore page answers, then 'ready' or 'error' — so an
  // empty grid is never mistaken for "0 listings" while data is still on its way.
  let listingsLoadState = 'loading';

  // ===== DEMO LISTING HIDES =====
  // Demo listings above are hardcoded content, not Firestore documents — an admin "delete"
  // (js/admin.js, hiddenDemoListings collection) has nothing in `listings` to actually
  // remove, so it writes a permanent tombstone there instead. Fetched once here so a hide
  // applies to every visitor, not just the admin's own browser; entries already removed
  // mid-session by the admin dashboard itself never reach this function stale, since it only
  // ever runs once, at load.
  async function applyDemoListingHides() {
    if (!listings.some(function(l) { return l.isDemo; })) return; // no demo seed any more
    try {
      const snap = await db.collection('hiddenDemoListings').get();
      if (snap.empty) return;
      const hiddenIds = new Set(snap.docs.map(function(d) { return d.data().demoListingId; }));
      var removed = false;
      for (var i = listings.length - 1; i >= 0; i--) {
        if (listings[i].isDemo && hiddenIds.has(listings[i].id)) { listings.splice(i, 1); removed = true; }
      }
      if (removed) { renderHomeListings(); renderListings(getFilteredListings()); updateCatPillCounts(); }
    } catch(e) {
      console.error('applyDemoListingHides failed:', e.code, e.message);
    }
  }

  // Backfill khoroo/complex for demo listings from their loc string (e.g. "Хан-Уул, 15-р
  // хороо · Зайсан Тольт") so khoroo/complex search works against demo data too, not only
  // new listings submitted after these fields were added to the Add Listing form.
  listings.forEach(function(l) {
    if (!l.loc) return;
    if (l.khoroo == null) {
      const m = l.loc.match(/(\d+)-р хороо/);
      if (m) l.khoroo = parseInt(m[1], 10);
    }
    if (!l.complex) {
      const parts = l.loc.split('·').map(function(s) { return s.trim(); });
      const tail = parts[parts.length - 1];
      if (parts.length > 1 && tail && !/^\d+-р хороо$/.test(tail)) l.complex = tail;
    }
    if (!l.complexId && l.complex) l.complexId = BairxPricing.slugify(l.complex);
  });

  // Load any user-submitted listings from localStorage
  (function() {
    try {
      var saved = JSON.parse(localStorage.getItem('bairxUserListings') || '[]');
      saved.forEach(function(l) {
        if (!listings.find(function(x) { return x.id === l.id; })) {
          listings.push(l);
          if (l._gallery && l._gallery.length > 0) {
            listingExtras[l.id] = { coords: { x: 50, y: 50 }, gallery: l._gallery };
          }
        }
      });
    } catch(e) {}

    // Restore boost (vip) badges from localStorage
    try {
      var boosted = JSON.parse(localStorage.getItem('bairxBoostedListings') || '[]');
      boosted.forEach(function(id) {
        var l = listings.find(function(x) { return x.id === id; });
        if (l && !l.badges.includes('vip')) l.badges.push('vip');
      });
    } catch(e) {}

    // Restore seller data for user listings from localStorage
    try {
      var sellerSaved = JSON.parse(localStorage.getItem('bairxSellerData') || '{}');
      Object.keys(sellerSaved).forEach(function(id) {
        sellerData[parseInt(id, 10)] = sellerSaved[id];
      });
    } catch(e) {}
  })();

  // Maps one Firestore listings/{id} doc into the in-memory `listings` array (or returns the
  // already-loaded entry). Shared by the public pager below and openListingByFsId().
  function ingestListingDoc(doc) {
    const existing = listings.find(l => l.firestoreId === doc.id);
    if (existing) return existing;
    const d = doc.data();
    const numId = listings.reduce((m, l) => l.id > m ? l.id : m, 0) + 1;
    const feats = d.features || [];
    const entry = {
      id: numId, firestoreId: doc.id, ownerId: d.ownerId, sellerVerified: !!d.sellerVerified,
      phoneVerified: !!d.phoneVerified, listingVerified: !!d.listingVerified, reportCount: d.reportCount || 0,
      cat: d.category || 'apartment', propertyType: d.propertyType || d.category || 'apartment',
      title: d.title, loc: d.loc, district: d.district,
      khoroo: d.khoroo || null,
      geoLat: d.geoLat || null, geoLng: d.geoLng || null,
      price: d.price, area: d.area, rooms: d.rooms, floor: d.floor, year: d.year,
      bedrooms: d.bedrooms || null, bathrooms: d.bathrooms || null,
      buildingName: d.buildingName || '', complex: d.complex || '',
      complexId: BairxPricing.slugify(d.complexId || d.complex || d.buildingName || ''),
      mlsId: d.mlsId || '', source: d.source || 'user', priceHistory: d.priceHistory || [],
      buildingType: d.buildingType || '', insulation: d.insulation || '', windowDirection: d.windowDirection || '',
      hoaFee: d.hoaFee || null, heating: d.heating || '',
      parking: feats.includes('parking') ? 'Паркинг бий' : '', elevator: feats.includes('elevator') ? 'Лифттэй' : '',
      balcony: feats.includes('balcony') ? 'Тагттай' : '', basement: feats.includes('basement') ? 'Зоорьтой' : '',
      furniture: feats.includes('furnished') ? 'Тавилгатай' : '',
      landArea: d.landArea || null, usageType: d.usageType || '', barterOk: !!d.barterOk,
      deposit: d.deposit || null, minTerm: d.minTerm || '',
      condition: d.condition || '', features: feats, description: d.description || '',
      videoUrl: d.videoUrl || '', tourUrl: d.tourUrl || '', floorPlan: d.floorPlan || null,
      img: (d.images && d.images[0]) || d.img || 'https://images.unsplash.com/photo-1560448204-e02f11c3d0e2?w=800&q=80',
      tag: { type: 'new', text: 'Шинэ зар' }, badges: d.badges || ['new', 'user'],
      loanType: 'Тохиролцоно', monthly: 0,
      userSubmitted: true, isDemo: false,
      // This query already only fetches status=='active' docs, so _inactive is false in
      // practice — kept as a real status check (not a hardcoded false) so this stays
      // correct if the query is ever loosened.
      status: d.status || 'active', rejectionReason: d.rejectionReason || '',
      _inactive: (d.status || 'active') !== 'active',
      viewCount: d.viewCount || 0, favoriteCount: d.favoriteCount || 0, contactCount: d.contactCount || 0,
      expiresAt: d.expiresAt || null, _bumpedAt: d.bumpedAt || numId,
      _createdAtMs: d.createdAt?.toMillis?.() || 0
    };
    listings.push(entry);
    if (d.images && d.images.length > 1) listingExtras[numId] = { coords: { x: 50, y: 50 }, gallery: d.images };
    sellerData[numId] = { phone: d.sellerPhone || '', name: d.sellerName || 'Хэрэглэгч', type: d.sellerType || 'Хувь хүн', company: d.sellerCompany || '' };
    return entry;
  }

  // Opens a listing by its Firestore id — used by server-sent notifications and push links
  // (/?l=<id>), which don't know the in-memory numeric id.
  async function openListingByFsId(fsId) {
    if (!fsId) return;
    let l = listings.find(x => x.firestoreId === fsId);
    if (!l) {
      try {
        const doc = await db.collection('listings').doc(fsId).get();
        if (!doc.exists) { showToast('Зар олдсонгүй эсвэл хасагдсан байна'); return; }
        l = ingestListingDoc(doc);
      } catch (e) { showToast('Зарыг ачаалж чадсангүй'); return; }
    }
    showPage('listings');
    setTimeout(() => openListing(l.id), 120);
  }

  // ===== PUBLIC LISTINGS FROM FIRESTORE =====
  // Everyone (logged in or not) needs to see every active real listing, not just their own —
  // this is what actually makes user-submitted listings visible across devices/accounts.
  // Paginated via limit()/startAfter() on the query's default (document-ID) ordering — no
  // .orderBy() on a separate field, since that would need a composite Firestore index that
  // isn't deployed anywhere in this repo (firestore.indexes.json doesn't exist); adding one
  // blind would 500 the live query until someone manually created it in the console.
  const PUBLIC_LISTINGS_PAGE_SIZE = 60;
  let _publicListingsCursor = null;
  let _publicListingsExhausted = false;
  async function loadPublicListings(loadMore) {
    if (loadMore && _publicListingsExhausted) return;
    try {
      let q = db.collection('listings').where('status', '==', 'active').limit(PUBLIC_LISTINGS_PAGE_SIZE);
      if (loadMore && _publicListingsCursor) q = q.startAfter(_publicListingsCursor);
      const snap = await q.get();
      if (snap.docs.length > 0) _publicListingsCursor = snap.docs[snap.docs.length - 1];
      if (snap.docs.length < PUBLIC_LISTINGS_PAGE_SIZE) _publicListingsExhausted = true;
      let added = false;
      snap.forEach(doc => {
        if (listings.some(l => l.firestoreId === doc.id)) return;
        ingestListingDoc(doc);
        added = true;
      });
      const firstAnswer = listingsLoadState !== 'ready';
      listingsLoadState = 'ready';
      if (added || firstAnswer) {
        if (typeof checkExpiredListings === 'function') checkExpiredListings();
        renderHomeListings(); renderListings(getFilteredListings()); updateCatPillCounts();
        if (typeof renderRentListings === 'function') renderRentListings();
        if (typeof renderFeaturedListings === 'function') renderFeaturedListings();
        if (typeof renderHomeCategoryCounts === 'function') renderHomeCategoryCounts();
        if (typeof renderDashboard === 'function') renderDashboard();
        if (typeof checkNotificationTriggers === 'function') checkNotificationTriggers();
      }
      const loadMoreWrap = document.getElementById('loadMoreListingsWrap');
      if (loadMoreWrap) loadMoreWrap.style.display = _publicListingsExhausted ? 'none' : 'block';
    } catch(e) {
      console.error('loadPublicListings failed:', e && e.code, e && e.message);
      // Only the first page decides the page-level state; a failed "load more" keeps what is shown.
      if (!loadMore && listingsLoadState !== 'ready') {
        listingsLoadState = 'error';
        renderHomeListings(); renderListings(getFilteredListings());
        if (typeof renderRentListings === 'function') renderRentListings();
        if (typeof renderFeaturedListings === 'function') renderFeaturedListings();
      }
    }
  }

  async function loadMorePublicListings() {
    const btn = document.getElementById('loadMoreListingsBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Ачааллаж байна…'; }
    await loadPublicListings(true);
    if (btn) { btn.disabled = false; btn.textContent = 'Цааш үзэх'; }
  }
