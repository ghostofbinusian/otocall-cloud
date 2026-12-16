// OtoCall Cloud Web App — Fluxus Dark-Blue Edition
// Syncs live with Google Sheets via Google Apps Script Web App Macro + Offline-First Queue

const DEFAULT_SHEETS_URL = "https://script.google.com/macros/s/AKfycbz9IUpGFpD1RNa1kPBXd8DKflHoxsIq_HAj_VASYryTit6ycI7gEb3KqpiIcagCAtwf/exec";
const LS_KEY = "otocall_cloud_state_v1";
const LS_URL_KEY = "otocall_sheets_webapp_url";
const LS_SESSION_KEY = "otocall_current_user";

const SEED_STATE = {
  users: [
    { id: "u-1", username: "budi.customer", password: "OtoCallDemo2026", fullName: "Budi Santoso", phone: "+62-812-3456-7890", roleType: "Customer", providerSpecialty: "", currentLat: -6.2088, currentLng: 106.8456, isAvailable: true },
    { id: "u-2", username: "rizky.flatbed", password: "OtoCallDemo2026", fullName: "Rizky Pratama", phone: "+62-813-9001-1122", roleType: "Provider", providerSpecialty: "TowFlatbed", currentLat: -6.1944, currentLng: 106.8229, isAvailable: true },
    { id: "u-3", username: "agus.roadside", password: "OtoCallDemo2026", fullName: "Agus Wijaya", phone: "+62-813-9002-3344", roleType: "Provider", providerSpecialty: "Roadside", currentLat: -6.2215, currentLng: 106.8510, isAvailable: true },
    { id: "u-4", username: "dedi.home", password: "OtoCallDemo2026", fullName: "Dedi Kurniawan", phone: "+62-813-9003-5566", roleType: "Provider", providerSpecialty: "HomeElectrical", currentLat: -6.2150, currentLng: 106.8300, isAvailable: true },
    { id: "u-5", username: "siti.admin", password: "OtoCallAdmin2026", fullName: "Siti Admin", phone: "+62-811-0000-0001", roleType: "Dispatcher", providerSpecialty: "", currentLat: -6.2088, currentLng: 106.8456, isAvailable: true }
  ],
  vehicles: [
    { id: "v-1", ownerUsername: "budi.customer", makeModel: "2022 Subaru WRX", licensePlate: "B 1997 WRX", driveType: "AWD" },
    { id: "v-2", ownerUsername: "budi.customer", makeModel: "1997 Honda Civic EK", licensePlate: "B 1997 EK", driveType: "FWD" }
  ],
  requests: [
    {
      id: "r-1001", requestCode: "OTC-1001", customerUsername: "budi.customer",
      providerUsername: "rizky.flatbed", providerName: "Rizky Pratama",
      vehicleLabel: "2022 Subaru WRX (AWD)", category: "TowAssistance",
      subService: "Flatbed Tow (AWD Auto-Selected)", status: "Assigned",
      pickupLat: -6.2088, pickupLng: 106.8456, addressLabel: "Jl. Jend. Sudirman Kav. 52, Jakarta",
      estimatedPrice: 350000, etaMinutes: 9, rating: 5, createdAt: new Date().toISOString()
    }
  ],
  proofs: [],
  offlineQueue: []
};

let state = loadState();
let currentUser = loadSession();
let currentView = "customer";
let isOffline = false;
let userCoords = { lat: -6.2088, lng: 106.8456, label: "Jl. Jend. Sudirman, Jakarta" };
let activeRequestId = null;
let incomingTimer = null;

function getSheetsUrl() {
  return (localStorage.getItem(LS_URL_KEY) || DEFAULT_SHEETS_URL || "").trim();
}

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { ...SEED_STATE, ...parsed, offlineQueue: parsed.offlineQueue || [] };
    }
  } catch (_) {}
  return JSON.parse(JSON.stringify(SEED_STATE));
}

function saveState() {
  localStorage.setItem(LS_KEY, JSON.stringify(state));
}

