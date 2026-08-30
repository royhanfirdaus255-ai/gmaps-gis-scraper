let isScraping = false;
let currentFields = null;
let sessionName = '';
let scrapedData = [];
let db;

const escapeHTML = str => !str ? '' : str.toString().replace(/[&<>'"]/g, tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));
const escapeFormula = str => (!str) ? '' : (/^[=+\-@]/.test(str.toString()) ? "'" + str.toString() : str.toString());

// Alamat Google Maps -> parser "Kec./Kecamatan" -> BERHASIL: nama kecamatan.
// GAGAL -> cari kecamatan terdekat dari KECAMATAN_DB (haversine) -> nama kecamatan.
// GAGAL total -> heuristik lemah dari potongan alamat (fallback terakhir).
function getOfflineDistrict(lat, lng, address = "") {
  const fromAddress = extractKecamatanStrict(address);
  if (fromAddress) return fromAddress;

  const nearest = findNearestKecamatan(lat, lng);
  if (nearest) return nearest.name;

  return extractKecamatanWeak(address);
}

// Hanya mengembalikan hasil jika benar-benar cocok pola "Kec./Kecamatan ...".
function extractKecamatanStrict(address) {
  if (!address) return null;
  let match = address.match(/(?:Kec\.|Kecamatan)\s+([A-Za-z\s]+?)(?:,|$)/i);
  if (match && match[1]) return match[1].trim();
  return null;
}

// Tebakan lemah berbasis posisi koma, dipakai hanya jika strict-parse dan
// pencarian koordinat sama-sama gagal (mis. tanpa lat/lng & alamat tak baku).
function extractKecamatanWeak(address) {
  if (!address) return "Tidak Terdeteksi";
  let parts = address.split(',').map(p => p.trim());
  if (parts.length >= 3) return parts[parts.length - 3];
  if (parts.length === 2) return parts[0];
  return address;
}

// Nearest-neighbor sederhana di 7.215 kecamatan (KECAMATAN_DB, dari
// districts-data.js). Haversine cukup murah untuk dataset sekecil ini.
function findNearestKecamatan(lat, lng) {
  if (typeof KECAMATAN_DB === 'undefined' || !KECAMATAN_DB.length) return null;
  lat = parseFloat(lat); lng = parseFloat(lng);
  if (isNaN(lat) || isNaN(lng)) return null;

  const toRad = d => d * Math.PI / 180;
  const R = 6371; // km
  let best = null, bestDist = Infinity;

  for (let i = 0; i < KECAMATAN_DB.length; i++) {
    const d = KECAMATAN_DB[i];
    const dLat = toRad(d.lat - lat);
    const dLng = toRad(d.lng - lng);
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos(toRad(lat)) * Math.cos(toRad(d.lat)) * Math.sin(dLng / 2) ** 2;
    const dist = 2 * R * Math.asin(Math.sqrt(a));
    if (dist < bestDist) { bestDist = dist; best = d; }
  }

  // Jarak >100km dari kecamatan terdekat kemungkinan data koordinat rusak; abaikan.
  if (bestDist > 100) return null;
  return best;
}

const initDB = () => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('GmapsScraperDB', 1);
    request.onupgradeneeded = (e) => {
      let db = e.target.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'id' });
      }
    };
    request.onsuccess = (e) => resolve(e.target.result);
    request.onerror = (e) => reject(e);
  });
};

const saveSession = async (data, name, fields) => {
  if (!db) db = await initDB();
  const tx = db.transaction('sessions', 'readwrite');
  const store = tx.objectStore('sessions');
  const session = {
    id: new Date().getTime().toString(),
    name: name,
    timestamp: new Date().toISOString(),
    fields: fields,
    data: data
  };
  store.put(session);
};

const loadSessions = () => {
  return new Promise(async (resolve) => {
    if (!db) db = await initDB();
    const tx = db.transaction('sessions', 'readonly');
    const store = tx.objectStore('sessions');
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result);
  });
};

