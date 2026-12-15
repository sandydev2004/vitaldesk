const { getDatabase, isFirebaseAdminReady } = require("../firebaseAdmin");

/**
 * Server-authoritative pricing catalog for VITALDESK consultations, lab diagnostics, and medicines.
 * Reads live Admin CMS prices from Realtime Database when configured, with safe static fallback.
 */
const APPOINTMENT_FEE_INR = 500;
const LAB_BOOKING_FEE_INR = 1200;

const MEDICINE_CATALOG = {
    "Paracetamol": { price: 50, category: "Pain Relief", requiresPrescription: false },
    "Aspirin": { price: 87, category: "Anti-inflammatory", requiresPrescription: false },
    "Ibuprofen": { price: 70, category: "Anti-pain", requiresPrescription: false },
    "Amoxicillin": { price: 80, category: "Antibiotic", requiresPrescription: true },
    "Cetirizine": { price: 57, category: "Allergy Relief", requiresPrescription: false },
    "Azithromycin": { price: 67, category: "Antibiotic", requiresPrescription: true },
    "Dextromethorphan": { price: 60, category: "Cough Suppressant", requiresPrescription: false },
    "Lisinopril": { price: 69, category: "Blood Pressure Control", requiresPrescription: true },
    "Metformin": { price: 57, category: "Diabetes Management", requiresPrescription: true },
    "Simvastatin": { price: 80, category: "Cholesterol Control", requiresPrescription: true }
};

function getMedicinePrice(medicineName) {
    const clean = String(medicineName || "").trim();
    if (!clean) return 50;
    const direct = MEDICINE_CATALOG[clean];
    if (direct) return direct.price;
    const lower = clean.toLowerCase();
    const matchedKey = Object.keys(MEDICINE_CATALOG).find((k) => k.toLowerCase() === lower);
    return matchedKey ? MEDICINE_CATALOG[matchedKey].price : 50;
}

async function resolveMedicineEntry(medicineName) {
    const clean = String(medicineName || "").trim();
    const lower = clean.toLowerCase();

    if (isFirebaseAdminReady()) {
        try {
            const snap = await getDatabase().ref("cms/medicines").once("value");
            if (snap.exists()) {
                let matched = null;
                snap.forEach((child) => {
                    const item = child.val();
                    if (!item || typeof item !== "object") return;
                    if (String(item.id || child.key) === clean || String(item.name || "").trim().toLowerCase() === lower) {
                        matched = { id: item.id || child.key, ...item };
                    }
                });
                if (matched) {
                    const numericPrice = Number(matched.price);
                    return {
                        id: matched.id,
                        name: matched.name || clean,
                        price: Number.isFinite(numericPrice) && numericPrice > 0 ? Math.round(numericPrice) : getMedicinePrice(clean),
                        category: matched.category || "General Medicine",
                        requiresPrescription: Boolean(matched.requiresPrescription),
                        availability: matched.availability || "In Stock",
                        active: matched.active !== false
                    };
                }
            }
        } catch (_) {
            // Fall back safely to static baseline catalog
        }
    }

    const staticKey = Object.keys(MEDICINE_CATALOG).find((k) => k.toLowerCase() === lower);
    if (staticKey) {
        const entry = MEDICINE_CATALOG[staticKey];
        return {
            name: staticKey,
            price: entry.price,
            category: entry.category,
            requiresPrescription: Boolean(entry.requiresPrescription),
            availability: "In Stock",
            active: true
        };
    }

    return {
        name: clean || "Paracetamol",
        price: 50,
        category: "General Medicine",
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    };
}

async function getLiveMedicineCatalogMap() {
    const map = { ...MEDICINE_CATALOG };
    if (!isFirebaseAdminReady()) return map;
    try {
        const snap = await getDatabase().ref("cms/medicines").once("value");
        if (snap.exists()) {
            const liveMap = {};
            snap.forEach((child) => {
                const item = child.val();
                if (!item || typeof item !== "object" || item.active === false) return;
                const price = Number(item.price);
                if (item.name && Number.isFinite(price) && price > 0) {
                    liveMap[item.name] = {
                        price: Math.round(price),
                        category: item.category || "Medicine",
                        requiresPrescription: Boolean(item.requiresPrescription),
                        availability: item.availability || "In Stock"
                    };
                }
            });
            if (Object.keys(liveMap).length > 0) return liveMap;
        }
    } catch (_) {}
    return map;
}

async function resolveDoctorConsultationFee({ doctorId = "", doctorUid = "", doctorName = "" } = {}) {
    if (isFirebaseAdminReady()) {
        try {
            const snap = await getDatabase().ref("cms/doctors").once("value");
            if (snap.exists()) {
                const lowerName = String(doctorName || "").trim().toLowerCase();
                let matched = null;
                snap.forEach((child) => {
                    const doc = child.val();
                    if (!doc || typeof doc !== "object") return;
                    const cid = String(doc.id || child.key);
                    if (
                        (doctorId && cid === doctorId) ||
                        (doctorUid && doc.doctorUid === doctorUid) ||
                        (lowerName && String(doc.name || "").trim().toLowerCase() === lowerName)
                    ) {
                        matched = { id: cid, ...doc };
                    }
                });
                if (matched) {
                    const fee = Number(matched.consultationFee);
                    if (Number.isFinite(fee) && fee > 0) {
                        return {
                            feeInr: Math.round(fee),
                            doctorProfile: matched
                        };
                    }
                }
            }
        } catch (_) {}
    }
    return { feeInr: APPOINTMENT_FEE_INR, doctorProfile: null };
}

module.exports = {
    APPOINTMENT_FEE_INR,
    LAB_BOOKING_FEE_INR,
    MEDICINE_CATALOG,
    getMedicinePrice,
    resolveMedicineEntry,
    getLiveMedicineCatalogMap,
    resolveDoctorConsultationFee
};