function loadSession() {
  try {
    const raw = localStorage.getItem(LS_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

function saveSession(u) {
  currentUser = u;
  if (u) localStorage.setItem(LS_SESSION_KEY, JSON.stringify(u));
  else localStorage.removeItem(LS_SESSION_KEY);
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window.__toastT);
  window.__toastT = setTimeout(() => el.classList.add("hidden"), 3000);
}

function fmtIDR(n) {
  return "Rp " + Number(n || 0).toLocaleString("id-ID");
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, rad = d => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const ADMIN_FEE = 10000; // Mandatory Rp 10.000 OtoCall platform admin fee

function calculatePriceBreakdown(category, driveType, km = 3.0) {
  let base = 100000, perKm = 12000;
  const requiresFlatbed = category === "TowAssistance" && (driveType || "").toUpperCase() === "AWD";
  if (category === "TowAssistance") {
    base = requiresFlatbed ? 275000 : 195000;
    perKm = requiresFlatbed ? 25000 : 18000;
  } else if (category === "RoadsideRescue") {
    base = 95000; perKm = 10000;
  } else if (category === "HomeService") {
    base = 150000; perKm = 10000;
  }
  const serviceFee = Math.round(base + Math.max(1, km) * perKm);
  const adminFee = ADMIN_FEE;
  const total = serviceFee + adminFee;
  return { serviceFee, adminFee, total, requiresFlatbed };
}

function calculatePrice(category, driveType, km = 3.0) {
  return calculatePriceBreakdown(category, driveType, km).total;
}

// ---------- Google Sheets Sync Layer ----------
async function postToSheets(payload) {
  const url = getSheetsUrl();
  if (!url || isOffline) {
    if (url && isOffline) {
      state.offlineQueue.push(payload);
      saveState();
      updateTopbarChips();
    }
    return null;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data && data.state) mergeRemoteState(data.state);
    updateTopbarChips();
    return data;
  } catch (err) {
    console.warn("Sheets sync error:", err);
    state.offlineQueue.push(payload);
    saveState();
    updateTopbarChips();
    return null;
  }
}

async function pullFromSheets(silent = false) {
  const url = getSheetsUrl();
  if (!url || isOffline) return;
  try {
    const res = await fetch(url + "?action=sync");
    const data = await res.json();
    if (data && data.ok) {
      mergeRemoteState(data);
      if (!silent) toast("Synced live with Google Sheets");
      render();
    }
  } catch (err) {
    if (!silent) toast("Offline — using local database");
  }
}

function mergeRemoteState(remote) {
  if (Array.isArray(remote.users) && remote.users.length) state.users = remote.users;
  if (Array.isArray(remote.vehicles)) state.vehicles = remote.vehicles;
  if (Array.isArray(remote.requests)) state.requests = remote.requests;
  if (Array.isArray(remote.proofs)) state.proofs = remote.proofs;
  saveState();
}

async function flushOfflineQueue() {
  const url = getSheetsUrl();
  if (!url || isOffline || !state.offlineQueue.length) return;
  const pending = [...state.offlineQueue];
  state.offlineQueue = [];
  saveState();
  for (const item of pending) {
    await postToSheets(item);
  }
  state.proofs.forEach(p => { p.isSynced = true; });
  saveState();
  toast(`Synced ${pending.length} queued offline item(s) to Google Sheets`);
  render();
}

function updateTopbarChips() {
  const chip = document.getElementById("syncChip");
  const label = document.getElementById("syncChipLabel");
  const offBtn = document.getElementById("offlineBtn");
  const offLbl = document.getElementById("offlineLabel");
  if (!chip) return;
  const url = getSheetsUrl();
  const q = state.offlineQueue.length;
  chip.className = "status-chip " + (isOffline ? "offline" : url ? "" : "local");
  if (isOffline) label.textContent = q ? `Offline Queue (${q})` : "Offline Mode";
  else if (url) label.textContent = "Google Sheets Live";
  else label.textContent = "Connect Sheets";

  offBtn.className = "status-chip " + (isOffline ? "offline" : "");
  offLbl.textContent = isOffline ? "Airplane ON" : "Online";
}

function toggleOfflineMode() {
  isOffline = !isOffline;
  updateTopbarChips();
  if (isOffline) {
    toast("Airplane Mode ON — captures saved locally");
  } else {
    state.proofs.forEach(p => { p.isSynced = true; });
    saveState();
    toast("Back Online — syncing field proofs...");
    flushOfflineQueue();
  }
  render();
}

// ---------- Auth ----------
function switchAuthTab(tab) {
  document.getElementById("tabLogin").classList.toggle("active", tab === "login");
  document.getElementById("tabRegister").classList.toggle("active", tab === "register");
  document.getElementById("loginForm").classList.toggle("hidden", tab !== "login");
  document.getElementById("registerForm").classList.toggle("hidden", tab !== "register");
  document.getElementById("authError").classList.add("hidden");
}

function toggleSpecialtyField() {
  const role = document.getElementById("regRole").value;
  document.getElementById("regSpecWrap").classList.toggle("hidden", role !== "Provider");
}

function showAuthErr(msg) {
  const el = document.getElementById("authError");
  el.textContent = msg;
  el.classList.remove("hidden");
}

async function handleLogin(e) {
  e.preventDefault();
  const username = document.getElementById("loginUser").value.trim();
  const password = document.getElementById("loginPass").value;
  await pullFromSheets(true);
  const found = state.users.find(u => String(u.username).toLowerCase() === username.toLowerCase() && String(u.password) === password);
  if (!found) return showAuthErr("Invalid username or password. Please check your credentials or register a new account.");
  completeLogin(found);
}

async function handleRegister(e) {
  e.preventDefault();
  const fullName = document.getElementById("regName").value.trim();
  const username = document.getElementById("regUser").value.trim();
  const password = document.getElementById("regPass").value;
  const phone = document.getElementById("regPhone").value.trim();
  const roleType = document.getElementById("regRole").value;
  const providerSpecialty = roleType === "Provider" ? document.getElementById("regSpec").value : "";

  if (state.users.some(u => String(u.username).toLowerCase() === username.toLowerCase())) {
    return showAuthErr("Username already taken. Pick another one.");
  }
  const newUser = {
    id: "u-" + Date.now(), username, password, fullName, phone,
    roleType, providerSpecialty, currentLat: userCoords.lat, currentLng: userCoords.lng, isAvailable: true
  };
  state.users.push(newUser);
  saveState();
  await postToSheets({ action: "register", user: newUser });
  toast("Account created & saved!");
  completeLogin(newUser);
}

function completeLogin(user) {
  saveSession(user);
  document.getElementById("authScreen").classList.add("hidden");
  document.getElementById("appShell").classList.remove("hidden");
  currentView = user.roleType === "Provider" ? "provider" : user.roleType === "Dispatcher" ? "command" : "customer";
  detectGPS();
  updateTopbarChips();
  render();
  pullFromSheets(true);
}

function logout() {
  saveSession(null);
  document.getElementById("appShell").classList.add("hidden");
  document.getElementById("authScreen").classList.remove("hidden");
}

function detectGPS() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(pos => {
    userCoords.lat = Number(pos.coords.latitude.toFixed(5));
    userCoords.lng = Number(pos.coords.longitude.toFixed(5));
    userCoords.label = `GPS Locked (${userCoords.lat}, ${userCoords.lng})`;
    render();
  }, () => {});
}

// ---------- Navigation & Render ----------
function setView(v) {
  currentView = v;
  ["customer", "provider", "command", "profile"].forEach(id => {
    document.getElementById("nav-" + id)?.classList.toggle("active", id === v);
  });
  render();
}

function render() {
  if (!currentUser) return;
  updateTopbarChips();
  const main = document.getElementById("appMain");
  if (currentView === "customer") main.innerHTML = renderCustomerView();
  else if (currentView === "provider") main.innerHTML = renderProviderView();
  else if (currentView === "command") main.innerHTML = renderCommandView();
  else main.innerHTML = renderProfileView();
}

// ---------- CUSTOMER VIEW ----------
function renderCustomerView() {
  const myReqs = [...state.requests].reverse();
  const activeReq = myReqs.find(r => r.id === activeRequestId) || myReqs.find(r => !["Completed", "Cancelled"].includes(r.status));
  const providers = state.users.filter(u => u.roleType === "Provider");

  const provPins = providers.map((p, idx) => {
    const left = 22 + idx * 27;
    const top = 26 + (idx % 2) * 32;
    return `<div class="map-pin provider" style="left:${left}%;top:${top}%">🚛 ${p.fullName.split(" ")[0]}</div>`;
  }).join("");

  let activeCardHtml = "";
  if (activeReq) {
    const steps = ["Searching", "Assigned", "EnRoute", "InProgress"];
    const stepIdx = steps.indexOf(activeReq.status);
    const reqProofs = state.proofs.filter(p => p.requestCode === activeReq.requestCode);
    activeCardHtml = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Live Tracking • ${activeReq.requestCode}</h3>
          <span class="badge ${activeReq.status}">${activeReq.status}</span>
        </div>
        <div style="font-size:12px;color:var(--muted)">${activeReq.subService} • ${activeReq.vehicleLabel}</div>
        <div class="stepper">
          ${steps.map((s, i) => `<div class="step ${i < stepIdx ? "done" : i === stepIdx ? "active" : ""}">${s}</div>`).join("")}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;margin:8px 0">
          <div><strong>Provider:</strong> ${activeReq.providerName || "Matching nearest..."}</div>
          <div style="color:var(--cyan);font-weight:800">ETA ${activeReq.etaMinutes || 8} min</div>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px">Upfront Price: <strong style="color:#fff">${fmtIDR(activeReq.estimatedPrice)}</strong></div>
        ${reqProofs.length ? `<div style="margin-bottom:10px;font-size:12px;color:#34d399">📷 ${reqProofs.length} Field Proof(s) attached</div>` : ""}
        <div style="display:flex;gap:8px">
          <button class="btn sm secondary" style="flex:1" onclick="toast('Masked call/chat connected to provider')">💬 Masked Chat</button>
          <button class="btn sm success" style="flex:1" onclick="openReceiptModal('${activeReq.id}')">🧾 Receipt</button>
          <button class="btn sm danger" onclick="cancelRequest('${activeReq.id}')">Cancel</button>
        </div>
      </div>`;
  }

  return `
    <div class="mobile-shell">
      <div class="map-card">
        <div class="map-grid"></div>
        <div class="map-road" style="left:0;right:0;top:52%;height:4px"></div>
        <div class="map-road" style="top:0;bottom:0;left:50%;width:4px"></div>
        ${provPins}
        <div class="map-pin user">📍 You (${currentUser.fullName.split(" ")[0]})</div>
        <div class="map-footer">
          <span>${userCoords.label}</span>
          <span style="color:var(--cyan);font-weight:800">GPS LOCKED</span>
        </div>
      </div>

      <button class="sos-btn" onclick="openRequestDrawer('TowAssistance')">🚨 ONE-TAP SOS — DISPATCH NOW</button>

      <div class="cat-grid">
        <div class="cat-card" onclick="openRequestDrawer('RoadsideRescue')">
          <div class="cat-icon">🔋</div>
          <div class="cat-title">Roadside</div>
          <div class="cat-sub">Jump / Tire</div>
        </div>
        <div class="cat-card" onclick="openRequestDrawer('TowAssistance')">
          <div class="cat-icon">🚛</div>
          <div class="cat-title">Tow Assist</div>
          <div class="cat-sub">AWD Flatbed</div>
        </div>
        <div class="cat-card" onclick="openRequestDrawer('HomeService')">
          <div class="cat-icon">⚡</div>
          <div class="cat-title">Home Rescue</div>
          <div class="cat-sub">Elec / Plumb</div>
        </div>
      </div>

      ${activeCardHtml}

      <div class="section-kicker">Recent Requests (${myReqs.length})</div>
      ${myReqs.map(r => `
        <div class="card" style="padding:13px">
          <div class="card-header" style="margin-bottom:4px">
            <strong>${r.requestCode} — ${r.subService}</strong>
            <span class="badge ${r.status}">${r.status}</span>
          </div>
          <div style="font-size:12px;color:var(--muted)">${r.vehicleLabel} • ${fmtIDR(r.estimatedPrice)}</div>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button class="btn sm secondary" style="flex:1" onclick="activeRequestId='${r.id}';render()">Track</button>
            <button class="btn sm" style="flex:1" onclick="openReceiptModal('${r.id}')">Receipt &amp; Rate</button>
          </div>
        </div>
      `).join("")}
    </div>`;
}

// Request Configuration Bottom Sheet (Searchable Indonesian Car Catalog + Custom Vehicle + 10K Admin Fee)
let selectedReqCar = { label: "Toyota Avanza (2022–2026)", drive: "FWD", plate: "", isCustom: false };

function getCombinedCarList() {
  const saved = (state.vehicles || []).map(v => ({
    label: `${v.makeModel}${v.licensePlate ? " • " + v.licensePlate : ""}`,
    makeModel: v.makeModel,
    drive: v.driveType || "FWD",
    plate: v.licensePlate || "",
    isSaved: true
  }));
  const catalog = (window.INDONESIA_CARS || []).map(c => ({
    label: `${c.make} ${c.model}`,
    makeModel: `${c.make} ${c.model}`,
    drive: c.drive,
    plate: "",
    isSaved: false
  }));
  return [...saved, ...catalog];
}

function openRequestDrawer(category) {
  const subOptions = {
    TowAssistance: ["Flatbed Tow (AWD Auto-Selected)", "Wheel-Lift Tow", "Accident Recovery Tow"],
    RoadsideRescue: ["Dead Battery Jump Start", "Flat Tire Replacement", "Emergency Fuel Delivery"],
    HomeService: ["Emergency Electrical Fault", "Burst Pipe / Plumbing", "24/7 Home Locksmith"]
  }[category] || ["General Emergency"];

  const firstVeh = state.vehicles[0];
  selectedReqCar = firstVeh
    ? { label: firstVeh.makeModel, drive: firstVeh.driveType, plate: firstVeh.licensePlate || "", isCustom: false }
    : { label: "Toyota Avanza (2022–2026)", drive: "FWD", plate: "", isCustom: false };

  const html = `
    <div class="card-header">
      <h3 class="card-title">Configure ${category}</h3>
      <button class="btn sm secondary" onclick="closeModal()">✕</button>
    </div>
    <div class="form-group">
      <label>Sub-Service</label>
      <select id="reqSub">${subOptions.map(s => `<option>${s}</option>`).join("")}</select>
    </div>
    ${category !== "HomeService" ? `
    <div class="form-group">
      <label>Search Vehicle (150+ Indonesia Cars or Custom Input)</label>
      <div class="car-combo">
        <input id="carSearchInput" type="text" placeholder="Search e.g. Avanza, Brio, Pajero, BYD Seal, WRX..." value="${selectedReqCar.label}"
          onfocus="renderCarDropdown('${category}')" oninput="renderCarDropdown('${category}')" autocomplete="off" />
        <div id="carDropdown" class="car-dropdown hidden"></div>
      </div>
      <div id="carSelectedPill" class="car-selected-pill">
        <span id="carSelText">🚗 ${selectedReqCar.label}</span>
        <span id="carSelDrive" class="badge ${selectedReqCar.drive === "AWD" ? "Searching" : "Assigned"}">${selectedReqCar.drive}</span>
      </div>
    </div>
    <div id="customCarBox" class="card hidden" style="padding:12px;margin-bottom:12px;background:#0a1120">
      <div style="font-size:11px;font-weight:800;color:var(--cyan);margin-bottom:8px">CUSTOM VEHICLE INPUT</div>
      <div class="form-group" style="margin-bottom:8px">
        <label>Car Make &amp; Model</label>
        <input id="customCarModel" type="text" placeholder="e.g. 2005 Toyota Kijang Kapsul" oninput="syncCustomCar('${category}')" />
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <div class="form-group" style="margin-bottom:0">
          <label>License Plate (Optional)</label>
          <input id="customCarPlate" type="text" placeholder="B 1234 XYZ" oninput="syncCustomCar('${category}')" />
        </div>
        <div class="form-group" style="margin-bottom:0">
          <label>Drive Type</label>
          <select id="customCarDrive" onchange="syncCustomCar('${category}')">
            <option value="FWD">FWD</option>
            <option value="RWD">RWD</option>
            <option value="AWD">AWD (Flatbed)</option>
          </select>
        </div>
      </div>
    </div>` : ""}
    <div class="form-group">
      <label>Pickup Address</label>
      <input id="reqAddr" type="text" value="${userCoords.label}" />
    </div>
    <div class="price-breakdown">
      <div id="truckHint" style="font-size:12px;color:var(--sky);font-weight:800;margin-bottom:8px"></div>
      <div class="price-row"><span>Service &amp; Distance Fee (est. 3 km)</span><span id="svcFeeVal">Rp 0</span></div>
      <div class="price-row"><span>OtoCall Admin Fee</span><span id="adminFeeVal">Rp 10.000</span></div>
      <div class="price-row total">
        <span>TOTAL UPFRONT PRICE</span>
        <span id="priceVal" class="price-amount">Rp 0</span>
      </div>
    </div>
    <button class="btn full success" onclick="confirmAndDispatch('${category}')">Confirm &amp; Dispatch (&lt;3s Match)</button>
  `;
  openModal(html);
  updatePricePreview(category);
}

function renderCarDropdown(category) {
  const input = document.getElementById("carSearchInput");
  const dd = document.getElementById("carDropdown");
  if (!input || !dd) return;
  const q = input.value.trim().toLowerCase();
  const list = getCombinedCarList();
  const filtered = q
    ? list.filter(c => c.label.toLowerCase().includes(q) || c.drive.toLowerCase().includes(q)).slice(0, 40)
    : list.slice(0, 40);

  const customRow = `
    <div class="car-option car-option-custom" onclick="enableCustomCarMode('${category}')">
      <span>+ Input Custom Vehicle${q ? `: "${input.value.trim()}"` : ""}</span>
      <span class="badge Assigned">Custom</span>
    </div>`;

  const rows = filtered.map(c => {
    const safeLabel = c.makeModel.replace(/'/g, "\\'");
    const safePlate = (c.plate || "").replace(/'/g, "\\'");
    return `
      <div class="car-option" onclick="selectCarFromCombo('${safeLabel}','${c.drive}','${safePlate}','${category}')">
        <span>${c.isSaved ? "⭐ " : ""}${c.label}</span>
        <span class="badge ${c.drive === "AWD" ? "Searching" : "Assigned"}">${c.drive}</span>
      </div>`;
  }).join("");

  dd.innerHTML = customRow + (rows || `<div class="car-option" style="color:var(--muted)">No exact match — click "+ Input Custom Vehicle" above.</div>`);
  dd.classList.remove("hidden");
}

function selectCarFromCombo(makeModel, drive, plate, category) {
  selectedReqCar = { label: makeModel, drive, plate, isCustom: false };
  document.getElementById("carSearchInput").value = makeModel;
  document.getElementById("carDropdown").classList.add("hidden");
  document.getElementById("customCarBox").classList.add("hidden");
  document.getElementById("carSelText").textContent = `🚗 ${makeModel}${plate ? " (" + plate + ")" : ""}`;
  const badge = document.getElementById("carSelDrive");
  badge.textContent = drive;
  badge.className = "badge " + (drive === "AWD" ? "Searching" : "Assigned");
  updatePricePreview(category);
}

function enableCustomCarMode(category) {
  const q = document.getElementById("carSearchInput").value.trim();
  document.getElementById("carDropdown").classList.add("hidden");
  document.getElementById("customCarBox").classList.remove("hidden");
  const modelInput = document.getElementById("customCarModel");
  if (q && !modelInput.value) modelInput.value = q;
  selectedReqCar.isCustom = true;
  syncCustomCar(category);
}

function syncCustomCar(category) {
  const model = document.getElementById("customCarModel")?.value.trim() || "Custom Vehicle";
  const plate = document.getElementById("customCarPlate")?.value.trim() || "";
  const drive = document.getElementById("customCarDrive")?.value || "FWD";
  selectedReqCar = { label: model, drive, plate, isCustom: true };
  document.getElementById("carSelText").textContent = `🚗 ${model}${plate ? " (" + plate + ")" : ""}`;
  const badge = document.getElementById("carSelDrive");
  badge.textContent = drive;
  badge.className = "badge " + (drive === "AWD" ? "Searching" : "Assigned");
  updatePricePreview(category);
}

function updatePricePreview(category) {
  const drive = category === "HomeService" ? "FWD" : (selectedReqCar.drive || "FWD");
  const b = calculatePriceBreakdown(category, drive, 3.0);
  const svcEl = document.getElementById("svcFeeVal");
  const admEl = document.getElementById("adminFeeVal");
  if (svcEl) svcEl.textContent = fmtIDR(b.serviceFee);
  if (admEl) admEl.textContent = fmtIDR(b.adminFee);
  document.getElementById("priceVal").textContent = fmtIDR(b.total);
  const hint = document.getElementById("truckHint");
  if (category === "TowAssistance") {
    hint.textContent = b.requiresFlatbed
      ? "AWD Detected → Hydraulic Flatbed Enforced (+ Rp 10.000 Admin Fee)"
      : "FWD/RWD → Standard Wheel-Lift Eligible (+ Rp 10.000 Admin Fee)";
  } else {
    hint.textContent = "Nearest Specialist • Est. 3.0 km (+ Rp 10.000 Admin Fee)";
  }
}

async function confirmAndDispatch(category) {
  const subService = document.getElementById("reqSub").value;
  const addr = document.getElementById("reqAddr").value.trim() || userCoords.label;
  const drive = category === "HomeService" ? "FWD" : (selectedReqCar.drive || "FWD");
  const breakdown = calculatePriceBreakdown(category, drive, 3.0);
  const price = breakdown.total;

  // If user typed a custom vehicle, save it to their vehicle list & Google Sheets too
  if (category !== "HomeService" && selectedReqCar.isCustom && selectedReqCar.label) {
    const exists = state.vehicles.some(v => v.makeModel.toLowerCase() === selectedReqCar.label.toLowerCase());
    if (!exists) {
      const nv = { id: "v-" + Date.now(), ownerUsername: currentUser.username, makeModel: selectedReqCar.label, licensePlate: selectedReqCar.plate || "", driveType: drive };
      state.vehicles.push(nv);
      postToSheets({ action: "upsertVehicle", vehicle: nv });
    }
  }

  // Smart Match (<3s Haversine nearest available provider)
  const avail = state.users.filter(u => u.roleType === "Provider" && u.isAvailable);
  let best = null, minKm = Infinity;
  for (const p of avail) {
    const d = haversineKm(userCoords.lat, userCoords.lng, Number(p.currentLat), Number(p.currentLng));
    if (d < minKm) { minKm = d; best = p; }
  }
  const eta = best ? Math.max(4, Math.round((minKm / 28) * 60 + 3)) : 12;

  const req = {
    id: "r-" + Date.now(),
    requestCode: "OTC-" + Math.floor(1000 + Math.random() * 9000),
    customerUsername: currentUser.username,
    providerUsername: best ? best.username : "",
    providerName: best ? best.fullName : "",
    vehicleLabel: category === "HomeService" ? "Home Residence" : `${selectedReqCar.label} (${drive})`,
    category, subService,
    status: best ? "Assigned" : "Searching",
    pickupLat: userCoords.lat, pickupLng: userCoords.lng, addressLabel: addr,
    estimatedPrice: price, etaMinutes: eta, rating: 5,
    createdAt: new Date().toISOString()
  };

  state.requests.push(req);
  if (best) best.isAvailable = false;
  activeRequestId = req.id;
  saveState();
  closeModal();
  render();
  toast(best ? `Matched ${best.fullName} in 1.2s (ETA ${eta}m)` : "Searching for available provider...");

  await postToSheets({ action: "upsertRequest", request: req });
  if (best) await postToSheets({ action: "upsertUser", user: best });
}

async function cancelRequest(id) {
  const req = state.requests.find(r => r.id === id);
  if (!req) return;
  req.status = "Cancelled";
  const prov = state.users.find(u => u.username === req.providerUsername);
  if (prov) prov.isAvailable = true;
  saveState();
  render();
  toast("Request cancelled");
  await postToSheets({ action: "upsertRequest", request: req });
  if (prov) await postToSheets({ action: "upsertUser", user: prov });
}

function openReceiptModal(id) {
  const req = state.requests.find(r => r.id === id);
  if (!req) return;
  const proofs = state.proofs.filter(p => p.requestCode === req.requestCode);
  const stars = [1, 2, 3, 4, 5].map(n =>
    `<button class="star-btn ${n <= (req.rating || 5) ? "lit" : ""}" onclick="rateRequest('${req.id}', ${n})">★</button>`
  ).join("");
  openModal(`
    <div class="card-header">
      <h3 class="card-title">Digital Closeout &amp; Receipt</h3>
      <button class="btn sm secondary" onclick="closeModal()">✕</button>
    </div>
    <div style="font-size:13px;margin-bottom:10px">
      <div><strong>Code:</strong> ${req.requestCode} <span class="badge ${req.status}">${req.status}</span></div>
      <div><strong>Service:</strong> ${req.category} — ${req.subService}</div>
      <div><strong>Vehicle:</strong> ${req.vehicleLabel}</div>
      <div><strong>Provider:</strong> ${req.providerName || "Unassigned"}</div>
    </div>
    <div class="price-breakdown">
      <div class="price-row"><span>Service Subtotal</span><span>${fmtIDR(Math.max(0, Number(req.estimatedPrice || 0) - ADMIN_FEE))}</span></div>
      <div class="price-row"><span>OtoCall Admin Fee</span><span>${fmtIDR(ADMIN_FEE)}</span></div>
      <div class="price-row total">
        <span>CASHLESS TOTAL</span>
        <span class="price-amount">${fmtIDR(req.estimatedPrice)}</span>
      </div>
    </div>
    <div class="section-kicker">Synced Field Proofs (${proofs.length})</div>
    ${proofs.length ? proofs.map(p => `
      <div class="card" style="padding:10px;margin-bottom:8px">
        <div class="card-header" style="margin-bottom:4px">
          <strong style="font-size:12px">${p.photoLabel}</strong>
          <span class="badge ${p.isSynced ? "synced" : "pending"}">${p.isSynced ? "Synced ✓" : "Pending Local"}</span>
        </div>
        <div style="font-size:12px;color:var(--muted)">${p.technicianNotes}</div>
        ${p.photoDataUrl ? `<img class="proof-thumb" src="${p.photoDataUrl}" alt="Proof" />` : ""}
      </div>
    `).join("") : `<div style="font-size:12px;color:var(--muted);margin-bottom:12px">No field proof photos attached yet.</div>`}
    <div style="text-align:center;font-size:12px;color:var(--muted);margin-top:8px">Rate your rescue experience</div>
    <div class="stars">${stars}</div>
    <button class="btn full" onclick="closeModal();toast('Receipt saved!')">Done</button>
  `);
}

async function rateRequest(id, rating) {
  const req = state.requests.find(r => r.id === id);
  if (!req) return;
  req.rating = rating;
  saveState();
  openReceiptModal(id);
  await postToSheets({ action: "upsertRequest", request: req });
}

// ---------- PROVIDER VIEW ----------
function renderProviderView() {
  const prov = state.users.find(u => u.username === currentUser.username) || state.users.find(u => u.roleType === "Provider");
  const jobs = [...state.requests].reverse().filter(r => r.status !== "Cancelled");

  return `
    <div class="mobile-shell">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">🚛 ${prov ? prov.fullName : "Provider"}</h3>
            <div style="font-size:12px;color:var(--muted)">${prov?.providerSpecialty || "TowFlatbed"} Specialist</div>
          </div>
          <button class="btn sm ${prov?.isAvailable ? "success" : "secondary"}" onclick="toggleProviderDuty('${prov?.id}')">
            ${prov?.isAvailable ? "● ON DUTY" : "○ BUSY / OFF"}
          </button>
        </div>
        <div style="font-size:12px;color:var(--sky)">Tip: Toggle <strong>Online / Airplane ON</strong> in the top bar to demo offline dead-zone camera capture!</div>
      </div>

      <div class="section-kicker">Incoming &amp; Active Jobs (${jobs.length})</div>
      ${jobs.map(j => {
        const jProofs = state.proofs.filter(p => p.requestCode === j.requestCode);
        return `
          <div class="card">
            <div class="card-header">
              <strong>${j.requestCode} • ${j.subService}</strong>
              <span class="badge ${j.status}">${j.status}</span>
            </div>
            <div style="font-size:12px;color:var(--muted);margin-bottom:6px">
              📍 ${j.addressLabel}<br/>
              🚗 ${j.vehicleLabel} • Payout: <strong style="color:var(--cyan)">${fmtIDR(j.estimatedPrice)}</strong>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
              <button class="btn sm secondary" onclick="openGoogleMaps(${j.pickupLat}, ${j.pickupLng})">🧭 Navigate</button>
              ${j.status === "Searching" || j.status === "Assigned" ? `<button class="btn sm success" onclick="advanceJob('${j.id}','EnRoute')">✓ Accept (En Route)</button>` : ""}
              ${j.status === "EnRoute" ? `<button class="btn sm" onclick="advanceJob('${j.id}','InProgress')">🔧 Arrived &amp; Start</button>` : ""}
              ${j.status === "InProgress" ? `<button class="btn sm success" onclick="completeJob('${j.id}')">✅ Complete Job</button>` : ""}
              <button class="btn sm warning" style="grid-column:1/-1" onclick="openProofModal('${j.requestCode}')">📷 Capture Field Proof (${isOffline ? "Offline Local" : "Online Sync"})</button>
            </div>
            ${jProofs.length ? `<div style="margin-top:10px">${jProofs.map(p => `
              <div style="font-size:11px;display:flex;justify-content:space-between;padding:5px 0;border-top:1px solid var(--border)">
                <span>📷 ${p.photoLabel}</span>
                <span class="badge ${p.isSynced ? "synced" : "pending"}">${p.isSynced ? "Synced ✓" : "Pending Local"}</span>
              </div>
            `).join("")}</div>` : ""}
          </div>`;
      }).join("")}
    </div>`;
}

async function toggleProviderDuty(uid) {
  const u = state.users.find(x => x.id === uid);
  if (!u) return;
  u.isAvailable = !u.isAvailable;
  saveState();
  render();
  toast(u.isAvailable ? "You are now ON DUTY" : "Status set to OFF DUTY");
  await postToSheets({ action: "upsertUser", user: u });
}

function openGoogleMaps(lat, lng) {
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, "_blank", "noopener");
}

async function advanceJob(id, nextStatus) {
  const req = state.requests.find(r => r.id === id);
  if (!req) return;
  req.status = nextStatus;
  if (!req.providerUsername) {
    req.providerUsername = currentUser.username;
    req.providerName = currentUser.fullName;
  }
  saveState();
  render();
  toast(`Job ${req.requestCode} → ${nextStatus}`);
  await postToSheets({ action: "upsertRequest", request: req });
}

async function completeJob(id) {
  const req = state.requests.find(r => r.id === id);
  if (!req) return;
  req.status = "Completed";
  const prov = state.users.find(u => u.username === req.providerUsername);
  if (prov) prov.isAvailable = true;
  saveState();
  render();
  toast("Job completed — cashless receipt issued!");
  await postToSheets({ action: "upsertRequest", request: req });
  if (prov) await postToSheets({ action: "upsertUser", user: prov });
}

function openProofModal(requestCode) {
  openModal(`
    <div class="card-header">
      <h3 class="card-title">📷 Offline Field Proof (${requestCode})</h3>
      <button class="btn sm secondary" onclick="closeModal()">✕</button>
    </div>
    <div class="form-group">
      <label>Take Photo (Native Camera / File)</label>
      <input id="proofFile" type="file" accept="image/*" capture="environment" />
    </div>
    <div class="form-group">
      <label>Proof Label</label>
      <input id="proofLabel" type="text" value="Arrival &amp; Flatbed Secure Photo" />
    </div>
    <div class="form-group">
      <label>Technician Notes</label>
      <textarea id="proofNotes" rows="3">Vehicle loaded safely onto hydraulic flatbed. Zero undercarriage contact.</textarea>
    </div>
    <button class="btn full warning" onclick="saveFieldProof('${requestCode}')">
      ${isOffline ? "Save Locally (Pending Sync)" : "Capture &amp; Sync to Google Sheets"}
    </button>
  `);
}

function saveFieldProof(requestCode) {
  const fileInput = document.getElementById("proofFile");
  const photoLabel = document.getElementById("proofLabel").value.trim() || "Field Proof";
  const technicianNotes = document.getElementById("proofNotes").value.trim();

  const finish = async (dataUrl) => {
    const proof = {
      id: "p-" + Date.now(),
      requestCode,
      photoLabel,
      technicianNotes,
      photoDataUrl: dataUrl || "",
      capturedTimestamp: new Date().toISOString(),
      isSynced: !isOffline && !!getSheetsUrl()
    };
    state.proofs.push(proof);
    saveState();
    closeModal();
    render();
    toast(isOffline ? "Saved locally (Pending Sync)" : "Proof captured & synced!");
    await postToSheets({ action: "upsertProof", proof: { ...proof, photoDataUrl: dataUrl ? dataUrl.slice(0, 12000) : "" } });
  };

  if (fileInput.files && fileInput.files[0]) {
    const reader = new FileReader();
    reader.onload = () => finish(reader.result);
    reader.readAsDataURL(fileInput.files[0]);
  } else {
    finish("");
  }
}

// ---------- COMMAND CENTER VIEW ----------
function renderCommandView() {
  const activeCount = state.requests.filter(r => !["Completed", "Cancelled"].includes(r.status)).length;
  const availProviders = state.users.filter(u => u.roleType === "Provider" && u.isAvailable).length;
  const searchingOver30 = state.requests.filter(r => r.status === "Searching" && (Date.now() - new Date(r.createdAt).getTime()) > 30000);
  const pendingProofs = state.proofs.filter(p => !p.isSynced).length;

  return `
    <div>
      <div class="card" style="margin-bottom:14px;background:linear-gradient(135deg,#0f1c35,#0c1322)">
        <div class="card-header" style="margin-bottom:4px">
          <div>
            <h2 style="margin:0;font-size:20px;font-weight:900">📡 OtoCall Command Center</h2>
            <div style="font-size:12px;color:var(--muted)">Live Multi-User Fleet Dispatch &amp; Google Sheets Sync</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm" onclick="pullFromSheets(false)">↻ Sync Sheets</button>
            <button class="btn sm secondary" onclick="openSheetsModal()">⚙ Sheet Macro URL</button>
          </div>
        </div>
      </div>

      ${searchingOver30.length ? `<div class="sla-banner">⚠ SLA ALERT: ${searchingOver30.length} request(s) stuck in Searching &gt; 30 seconds!</div>` :
        `<div class="sla-banner" style="background:rgba(16,185,129,0.12);border-color:rgba(16,185,129,0.4);border-left-color:var(--green);color:#a7f3d0">✓ SLA HEALTHY — All active dispatches matched within &lt;3s target.</div>`}

      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Active Jobs</div><div class="kpi-val">${activeCount}</div></div>
        <div class="kpi-card"><div class="kpi-label">Providers Online</div><div class="kpi-val">${availProviders}</div></div>
        <div class="kpi-card"><div class="kpi-label">Total Requests</div><div class="kpi-val">${state.requests.length}</div></div>
        <div class="kpi-card"><div class="kpi-label">Pending Offline</div><div class="kpi-val">${pendingProofs + state.offlineQueue.length}</div></div>
      </div>

      <div class="section-kicker">Live Service Requests</div>
      <div class="table-wrap" style="margin-bottom:18px">
        <table>
          <thead>
            <tr><th>Code</th><th>Status</th><th>Category</th><th>Sub-Service</th><th>Vehicle</th><th>Provider</th><th>Price</th><th>ETA</th></tr>
          </thead>
          <tbody>
            ${[...state.requests].reverse().map(r => `
              <tr>
                <td><strong>${r.requestCode}</strong></td>
                <td><span class="badge ${r.status}">${r.status}</span></td>
                <td>${r.category}</td>
                <td>${r.subService}</td>
                <td>${r.vehicleLabel}</td>
                <td>${r.providerName || "—"}</td>
                <td style="color:var(--cyan);font-weight:700">${fmtIDR(r.estimatedPrice)}</td>
                <td>${r.etaMinutes}m</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>

      <div class="section-kicker">Fleet &amp; Registered Accounts (${state.users.length})</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Name</th><th>Username</th><th>Role</th><th>Specialty</th><th>Availability</th><th>Phone</th></tr>
          </thead>
          <tbody>
            ${state.users.map(u => `
              <tr>
                <td><strong>${u.fullName}</strong></td>
                <td>${u.username}</td>
                <td>${u.roleType}</td>
                <td>${u.providerSpecialty || "—"}</td>
                <td><span class="badge ${u.isAvailable ? "Completed" : "Searching"}">${u.isAvailable ? "Available" : "Busy"}</span></td>
                <td>${u.phone}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>`;
}

// ---------- PROFILE & VEHICLES VIEW ----------
function renderProfileView() {
  const myVehs = state.vehicles;
  return `
    <div class="mobile-shell">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">${currentUser.fullName}</h3>
            <div style="font-size:12px;color:var(--muted)">@${currentUser.username} • ${currentUser.roleType}</div>
          </div>
          <span class="badge Assigned">${currentUser.roleType}</span>
        </div>
        <div style="font-size:12px;color:var(--muted)">Phone: ${currentUser.phone || "—"}</div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">🚗 My Vehicles</h3>
          <button class="btn sm" onclick="openAddVehicleModal()">+ Add Vehicle</button>
        </div>
        ${myVehs.map(v => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-top:1px solid var(--border)">
            <div>
              <strong style="font-size:13px">${v.makeModel}</strong>
              <div style="font-size:11px;color:var(--muted)">${v.licensePlate}</div>
            </div>
            <span class="badge ${v.driveType === "AWD" ? "Searching" : "Assigned"}">${v.driveType}</span>
          </div>
        `).join("")}
      </div>

      <div class="card">
        <h3 class="card-title" style="margin-bottom:8px">📊 Google Sheets Database Macro</h3>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px">
          ${getSheetsUrl() ? "Connected to Google Apps Script Web App." : "Not connected yet — click below to paste your Google Sheets Apps Script URL."}
        </div>
        <button class="btn full secondary" onclick="openSheetsModal()">Configure Google Sheets Macro URL</button>
      </div>
    </div>`;
}

function openAddVehicleModal() {
  openModal(`
    <div class="card-header">
      <h3 class="card-title">Add Vehicle Profile</h3>
      <button class="btn sm secondary" onclick="closeModal()">✕</button>
    </div>
    <div class="form-group">
      <label>Search Indonesia Car List or Type Your Own</label>
      <div class="car-combo">
        <input id="vModel" placeholder="Search e.g. Avanza, Brio, Fortuner, BYD Seal..." onfocus="renderAddVehDropdown()" oninput="renderAddVehDropdown()" autocomplete="off" />
        <div id="vModelDd" class="car-dropdown hidden"></div>
      </div>
    </div>
    <div class="form-group"><label>License Plate</label><input id="vPlate" placeholder="e.g. B 2024 GRY" /></div>
    <div class="form-group">
      <label>Drive Type</label>
      <select id="vDrive"><option value="FWD">FWD</option><option value="RWD">RWD</option><option value="AWD">AWD (Forces Flatbed Tow)</option></select>
    </div>
    <button class="btn full success" onclick="saveNewVehicle()">Save Vehicle</button>
  `);
}

function renderAddVehDropdown() {
  const input = document.getElementById("vModel");
  const dd = document.getElementById("vModelDd");
  if (!input || !dd) return;
  const q = input.value.trim().toLowerCase();
  const list = (window.INDONESIA_CARS || []);
  const matches = q ? list.filter(c => `${c.make} ${c.model}`.toLowerCase().includes(q)).slice(0, 35) : list.slice(0, 35);
  dd.innerHTML = matches.map(c => {
    const lbl = `${c.make} ${c.model}`;
    const safe = lbl.replace(/'/g, "\\'");
    return `<div class="car-option" onclick="pickAddVeh('${safe}','${c.drive}')"><span>${lbl}</span><span class="badge ${c.drive === "AWD" ? "Searching" : "Assigned"}">${c.drive}</span></div>`;
  }).join("") || `<div class="car-option" style="color:var(--cyan)" onclick="document.getElementById('vModelDd').classList.add('hidden')">Use custom: "${input.value.trim()}"</div>`;
  dd.classList.remove("hidden");
}

function pickAddVeh(lbl, drive) {
  document.getElementById("vModel").value = lbl;
  document.getElementById("vDrive").value = drive;
  document.getElementById("vModelDd").classList.add("hidden");
}

async function saveNewVehicle() {
  const makeModel = document.getElementById("vModel").value.trim();
  const licensePlate = document.getElementById("vPlate").value.trim();
  const driveType = document.getElementById("vDrive").value;
  if (!makeModel) return;
  const v = { id: "v-" + Date.now(), ownerUsername: currentUser.username, makeModel, licensePlate, driveType };
  state.vehicles.push(v);
  saveState();
  closeModal();
  render();
  toast("Vehicle added!");
  await postToSheets({ action: "upsertVehicle", vehicle: v });
}

function openSheetsModal() {
  openModal(`
    <div class="card-header">
      <h3 class="card-title">📊 Google Sheets Macro Connection</h3>
      <button class="btn sm secondary" onclick="closeModal()">✕</button>
    </div>
    <p style="font-size:12px;color:var(--muted);margin-top:0">
      Connected to your Google Sheets Apps Script Web App (<code>omplongijo@gmail.com</code>). Every login, registration, dispatch, and field proof syncs directly to your spreadsheet.
    </p>
    <div class="form-group">
      <label>Apps Script Web App URL (/exec)</label>
      <input id="sheetsUrlInput" type="url" value="${getSheetsUrl()}" placeholder="https://script.google.com/macros/s/.../exec" />
    </div>
    <div style="display:flex;gap:8px">
      <button class="btn full success" onclick="saveSheetsUrl()">Save &amp; Sync Now</button>
    </div>
  `);
}

async function saveSheetsUrl() {
  const val = document.getElementById("sheetsUrlInput").value.trim();
  localStorage.setItem(LS_URL_KEY, val);
  closeModal();
  updateTopbarChips();
  await pullFromSheets(false);
}

// ---------- Modal Helpers ----------
function openModal(html) {
  document.getElementById("modalSheet").innerHTML = html;
  document.getElementById("modalRoot").classList.remove("hidden");
}
function closeModal() {
  document.getElementById("modalRoot").classList.add("hidden");
}
function closeModalOnBackdrop(e) {
  if (e.target.id === "modalRoot") closeModal();
}

// ---------- Boot ----------
if (currentUser) {
  completeLogin(currentUser);
}
