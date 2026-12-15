/**
 * Server-authoritative pricing catalog for VITALDESK consultations, lab diagnostics, and medicines.
 */
const APPOINTMENT_FEE_INR = 500;
const LAB_BOOKING_FEE_INR = 1200;

const MEDICINE_CATALOG = {
    "Paracetamol": { price: 50, category: "Pain Relief" },
    "Aspirin": { price: 87, category: "Anti-inflammatory" },
    "Ibuprofen": { price: 70, category: "Anti-pain" },
    "Amoxicillin": { price: 80, category: "Antibiotic" },
    "Cetirizine": { price: 57, category: "Allergy Relief" },
    "Azithromycin": { price: 67, category: "Antibiotic" },
    "Dextromethorphan": { price: 60, category: "Cough Suppressant" },
    "Lisinopril": { price: 69, category: "Blood Pressure Control" },
    "Metformin": { price: 57, category: "Diabetes Management" },
    "Simvastatin": { price: 80, category: "Cholesterol Control" }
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

module.exports = {
    APPOINTMENT_FEE_INR,
    LAB_BOOKING_FEE_INR,
    MEDICINE_CATALOG,
    getMedicinePrice
};
