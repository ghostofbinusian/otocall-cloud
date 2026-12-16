/**
 * OtoCall — Google Sheets Database Backend (Apps Script Web App / Macro)
 * Deploy as Web App: Execute as "Me" (omplongijo@gmail.com), Who has access: "Anyone"
 */

const SHEETS_SCHEMA = {
  Users: [
    "id", "username", "password", "fullName", "phone",
    "roleType", "providerSpecialty", "currentLat", "currentLng", "isAvailable"
  ],
  Vehicles: [
    "id", "ownerUsername", "makeModel", "licensePlate", "driveType"
  ],
  ServiceRequests: [
    "id", "requestCode", "customerUsername", "providerUsername", "providerName",
    "vehicleLabel", "category", "subService", "status", "pickupLat", "pickupLng",
    "addressLabel", "estimatedPrice", "etaMinutes", "rating", "createdAt"
  ],
  JobProofs: [
    "id", "requestCode", "technicianNotes", "photoLabel", "photoDataUrl",
    "capturedTimestamp", "isSynced"
  ]
};

function getOrCreateSheet(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    const headers = SHEETS_SCHEMA[name];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#0f172a").setFontColor("#38bdf8");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function setupDatabase() {
  Object.keys(SHEETS_SCHEMA).forEach(getOrCreateSheet);
  const usersSheet = getOrCreateSheet("Users");
  if (usersSheet.getLastRow() <= 1) {
    usersSheet.getRange(2, 1, 5, 10).setValues([
      ["u-1", "budi.customer", "OtoCallDemo2026", "Budi Santoso", "+62-812-3456-7890", "Customer", "", -6.2088, 106.8456, true],
      ["u-2", "rizky.flatbed", "OtoCallDemo2026", "Rizky Pratama", "+62-813-9001-1122", "Provider", "TowFlatbed", -6.1944, 106.8229, true],
      ["u-3", "agus.roadside", "OtoCallDemo2026", "Agus Wijaya", "+62-813-9002-3344", "Provider", "Roadside", -6.2215, 106.8510, true],
      ["u-4", "dedi.home", "OtoCallDemo2026", "Dedi Kurniawan", "+62-813-9003-5566", "Provider", "HomeElectrical", -6.2150, 106.8300, true],
      ["u-5", "siti.admin", "OtoCallAdmin2026", "Siti Admin", "+62-811-0000-0001", "Dispatcher", "", -6.2088, 106.8456, true]
    ]);
  }
  const vehSheet = getOrCreateSheet("Vehicles");
  if (vehSheet.getLastRow() <= 1) {
    vehSheet.getRange(2, 1, 2, 5).setValues([
      ["v-1", "budi.customer", "2022 Subaru WRX", "B 1997 WRX", "AWD"],
      ["v-2", "budi.customer", "1997 Honda Civic EK", "B 1997 EK", "FWD"]
    ]);
  }
  const reqSheet = getOrCreateSheet("ServiceRequests");
  if (reqSheet.getLastRow() <= 1) {
    reqSheet.getRange(2, 1, 1, 16).setValues([
      [
        "r-1001", "OTC-1001", "budi.customer", "rizky.flatbed", "Rizky Pratama",
        "2022 Subaru WRX (AWD)", "TowAssistance", "Flatbed Tow (AWD Auto-Selected)",
        "Assigned", -6.2088, 106.8456, "Jl. Jend. Sudirman Kav. 52, Jakarta",
        350000, 9, 5, new Date().toISOString()
      ]
    ]);
  }
}

function sheetToObjects(name) {
  const sheet = getOrCreateSheet(name);
  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  const headers = data[0];
  return data.slice(1).filter(r => r[0] !== "").map(row => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = row[i]; });
    return obj;
  });
}

function upsertRow(name, obj) {
  const sheet = getOrCreateSheet(name);
  const headers = SHEETS_SCHEMA[name];
  const data = sheet.getDataRange().getValues();
  const rowVals = headers.map(h => obj[h] !== undefined && obj[h] !== null ? obj[h] : "");
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(obj.id)) {
      sheet.getRange(i + 1, 1, 1, headers.length).setValues([rowVals]);
      return;
    }
  }
  sheet.appendRow(rowVals);
}

function jsonOut(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getAllState() {
  setupDatabase();
  return {
    ok: true,
    syncedAt: new Date().toISOString(),
    users: sheetToObjects("Users"),
    vehicles: sheetToObjects("Vehicles"),
    requests: sheetToObjects("ServiceRequests"),
    proofs: sheetToObjects("JobProofs")
  };
}

function doGet(e) {
  try {
    return jsonOut(getAllState());
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    setupDatabase();
    const body = JSON.parse(e.postData.contents || "{}");
    const action = body.action || "";

    if (action === "register") {
      const u = body.user || {};
      const existing = sheetToObjects("Users").find(x => String(x.username).toLowerCase() === String(u.username).toLowerCase());
      if (existing) {
        return jsonOut({ ok: false, error: "Username already exists." });
      }
      u.id = u.id || ("u-" + Date.now());
      upsertRow("Users", u);
      return jsonOut({ ok: true, user: u, state: getAllState() });
    }

    if (action === "login") {
      const users = sheetToObjects("Users");
      const found = users.find(
        x => String(x.username).toLowerCase() === String(body.username || "").toLowerCase() &&
             String(x.password) === String(body.password || "")
      );
      if (!found) {
        return jsonOut({ ok: false, error: "Invalid username or password." });
      }
      return jsonOut({ ok: true, user: found, state: getAllState() });
    }

    if (action === "upsertUser") {
      upsertRow("Users", body.user);
      return jsonOut({ ok: true, state: getAllState() });
    }

    if (action === "upsertVehicle") {
      upsertRow("Vehicles", body.vehicle);
      return jsonOut({ ok: true, state: getAllState() });
    }

    if (action === "upsertRequest") {
      upsertRow("ServiceRequests", body.request);
      return jsonOut({ ok: true, state: getAllState() });
    }

    if (action === "upsertProof") {
      const proof = body.proof || {};
      proof.isSynced = true;
      upsertRow("JobProofs", proof);
      return jsonOut({ ok: true, state: getAllState() });
    }

    if (action === "seed") {
      return jsonOut(getAllState());
    }

    return jsonOut({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}