const deleteSession = async (id) => {
  if (!db) db = await initDB();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').delete(id);
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'start_scraping') { 
    if (isScraping) return;
    isScraping = true; 
    currentFields = request.fields;
    sessionName = request.sessionName;
    startAutoScrollAndScrape(request.maxItems); 
  }
  else if (request.action === 'stop_scraping') { isScraping = false; }
  else if (request.action === 'open_db') { renderDashboard([], getSelectedFieldsDefault(), true); }
});

function getSelectedFieldsDefault() {
  return { nama: true, koordinat: true, wilayah: true, kategori: true, alamat: true, telepon: true, rating: true, website: true, gambar: true, url: true, wkt: true };
}

async function startAutoScrollAndScrape(maxItems) {
  const feedDiv = document.querySelector('div[role="feed"]');
  if (!feedDiv) {
    chrome.runtime.sendMessage({ type: 'update_status', text: 'Gagal: Eksekusi gagal. Lakukan pencarian awal.' });
    chrome.runtime.sendMessage({ type: 'finished', count: 0 }); 
    isScraping = false; return;
  }
  
  let lastHeight = 0; let sameHeightCount = 0;
  while (isScraping) {
    feedDiv.scrollTop = feedDiv.scrollHeight;
    await new Promise(r => setTimeout(r, 2000));
    const currentCount = feedDiv.querySelectorAll('a[href*="/maps/place/"]').length;
    chrome.runtime.sendMessage({ type: 'update_status', text: `Pemindaian... Ditemukan: ${currentCount} data` });
    
    if (maxItems > 0 && currentCount >= maxItems) break;
    const currentHeight = feedDiv.scrollHeight;
    const endReached = feedDiv.innerText.includes("You've reached the end") || feedDiv.innerText.includes("akhir daftar");
    if (currentHeight === lastHeight || endReached) {
      sameHeightCount++;
      if (sameHeightCount >= 3 || endReached) break;
    } else { sameHeightCount = 0; lastHeight = currentHeight; }
  }
  
  chrome.runtime.sendMessage({ type: 'update_status', text: 'Proses tabulasi & dedup...' });
  scrapedData = extractPOIData(feedDiv);
  await saveSession(scrapedData, sessionName, currentFields);
  
  if (scrapedData.length > 0) { renderDashboard(scrapedData, currentFields); }
  chrome.runtime.sendMessage({ type: 'finished', count: scrapedData.length });
  isScraping = false;
}

