let activeTabId = null;
const getSelectedFields = () => {
  return {
    nama: true,
    koordinat: document.getElementById('chk-koordinat').checked,
    wilayah: document.getElementById('chk-wilayah').checked,
    kategori: document.getElementById('chk-kategori').checked,
    alamat: document.getElementById('chk-alamat').checked,
    telepon: document.getElementById('chk-telepon').checked,
    rating: document.getElementById('chk-rating').checked,
    website: document.getElementById('chk-website').checked,
    gambar: document.getElementById('chk-gambar').checked,
    url: document.getElementById('chk-url').checked,
    wkt: document.getElementById('chk-wkt').checked
  };
};

chrome.storage.local.get(['isScraping', 'statusText', 'activeTabId'], (data) => {
  if (data.isScraping) {
    document.getElementById('startBtn').disabled = true;
    document.getElementById('stopBtn').disabled = false;
    document.getElementById('status').innerText = data.statusText || 'Proses berjalan...';
    activeTabId = data.activeTabId;
  }
});

document.getElementById('startBtn').addEventListener('click', async () => {
  const statusDiv = document.getElementById('status');
  const maxItems = parseInt(document.getElementById('maxItems').value, 10) || 0;
  const sessionName = document.getElementById('sessionName').value || `Sesi_${new Date().getTime()}`;
  const fields = getSelectedFields();
  
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url.includes('google.')) {
    statusDiv.innerText = 'Error: Buka tab Google Maps.'; return;
  }
  
  activeTabId = tab.id;
  document.getElementById('startBtn').disabled = true;
  document.getElementById('stopBtn').disabled = false;
  statusDiv.innerText = 'Sistem auto-scroll berjalan...';
  
  chrome.storage.local.set({ isScraping: true, statusText: 'Scraping berjalan...', activeTabId: activeTabId });
  chrome.tabs.sendMessage(tab.id, { action: 'start_scraping', maxItems: maxItems, fields: fields, sessionName: sessionName });
});

document.getElementById('stopBtn').addEventListener('click', async () => {
  if (activeTabId) {
    chrome.tabs.sendMessage(activeTabId, { action: 'stop_scraping' });
    chrome.storage.local.set({ isScraping: false, statusText: 'Dihentikan pengguna.' });
    document.getElementById('startBtn').disabled = false;
    document.getElementById('stopBtn').disabled = true;
    document.getElementById('status').innerText = 'Dihentikan pengguna.';
  }
});

document.getElementById('dbBtn').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.url.includes('google.')) {
    chrome.tabs.sendMessage(tab.id, { action: 'open_db' });
  } else {
    document.getElementById('status').innerText = 'Buka Maps untuk melihat DB.';
  }
});

chrome.runtime.onMessage.addListener((message) => {
  const statusDiv = document.getElementById('status');
  if (message.type === 'update_status') {
    statusDiv.innerText = message.text;
    chrome.storage.local.set({ statusText: message.text });
  }
  else if (message.type === 'finished') {
    statusDiv.innerText = `Selesai.`;
    document.getElementById('startBtn').disabled = false;
    document.getElementById('stopBtn').disabled = true;
    chrome.storage.local.set({ isScraping: false, statusText: 'Selesai.' });
  }
});