function extractPOIData(feedDiv) {
  const results = []; const processedUrls = new Set();
  const links = feedDiv.querySelectorAll('a[href*="/maps/place/"]');
  
  let lats = [], lngs = [];
  
  links.forEach(link => {
    const href = link.getAttribute('href');
    if (!href) return;
    
    const urlIdMatch = href.match(/!1s([^!?]+)/);
    const uniqueId = urlIdMatch ? urlIdMatch[1] : href.split('?')[0];
    if (processedUrls.has(uniqueId)) return;
    processedUrls.add(uniqueId);

    const coordMatch = href.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || href.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    let lat = '', lng = '';
    if (coordMatch) { 
      lat = parseFloat(coordMatch[1]); lng = parseFloat(coordMatch[2]);
      lats.push(lat); lngs.push(lng);
    }

    let container = link;
    while (container.parentElement) {
      let parent = container.parentElement;
      let allLinks = parent.querySelectorAll('a[href*="/maps/place/"]');
      let hasOtherPlaces = false;
      for (let i = 0; i < allLinks.length; i++) {
        let base1 = allLinks[i].href.match(/!1s([^!?]+)/) ? allLinks[i].href.match(/!1s([^!?]+)/)[1] : allLinks[i].href.split('?')[0];
        let base2 = link.href.match(/!1s([^!?]+)/) ? link.href.match(/!1s([^!?]+)/)[1] : link.href.split('?')[0];
        if (base1 !== base2) { hasOtherPlaces = true; break; }
      }
      if (hasOtherPlaces || parent.getAttribute('role') === 'feed') break; 
      container = parent;
    }

    let imgElement = container.querySelector('img');
    let imgUrl = imgElement ? imgElement.src : '';
    if(imgUrl.includes('streetview') || imgUrl.includes('default')) imgUrl = '';

    let webLink = container.querySelector('a[data-item-id="authority"], a[href^="http"]:not([href*="google"])');
    let website = webLink ? webLink.href : '';

    const textLines = container.innerText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    const name = link.getAttribute('aria-label') || textLines[0] || 'Tanpa Nama';
    
    let rating = '', reviews = '', category = '', address = '', phone = '';
    
    textLines.forEach(line => {
      const revMatch = line.match(/([\d\.,]+)\s*\(([\d\.,]+)\)/); 
      if (revMatch) {
         rating = revMatch[1].replace(',','.');
         reviews = revMatch[2].replace(/\./g, '');
      } else {
         const altRev = line.match(/\(([\d\.,]+)\)/);
         if (altRev && line.match(/^\d/)) reviews = altRev[1].replace(/\./g, '');
      }
      
      if (line.match(/(\+62|08|\(0\d+\)|\b\d{3,4}[-\s]?\d{3,4}[-\s]?\d{3,4}\b)/)) { phone = line; }
      
      if (line.includes('·') || line.includes('•')) {
        const parts = line.split(/[·•]/).map(p => p.trim());
        parts.forEach(part => {
          if (part.match(/^\d[\d\.,]*\s*\(/)) return;
          if (part.includes('Rp')) return;
          if (part.match(/Buka|Tutup|Open|Closes|24 jam/i)) return;
          if (part.match(/(\+62|08|\(0\d+\)|\b\d{3,4}[-\s]?\d{3,4}[-\s]?\d{3,4}\b)/)) return;
          if (!category) category = part; 
          else if (!address) address = part; 
          else address += ', ' + part;
        });
      }
    });
    
    if (!address) {
       for (let i = 0; i < textLines.length; i++) {
          let l = textLines[i];
          if (l !== name && l !== category && !l.match(/\([\d\.,]+\)/) && !l.match(/Buka|Tutup|Open|Closes|24 jam/i) && !l.includes('Rp') && !l.match(/(\+62|08|\(0\d+\)|\b\d{3,4}[-\s]?\d{3,4}[-\s]?\d{3,4}\b)/)) {
             if (l.length > 8 && !address) address = l;
          }
       }
    }

    let wilayah = getOfflineDistrict(lat, lng, address);

    let score = 0;
    if (name && name !== 'Tanpa Nama') score += 20;
    if (lat && lng) score += 20;
    if (category) score += 15;
    if (address) score += 15;
    if (phone) score += 10;
    if (rating) score += 10;
    if (imgUrl || website) score += 10;

    results.push({
      nama: name, lat: lat, lng: lng, wilayah: wilayah, gambar: imgUrl,
      kategori: category, alamat: address, telepon: phone, 
      rating: rating, ulasan: reviews, website: website, url: href, score: score,
      outlier: false
    });
  });

  if(lats.length > 0) {
    let cLat = lats.reduce((a,b)=>a+b,0)/lats.length;
    let cLng = lngs.reduce((a,b)=>a+b,0)/lngs.length;
    results.forEach(r => {
      if(r.lat && r.lng) {
        let dist = Math.pow(r.lat - cLat, 2) + Math.pow(r.lng - cLng, 2);
        if(dist > 0.5) r.outlier = true;
      }
    });
  }

  return results;
}

function calculateShannonIndex(data) {
  let counts = {};
  data.forEach(r => { let c = r.kategori || 'Uncategorized'; counts[c] = (counts[c] || 0) + 1; });
  let total = data.length;
  let h = 0;
  for (let k in counts) {
    let p = counts[k] / total;
    h -= p * Math.log(p);
  }
  return h.toFixed(3);
}

function renderDashboard(data, fields, showDB = false) {
  const existing = document.getElementById('gmaps-scraper-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'gmaps-scraper-modal';

  modal.innerHTML = `
    <div id="gmaps-header">
      <h2>GIS Scraper Pro Workspace</h2>
      <div class="gmaps-tabs">
        <button class="tab-btn ${showDB ? '' : 'active'}" data-target="tab-data">Tabel Data</button>
        <button class="tab-btn" data-target="tab-map">Peta Pratinjau</button>
        <button class="tab-btn" data-target="tab-stats">Statistik Analitik</button>
        <button class="tab-btn ${showDB ? 'active' : ''}" data-target="tab-db">Sesi Tersimpan</button>
      </div>
      <div class="gmaps-actions">
        <button class="btn-action btn-geo" id="btn-export-geo" ${showDB ? 'style="display:none;"' : ''}>GeoJSON</button>
        <button class="btn-action btn-kml" id="btn-export-kml" ${showDB ? 'style="display:none;"' : ''}>KML</button>
        <button class="btn-action btn-csv" id="btn-export-csv" ${showDB ? 'style="display:none;"' : ''}>CSV</button>
        <button class="btn-action btn-xls" id="btn-export-xls" ${showDB ? 'style="display:none;"' : ''}>Excel (XLSX)</button>
        <button class="btn-action btn-close" id="btn-close-modal">Tutup</button>
      </div>
    </div>
    
    <div id="tab-data" class="tab-content ${showDB ? '' : 'active'}">
      <div class="table-controls">
        <input type="text" id="searchTable" placeholder="Cari data...">
      </div>
      <div id="gmaps-table-wrapper"></div>
    </div>
    
    <div id="tab-map" class="tab-content">
      <div id="map-container"></div>
    </div>
    
    <div id="tab-stats" class="tab-content">
      <div class="stats-grid" id="stats-container"></div>
    </div>
    
    <div id="tab-db" class="tab-content ${showDB ? 'active' : ''}">
      <ul id="db-list"></ul>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      modal.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      modal.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      e.target.classList.add('active');
      document.getElementById(e.target.getAttribute('data-target')).classList.add('active');
      
      const isDb = e.target.getAttribute('data-target') === 'tab-db';
      modal.querySelectorAll('.gmaps-actions .btn-action:not(.btn-close)').forEach(b => b.style.display = isDb ? 'none' : 'block');
      
      if (e.target.getAttribute('data-target') === 'tab-map') {
        setTimeout(() => initMap(scrapedData), 100);
      }
    });
  });

  document.getElementById('btn-close-modal').addEventListener('click', () => modal.remove());
  
  if (!showDB) {
    bindExportButtons(data, fields);
    renderTable(data, fields);
    renderStats(data);
  }
  renderDBList();
}

function bindExportButtons(data, fields) {
  const btnGeo = document.getElementById('btn-export-geo');
  const btnKml = document.getElementById('btn-export-kml');
  const btnCsv = document.getElementById('btn-export-csv');
  const btnXls = document.getElementById('btn-export-xls');
  
  const newGeo = btnGeo.cloneNode(true); btnGeo.parentNode.replaceChild(newGeo, btnGeo);
  const newKml = btnKml.cloneNode(true); btnKml.parentNode.replaceChild(newKml, btnKml);
  const newCsv = btnCsv.cloneNode(true); btnCsv.parentNode.replaceChild(newCsv, btnCsv);
  const newXls = btnXls.cloneNode(true); btnXls.parentNode.replaceChild(newXls, btnXls);

  newGeo.addEventListener('click', () => exportGeoJSON(data, fields));
  newKml.addEventListener('click', () => exportKML(data, fields));
  newCsv.addEventListener('click', () => exportCSV(data, fields));
  newXls.addEventListener('click', () => exportXLSX(data, fields));
}

function renderTable(data, fields) {
  let tableHTML = '<table id="gmaps-table"><thead><tr><th>No</th><th>Skor</th>';
  if(fields.gambar) tableHTML += '<th>Gambar</th>';
  tableHTML += '<th>Nama POI</th>';
  if(fields.koordinat) tableHTML += '<th>Latitude</th><th>Longitude</th>';
  if(fields.wilayah) tableHTML += '<th>Wilayah (Tag)</th>';
  if(fields.kategori) tableHTML += '<th>Kategori</th>';
  if(fields.alamat) tableHTML += '<th>Alamat</th>';
  if(fields.telepon) tableHTML += '<th>Telepon</th>';
  if(fields.rating) tableHTML += '<th>Rating</th>';
  if(fields.ulasan) tableHTML += '<th>Ulasan</th>';
  if(fields.website) tableHTML += '<th>Website</th>';
  if(fields.wkt) tableHTML += '<th>WKT</th>';
  tableHTML += '</tr></thead><tbody id="gmaps-tbody">';

  const getScoreClass = (s) => s>=80?'score-h':(s>=50?'score-m':'score-l');

  const buildRows = (dataset) => {
    return dataset.map((r, i) => {
      let tr = `<td class="${r.outlier ? 'outlier-warn' : ''}">${i + 1} ${r.outlier ? '⚠' : ''}</td><td class="${getScoreClass(r.score)}">${r.score}%</td>`;
      if(fields.gambar) tr += `<td>${r.gambar ? '<img src="'+escapeHTML(r.gambar)+'" width="30">' : '-'}</td>`;
      tr += `<td>${escapeHTML(r.nama)}</td>`;
      if(fields.koordinat) tr += `<td>${r.lat}</td><td>${r.lng}</td>`;
      if(fields.wilayah) tr += `<td>${escapeHTML(r.wilayah)}</td>`;
      if(fields.kategori) tr += `<td>${escapeHTML(r.kategori)}</td>`;
      if(fields.alamat) tr += `<td>${escapeHTML(r.alamat)}</td>`;
      if(fields.telepon) tr += `<td>${escapeHTML(r.telepon)}</td>`;
      if(fields.rating) tr += `<td>${r.rating}</td>`;
      if(fields.ulasan) tr += `<td>${r.ulasan}</td>`;
      if(fields.website) tr += `<td>${r.website ? '<a href="'+escapeHTML(r.website)+'" target="_blank">Link</a>' : '-'}</td>`;
      if(fields.wkt) tr += `<td>POINT(${r.lng} ${r.lat})</td>`;
      return `<tr>${tr}</tr>`;
    }).join('');
  };

  tableHTML += buildRows(data) + '</tbody></table>';
  document.getElementById('gmaps-table-wrapper').innerHTML = tableHTML;

  document.getElementById('searchTable').addEventListener('keyup', (e) => {
    let q = e.target.value.toLowerCase();
    let filtered = data.filter(r => Object.values(r).join(' ').toLowerCase().includes(q));
    document.getElementById('gmaps-tbody').innerHTML = buildRows(filtered);
  });
}

function renderStats(data) {
  let shannon = calculateShannonIndex(data);
  let html = `
    <div class="stat-card"><div class="stat-val">${data.length}</div><div class="stat-lbl">Total POI</div></div>
    <div class="stat-card"><div class="stat-val">${data.filter(d=>d.outlier).length}</div><div class="stat-lbl">Outlier Spasial</div></div>
    <div class="stat-card"><div class="stat-val">${(data.reduce((a,b)=>a+b.score,0)/data.length || 0).toFixed(1)}%</div><div class="stat-lbl">Rata-rata Skor Kualitas</div></div>
    <div class="stat-card"><div class="stat-val">${shannon}</div><div class="stat-lbl">Shannon Diversity Index</div></div>
  `;
  document.getElementById('stats-container').innerHTML = html;
}

async function renderDBList() {
  const sessions = await loadSessions();
  let html = sessions.sort((a,b)=>new Date(b.timestamp)-new Date(a.timestamp)).map(s => `
    <li class="db-item">
      <div class="db-info">
        <h4>${escapeHTML(s.name)}</h4>
        <p>${new Date(s.timestamp).toLocaleString()} • ${s.data.length} baris data</p>
      </div>
      <div>
        <button class="btn-action btn-geo btn-open-sess" data-id="${s.id}">Buka di Workspace</button>
        <button class="btn-action btn-close btn-del-sess" data-id="${s.id}">Hapus</button>
      </div>
    </li>
  `).join('');
  document.getElementById('db-list').innerHTML = html || '<p>Belum ada sesi tersimpan.</p>';
  
  document.querySelectorAll('.btn-open-sess').forEach(btn => {
    btn.addEventListener('click', (e) => loadSessionToWorkspace(e.target.getAttribute('data-id')));
  });
  document.querySelectorAll('.btn-del-sess').forEach(btn => {
    btn.addEventListener('click', (e) => deleteSess(e.target.getAttribute('data-id')));
  });
}

async function loadSessionToWorkspace(id) {
  const sessions = await loadSessions();
  const sess = sessions.find(s => s.id === id);
  if(sess) {
    scrapedData = sess.data || [];
    currentFields = sess.fields || getSelectedFieldsDefault();
    
    document.querySelectorAll('.gmaps-actions .btn-action:not(.btn-close)').forEach(b => b.style.display = 'block');
    document.querySelector('.tab-btn[data-target="tab-data"]').click();
    
    bindExportButtons(scrapedData, currentFields);
    renderTable(scrapedData, currentFields);
    renderStats(scrapedData);
    
    if (mapInstance) {
      mapInstance.remove();
      mapInstance = null;
    }
  }
}
async function deleteSess(id) { await deleteSession(id); renderDBList(); }

let mapInstance = null;
function initMap(data) {
  if (!window.L) {
    document.getElementById('map-container').innerHTML = `
      <div style='padding:20px; color:#1a1c29; overflow-y:auto; height:100%; box-sizing:border-box;'>
        <h3 style='color:#e11d48; margin-top:0;'>Pustaka Peta Tidak Ditemukan</h3>
        <p>Eksekusi peta dihentikan karena file <code>libs/leaflet.js</code> dan <code>libs/leaflet.css</code> di folder ekstensi masih kosong atau salah format (terunduh sebagai HTML web, bukan teks kode).</p>
        <p><b>Instruksi Perbaikan Manual:</b></p>
        <ol style="margin-left:-20px;">
          <li style="margin-bottom:8px;">Buka tautan ini di browser: <br><a href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" target="_blank" style="color:#4318ff; word-break:break-all;">https://unpkg.com/leaflet@1.9.4/dist/leaflet.js</a></li>
          <li style="margin-bottom:8px;">Tekan <b>Ctrl + A</b> lalu <b>Ctrl + C</b> untuk menyalin seluruh teks kode.</li>
          <li style="margin-bottom:8px;">Buka file <code>leaflet.js</code> yang ada di dalam folder <code>libs</code> ekstensi menggunakan aplikasi <b>Notepad</b>.</li>
          <li style="margin-bottom:8px;">Hapus seluruh isinya, lalu <b>Ctrl + V</b> (Paste) teks kode yang disalin tadi. Simpan file (Ctrl + S).</li>
          <li style="margin-bottom:8px;">Ulangi langkah di atas untuk tautan CSS ini: <br><a href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" target="_blank" style="color:#4318ff; word-break:break-all;">https://unpkg.com/leaflet@1.9.4/dist/leaflet.css</a><br>dan tempel isinya ke dalam file <code>leaflet.css</code>.</li>
          <li>Buka halaman <code>chrome://extensions/</code>, klik ikon Refresh pada ekstensi ini, dan muat ulang halaman Google Maps.</li>
        </ol>
      </div>
    `;
    return;
  }

  if (mapInstance) { mapInstance.remove(); }
  mapInstance = L.map('map-container');
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}').addTo(mapInstance);
  
  let bounds = [];
  data.forEach(r => {
    if(r.lat && r.lng) {
      let color = r.outlier ? 'red' : 'blue';
      let m = L.circleMarker([r.lat, r.lng], {
        radius: 6, fillColor: color, color: '#fff', weight: 1, opacity: 1, fillOpacity: 0.8
      }).addTo(mapInstance);
      m.bindPopup(`<b>${escapeHTML(r.nama)}</b><br>${escapeHTML(r.kategori)}<br>Skor: ${r.score}%`);
      bounds.push([r.lat, r.lng]);
    }
  });
  if(bounds.length > 0) mapInstance.fitBounds(bounds);
}

function getExportCols(r, fields) {
  let props = { "Nama_POI": r.nama, "Skor_Kualitas": r.score, "Provenance_Date": new Date().toISOString() };
  if(fields.wilayah) props["Wilayah"] = r.wilayah;
  if(fields.kategori) props["Kategori"] = r.kategori;
  if(fields.alamat) props["Alamat"] = r.alamat;
  if(fields.telepon) props["Telepon"] = r.telepon;
  if(fields.rating) props["Rating"] = r.rating;
  if(fields.ulasan) props["Jumlah_Ulasan"] = r.ulasan;
  if(fields.website) props["Website"] = r.website;
  if(fields.url) props["URL_Maps"] = r.url;
  if(fields.gambar) props["URL_Gambar"] = r.gambar;
  return props;
}

function exportGeoJSON(data, fields) {
  const features = data.map(r => ({
    "type": "Feature",
    "geometry": { "type": "Point", "coordinates": [parseFloat(r.lng)||0, parseFloat(r.lat)||0] },
    "properties": getExportCols(r, fields)
  }));
  const blob = new Blob([JSON.stringify({ "type": "FeatureCollection", "features": features }, null, 2)], { type: 'application/geo+json' });
  triggerDownload(blob, '.geojson');
}

function exportKML(data, fields) {
  let kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>`;
  data.forEach(r => {
    kml += `<Placemark><name>${escapeHTML(r.nama)}</name><description><![CDATA[`;
    let props = getExportCols(r, fields);
    for(let k in props) kml += `<b>${k}:</b> ${escapeHTML(props[k])}<br>`;
    kml += `]]></description><Point><coordinates>${r.lng},${r.lat},0</coordinates></Point></Placemark>`;
  });
  kml += `</Document></kml>`;
  triggerDownload(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }), '.kml');
}

function exportCSV(data, fields) {
  let headers = ['Nama_POI', 'Skor_Kualitas', 'Outlier'];
  if(fields.koordinat) headers.push('Latitude', 'Longitude');
  if(fields.wkt) headers.push('WKT');
  let sampleProps = getExportCols(data[0]||{}, fields);
  for(let k in sampleProps) { if(!['Nama_POI','Skor_Kualitas'].includes(k)) headers.push(k); }
  
  let csv = headers.join(';') + '\n';
  data.forEach(r => {
    let row = [`"${escapeFormula(r.nama).replace(/"/g,'""')}"`, r.score, r.outlier];
    if(fields.koordinat) row.push(r.lat, r.lng);
    if(fields.wkt) row.push(`"POINT(${r.lng} ${r.lat})"`);
    let props = getExportCols(r, fields);
    for(let k in sampleProps) { 
      if(!['Nama_POI','Skor_Kualitas'].includes(k)) row.push(`"${escapeFormula(props[k]||'').replace(/"/g,'""')}"`); 
    }
    csv += row.join(';') + '\n';
  });
  triggerDownload(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), '.csv');
}

function exportXLSX(data, fields) {
  if(window.XLSX) {
    let arr = data.map(r => {
      let row = { Nama_POI: r.nama, Skor_Kualitas: r.score, Outlier: r.outlier };
      if(fields.koordinat) { row.Latitude = parseFloat(r.lat); row.Longitude = parseFloat(r.lng); }
      if(fields.wkt) row.WKT = `POINT(${r.lng} ${r.lat})`;
      Object.assign(row, getExportCols(r, fields));
      return row;
    });
    const ws = XLSX.utils.json_to_sheet(arr);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Data");
    XLSX.writeFile(wb, `gmaps_scraper_${new Date().getTime()}.xlsx`);
  } else {
    alert("Library SheetJS belum termuat. Gunakan CSV sementara.");
  }
}

function triggerDownload(blob, ext) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `data_spasial_${new Date().toISOString().slice(0,10)}${ext}`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}