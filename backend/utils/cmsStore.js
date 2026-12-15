const { FieldValue, ServerValue, getDatabase, getFirestore, isFirebaseAdminReady } = require("../firebaseAdmin");
const legacyMedicineImages = require("./legacyMedicineImages.json");

const CMS_CONTENT_SECTIONS = new Set(["facilities", "faqs", "testimonials", "notices", "gallery"]);
const DEFAULT_DOCTOR_IMAGE = "https://cdn-icons-png.flaticon.com/512/3774/3774299.png";
const DEFAULT_MEDICINE_IMAGE = "https://cdn-icons-png.flaticon.com/512/883/883407.png";
const DEFAULT_SERVICE_IMAGE = "https://cdn-icons-png.flaticon.com/512/2966/2966327.png";

function sanitizeText(value, maxLen = 200) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

function sanitizeImageUrl(value, fallback = "") {
    if (typeof value !== "string") return fallback;
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed.slice(0, 1200);
    }
    if (/^\/api\/public\/cms\/media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(trimmed)) {
        return trimmed;
    }
    if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed) && trimmed.length <= 2000000) {
        return trimmed;
    }
    return fallback;
}

function normalizeSlugKey(value, prefix = "item") {
    const base = String(value || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40);
    return `${prefix}_${base || "entry"}_${Date.now().toString(36)}`;
}

const DEFAULT_CMS_DOCTORS = {
    doc_john_doe: {
        id: "doc_john_doe",
        name: "Dr. John Doe",
        profileImage: "https://tse3.mm.bing.net/th/id/OIP.PBPYVES_vO2MW-UMqpAXQgHaHa?pid=Api&P=0&h=180",
        specialization: "Cardiologist",
        qualification: "MBBS, MD, DM (Cardiology)",
        experience: "12 Years",
        consultationFee: 500,
        availability: "Available",
        availableDays: "Mon–Fri",
        timing: "10:00 AM – 2:00 PM",
        slots: ["10:00 AM", "11:00 AM", "12:00 PM", "01:00 PM"],
        description: "Senior interventional cardiologist specializing in preventive heart care, ECG diagnostics, and hypertension management.",
        contactInfo: "OPD Wing A, Room 104 • +91 9876543211",
        active: true,
        doctorUid: null
    },
    doc_aysha_khan: {
        id: "doc_aysha_khan",
        name: "Dr. Aysha Khan",
        profileImage: "https://tse1.mm.bing.net/th/id/OIP.ADpkiHRta4KsXkdye6a8IwHaHa?pid=Api&P=0&h=180",
        specialization: "Neurologist",
        qualification: "MBBS, MD, DM (Neurology)",
        experience: "10 Years",
        consultationFee: 500,
        availability: "Available",
        availableDays: "Mon–Sat",
        timing: "11:00 AM – 4:00 PM",
        slots: ["11:00 AM", "12:30 PM", "02:00 PM", "03:30 PM"],
        description: "Neurology specialist treating migraine, stroke rehabilitation, epilepsy, and nerve disorders.",
        contactInfo: "Neurology Floor 2, Room 202 • +91 9876543212",
        active: true,
        doctorUid: null
    },
    doc_mark_lee: {
        id: "doc_mark_lee",
        name: "Dr. Mark Lee",
        profileImage: "https://tse4.mm.bing.net/th/id/OIP.A49lx_97L7fV7S_f3k_maQHaHa?pid=Api&P=0&h=180",
        specialization: "Dermatologist",
        qualification: "MBBS, MD (Dermatology)",
        experience: "8 Years",
        consultationFee: 500,
        availability: "Available",
        availableDays: "Tue–Sun",
        timing: "9:00 AM – 1:00 PM",
        slots: ["09:00 AM", "10:00 AM", "11:30 AM", "12:30 PM"],
        description: "Clinical dermatologist offering skin allergy treatment, laser dermatology, and pediatric skin care.",
        contactInfo: "Care Block B, Room 109 • +91 9876543213",
        active: true,
        doctorUid: null
    },
    doc_lisa_ray: {
        id: "doc_lisa_ray",
        name: "Dr. Lisa Ray",
        profileImage: "https://static.vecteezy.com/system/resources/previews/027/394/886/original/doctor-lady-friendly-smiling-arms-crossed-png.png",
        specialization: "Orthopedist",
        qualification: "MBBS, MS (Orthopedics)",
        experience: "11 Years",
        consultationFee: 500,
        availability: "Available",
        availableDays: "Mon–Fri",
        timing: "3:00 PM – 7:00 PM",
        slots: ["03:00 PM", "04:00 PM", "05:30 PM", "06:30 PM"],
        description: "Orthopedic & joint care specialist focused on sports injuries, fracture management, and physiotherapy planning.",
        contactInfo: "Ortho Center, Room 305 • +91 9876543214",
        active: true,
        doctorUid: null
    }
};

const DEFAULT_CMS_MEDICINES = {
    med_paracetamol: {
        id: "med_paracetamol",
        name: "Paracetamol",
        category: "Pain Relief",
        price: 50,
        description: "Fever reducer and mild-to-moderate pain relief tablets (500 mg strip).",
        imageUrl: legacyMedicineImages.Paracetamol || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    },
    med_aspirin: {
        id: "med_aspirin",
        name: "Aspirin",
        category: "Anti-inflammatory",
        price: 87,
        description: "Anti-inflammatory analgesic and doctor-advised cardiovascular support.",
        imageUrl: legacyMedicineImages.Aspirin || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    },
    med_ibuprofen: {
        id: "med_ibuprofen",
        name: "Ibuprofen",
        category: "Anti-pain",
        price: 70,
        description: "NSAID pain and swelling relief tablets for headache and joint discomfort.",
        imageUrl: legacyMedicineImages.Ibuprofen || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    },
    med_amoxicillin: {
        id: "med_amoxicillin",
        name: "Amoxicillin",
        category: "Antibiotic",
        price: 80,
        description: "Prescription broad-spectrum antibiotic capsules. Valid doctor Rx required.",
        imageUrl: legacyMedicineImages.Amoxicillin || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: true,
        availability: "In Stock",
        active: true
    },
    med_cetirizine: {
        id: "med_cetirizine",
        name: "Cetirizine",
        category: "Allergy Relief",
        price: 57,
        description: "Fast-acting antihistamine for seasonal allergies, sneezing, and hives.",
        imageUrl: legacyMedicineImages.Cetirizine || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    },
    med_azithromycin: {
        id: "med_azithromycin",
        name: "Azithromycin",
        category: "Antibiotic",
        price: 67,
        description: "Prescription antibiotic course for respiratory infections. Valid Rx required.",
        imageUrl: legacyMedicineImages.Azithromycin || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: true,
        availability: "In Stock",
        active: true
    },
    med_dextromethorphan: {
        id: "med_dextromethorphan",
        name: "Dextromethorphan",
        category: "Cough Suppressant",
        price: 60,
        description: "Dry cough suppressant oral syrup for soothing throat irritation.",
        imageUrl: legacyMedicineImages.Dextromethorphan || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: false,
        availability: "In Stock",
        active: true
    },
    med_lisinopril: {
        id: "med_lisinopril",
        name: "Lisinopril",
        category: "Blood Pressure Control",
        price: 69,
        description: "Prescription ACE inhibitor for blood pressure management. Valid Rx required.",
        imageUrl: legacyMedicineImages.Lisinopril || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: true,
        availability: "In Stock",
        active: true
    },
    med_metformin: {
        id: "med_metformin",
        name: "Metformin",
        category: "Diabetes Management",
        price: 57,
        description: "Prescription glycemic control medication for Type 2 diabetes. Valid Rx required.",
        imageUrl: legacyMedicineImages.Metformin || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: true,
        availability: "In Stock",
        active: true
    },
    med_simvastatin: {
        id: "med_simvastatin",
        name: "Simvastatin",
        category: "Cholesterol Control",
        price: 80,
        description: "Prescription statin therapy for cholesterol control. Valid Rx required.",
        imageUrl: legacyMedicineImages.Simvastatin || DEFAULT_MEDICINE_IMAGE,
        requiresPrescription: true,
        availability: "In Stock",
        active: true
    }
};

const DEFAULT_CMS_SERVICES = {
    srv_emergency_care: {
        id: "srv_emergency_care",
        name: "Emergency Care",
        category: "Trauma & ICU",
        description: "24/7 emergency triage, trauma stabilization, cardiac critical care, and immediate physician attention.",
        imageUrl: "https://images.pexels.com/photos/263402/pexels-photo-263402.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "abmbulce.html",
        actionLabel: "Request Emergency Help",
        feeLabel: "24/7 Triage",
        active: true
    },
    srv_laboratory_tests: {
        id: "srv_laboratory_tests",
        name: "Laboratory Tests",
        category: "Diagnostics",
        description: "NABL-grade Blood Count, Thyroid Profiling, Diabetes Panels, and Lipid Screening with digital reports.",
        imageUrl: "https://images.pexels.com/photos/6823336/pexels-photo-6823336.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "lab.html",
        actionLabel: "Book Lab Test",
        feeLabel: "₹1200 Standard",
        active: true
    },
    srv_ambulance_service: {
        id: "srv_ambulance_service",
        name: "Ambulance Service",
        category: "Rapid Dispatch",
        description: "GPS-tracked ALS/BLS emergency ambulance dispatch directly from the VITALDESK portal or 102 helpline.",
        imageUrl: "https://images.pexels.com/photos/263337/pexels-photo-263337.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "abmbulce.html",
        actionLabel: "Call Ambulance",
        feeLabel: "24/7 Dispatch",
        active: true
    },
    srv_online_consultation: {
        id: "srv_online_consultation",
        name: "Online Consultation",
        category: "Telemedicine",
        description: "Private HD video consultations with verified VITALDESK doctors synced to your appointment records.",
        imageUrl: "https://images.pexels.com/photos/4033148/pexels-photo-4033148.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "viedo.html",
        actionLabel: "Join Consultation",
        feeLabel: "₹500 Onwards",
        active: true
    },
    srv_pharmacy: {
        id: "srv_pharmacy",
        name: "Pharmacy",
        category: "24/7 Medicines",
        description: "Verified hospital pharmacy delivering OTC essentials and prescription-verified medicines to your home.",
        imageUrl: "https://images.pexels.com/photos/3683074/pexels-photo-3683074.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "medician.html",
        actionLabel: "Order Medicine",
        feeLabel: "Doorstep Delivery",
        active: true
    },
    srv_health_checkup: {
        id: "srv_health_checkup",
        name: "Health Checkup",
        category: "Preventive Care",
        description: "Full-body preventive screenings, specialist doctor consultations, and personalized wellness reviews.",
        imageUrl: "https://images.pexels.com/photos/4386466/pexels-photo-4386466.jpeg?auto=compress&cs=tinysrgb&w=600",
        actionLink: "book1.html",
        actionLabel: "Schedule Checkup",
        feeLabel: "₹500 Consultation",
        active: true
    }
};

const DEFAULT_CMS_SITE_CONTENT = {
    heroBanner: {
        title: "VITALDESK",
        subtitle: "The hospital you trust to care for those you love.",
        announcementBanner: "24/7 Emergency Care, Verified Doctors, Digital Lab Reports & Pharmacy Delivery Available",
        announcementActive: true,
        ctaPrimaryText: "Book Now",
        ctaSecondaryText: "Order Medicine"
    },
    about: {
        heading: "About VITALDESK Hospital",
        description: "VITALDESK integrates experienced medical specialists, 24/7 emergency ambulance response, certified laboratory diagnostics, and a prescription-verified pharmacy under one unified hospital system.",
        mission: "Safe, transparent, and patient-first care powered by real-time digital health records.",
        active: true
    },
    contact: {
        hospitalName: "VITALDESK Hospital",
        address: "123, AJ Street, Hyderabad",
        phone: "+91 9876543210",
        email: "support@doctery.com",
        workingHours: "OPD: Mon–Sat 8:00 AM – 8:00 PM | Emergency & Ambulance: 24/7",
        emergencyPhone: "102",
        active: true
    }
};

const DEFAULT_CMS_CONTENT_ITEMS = {
    facilities: {
        fac_icu: {
            id: "fac_icu",
            section: "facilities",
            title: "24/7 Trauma & ICU Wing",
            subtitle: "Critical Care",
            body: "Continuous cardiac monitoring, ventilator beds, and dedicated critical care specialists round the clock.",
            imageUrl: "",
            published: true,
            sortOrder: 1
        },
        fac_labs: {
            id: "fac_labs",
            section: "facilities",
            title: "Certified Diagnostic Lab",
            subtitle: "Rapid Results",
            body: "Automated hematology, thyroid, lipid, and metabolic panels tracked online in your patient portal.",
            imageUrl: "",
            published: true,
            sortOrder: 2
        },
        fac_pharmacy: {
            id: "fac_pharmacy",
            section: "facilities",
            title: "Verified Hospital Pharmacy",
            subtitle: "Rx Safety",
            body: "Prescription verification required for antibiotics and chronic care drugs before dispatch.",
            imageUrl: "",
            published: true,
            sortOrder: 3
        }
    },
    notices: {
        not_opd_hours: {
            id: "not_opd_hours",
            section: "notices",
            title: "Extended Weekend Specialist Clinics",
            subtitle: "Health Notice",
            body: "Neurology and Dermatology outpatient consultations are open Saturday and Sunday mornings. Check Doctor Schedule for live slots.",
            imageUrl: "",
            published: true,
            sortOrder: 1
        },
        not_rx_safety: {
            id: "not_rx_safety",
            section: "notices",
            title: "Prescription Verification Reminder",
            subtitle: "Pharmacy Policy",
            body: "Please upload your doctor's valid prescription before ordering Antibiotics, Blood Pressure, Diabetes, or Cholesterol medications.",
            imageUrl: "",
            published: true,
            sortOrder: 2
        }
    },
    faqs: {
        faq_book: {
            id: "faq_book",
            section: "faqs",
            title: "How do I book an appointment with a specialist?",
            subtitle: "Appointments",
            body: "Open Expert Doctors or Book Appointment, pick your preferred doctor, date, and available time slot, and confirm via Razorpay.",
            imageUrl: "",
            published: true,
            sortOrder: 1
        },
        faq_rx: {
            id: "faq_rx",
            section: "faqs",
            title: "Why do some medicines ask for a prescription?",
            subtitle: "Pharmacy Safety",
            body: "Antibiotics and chronic-condition drugs require an uploaded doctor prescription so our pharmacists can dispense medications safely.",
            imageUrl: "",
            published: true,
            sortOrder: 2
        },
        faq_video: {
            id: "faq_video",
            section: "faqs",
            title: "How can I join my online video consultation?",
            subtitle: "Telemedicine",
            body: "Once your appointment is booked, open My Appointments and click Join Video to enter your private consultation room.",
            imageUrl: "",
            published: true,
            sortOrder: 3
        }
    },
    testimonials: {
        test_1: {
            id: "test_1",
            section: "testimonials",
            title: "Seamless Appointment & Video Consultation",
            subtitle: "Ananya R. • Patient",
            body: "Checking doctor schedules and joining my follow-up consultation online saved hours of travel time.",
            imageUrl: "",
            published: true,
            sortOrder: 1
        },
        test_2: {
            id: "test_2",
            section: "testimonials",
            title: "Fast Lab Booking & Prescription Tracking",
            subtitle: "Karthik M. • Patient",
            body: "My lab test booking, payment receipt, and prescription records are all organized in one place.",
            imageUrl: "",
            published: true,
            sortOrder: 2
        }
    },
    gallery: {
        gal_1: {
            id: "gal_1",
            section: "gallery",
            title: "Modern Diagnostics & Clinical Care",
            subtitle: "VITALDESK Campus",
            body: "Equipped with automated diagnostics and patient-friendly consultation suites.",
            imageUrl: "https://images.pexels.com/photos/263402/pexels-photo-263402.jpeg?auto=compress&cs=tinysrgb&w=600",
            published: true,
            sortOrder: 1
        },
        gal_2: {
            id: "gal_2",
            section: "gallery",
            title: "Specialist Outpatient Consultations",
            subtitle: "Expert Care",
            body: "Dedicated cardiology, neurology, dermatology, and orthopedic consultation bays.",
            imageUrl: "https://images.pexels.com/photos/4386466/pexels-photo-4386466.jpeg?auto=compress&cs=tinysrgb&w=600",
            published: true,
            sortOrder: 2
        },
        gal_3: {
            id: "gal_3",
            section: "gallery",
            title: "Verified Hospital Pharmacy",
            subtitle: "Safe Medication",
            body: "Quality-checked pharmacy fulfillment with strict prescription safety checks.",
            imageUrl: "https://images.pexels.com/photos/3683074/pexels-photo-3683074.jpeg?auto=compress&cs=tinysrgb&w=600",
            published: true,
            sortOrder: 3
        }
    }
};

function objectMapToList(val) {
    if (!val || typeof val !== "object") return [];
    return Object.entries(val)
        .filter(([, v]) => v && typeof v === "object")
        .map(([key, item]) => ({ id: item.id || key, ...item }));
}

let seedPromise = null;

async function ensureCmsInitialized() {
    if (!isFirebaseAdminReady()) return;
    if (seedPromise) return seedPromise;

    seedPromise = (async () => {
        try {
            const rtdb = getDatabase();
            const [seededSnap, doctorsSnap, medicinesSnap, servicesSnap, siteSnap, itemsSnap] = await Promise.all([
                rtdb.ref("cms/_seeded").once("value"),
                rtdb.ref("cms/doctors").once("value"),
                rtdb.ref("cms/medicines").once("value"),
                rtdb.ref("cms/services").once("value"),
                rtdb.ref("cms/site_content").once("value"),
                rtdb.ref("cms/content_items").once("value")
            ]);

            const seededFlags = seededSnap.exists() ? (seededSnap.val() || {}) : {};
            const writes = [];

            if (!seededFlags.doctors && !doctorsSnap.exists()) {
                writes.push(rtdb.ref("cms/doctors").set(DEFAULT_CMS_DOCTORS));
                writes.push(rtdb.ref("cms/_seeded/doctors").set(true));
            }
            if (!seededFlags.medicines && !medicinesSnap.exists()) {
                writes.push(rtdb.ref("cms/medicines").set(DEFAULT_CMS_MEDICINES));
                writes.push(rtdb.ref("cms/_seeded/medicines").set(true));
            }
            if (!seededFlags.services && !servicesSnap.exists()) {
                writes.push(rtdb.ref("cms/services").set(DEFAULT_CMS_SERVICES));
                writes.push(rtdb.ref("cms/_seeded/services").set(true));
            }
            if (!seededFlags.site_content && !siteSnap.exists()) {
                writes.push(rtdb.ref("cms/site_content").set(DEFAULT_CMS_SITE_CONTENT));
                writes.push(rtdb.ref("cms/_seeded/site_content").set(true));
            }
            if (!seededFlags.content_items && !itemsSnap.exists()) {
                writes.push(rtdb.ref("cms/content_items").set(DEFAULT_CMS_CONTENT_ITEMS));
                writes.push(rtdb.ref("cms/_seeded/content_items").set(true));
            }

            if (writes.length > 0) {
                await Promise.all(writes);
            }
        } catch (err) {
            seedPromise = null;
            console.warn("[VITALDESK][CMS] Seed check skipped:", err.message);
        }
    })();

    return seedPromise;
}

async function readCmsSnapshot({ includeInactive = false } = {}) {
    await ensureCmsInitialized();
    const rtdb = getDatabase();
    const snap = await rtdb.ref("cms").once("value");
    const raw = snap.exists() ? (snap.val() || {}) : {};

    let doctors = objectMapToList(raw.doctors && Object.keys(raw.doctors).length ? raw.doctors : (raw._seeded && raw._seeded.doctors ? {} : DEFAULT_CMS_DOCTORS));
    let medicines = objectMapToList(raw.medicines && Object.keys(raw.medicines).length ? raw.medicines : (raw._seeded && raw._seeded.medicines ? {} : DEFAULT_CMS_MEDICINES));
    let services = objectMapToList(raw.services && Object.keys(raw.services).length ? raw.services : (raw._seeded && raw._seeded.services ? {} : DEFAULT_CMS_SERVICES));

    const siteRaw = raw.site_content || DEFAULT_CMS_SITE_CONTENT;
    const siteContent = {
        heroBanner: { ...DEFAULT_CMS_SITE_CONTENT.heroBanner, ...(siteRaw.heroBanner || {}) },
        about: { ...DEFAULT_CMS_SITE_CONTENT.about, ...(siteRaw.about || {}) },
        contact: { ...DEFAULT_CMS_SITE_CONTENT.contact, ...(siteRaw.contact || {}) }
    };

    const itemsRaw = raw.content_items || (raw._seeded && raw._seeded.content_items ? {} : DEFAULT_CMS_CONTENT_ITEMS);
    const contentItems = {};
    for (const section of CMS_CONTENT_SECTIONS) {
        let list = objectMapToList(itemsRaw[section]);
        list.sort((a, b) => (Number(a.sortOrder) || 999) - (Number(b.sortOrder) || 999));
        if (!includeInactive) {
            list = list.filter((it) => it.published !== false);
        }
        contentItems[section] = list;
    }

    if (!includeInactive) {
        doctors = doctors.filter((d) => d.active !== false);
        medicines = medicines.filter((m) => m.active !== false);
        services = services.filter((s) => s.active !== false);
    }

    doctors.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    medicines.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    services.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

    return {
        doctors,
        medicines,
        services,
        siteContent,
        contentItems
    };
}

async function writeAdminAuditLog({
    adminUid,
    adminEmail,
    action,
    collection,
    recordId = null,
    summary = "",
    details = null
}) {
    try {
        const db = getFirestore();
        if (!db || typeof db.collection !== "function") return null;
        const coll = db.collection("admin_audit_logs");
        if (!coll || typeof coll.add !== "function") return null;

        const nowIso = new Date().toISOString();
        const entry = {
            adminUid: sanitizeText(adminUid || "", 128),
            adminEmail: sanitizeText(adminEmail || "", 254),
            action: sanitizeText(action || "ADMIN_ACTION", 80),
            collection: sanitizeText(collection || "system", 80),
            recordId: recordId ? sanitizeText(String(recordId), 128) : null,
            summary: sanitizeText(summary || "", 300),
            details: details && typeof details === "object" ? details : null,
            timestamp: FieldValue && FieldValue.serverTimestamp ? FieldValue.serverTimestamp() : nowIso,
            timestampIso: nowIso
        };

        const ref = await coll.add(entry);
        return ref && ref.id ? ref.id : null;
    } catch (err) {
        console.warn("[VITALDESK][Audit] Failed to persist admin_audit_logs entry:", err.message);
        return null;
    }
}

async function readAdminAuditLogs({ search = "", action = "all", limit = 25, page = 1 } = {}) {
    try {
        const db = getFirestore();
        if (!db || typeof db.collection !== "function") {
            return { logs: [], total: 0, page: 1, totalPages: 1, limit };
        }
        const coll = db.collection("admin_audit_logs");
        const query = typeof coll.orderBy === "function" ? coll.orderBy("timestampIso", "desc") : coll;
        const snap = await query.get();
        let logs = [];
        snap.forEach((doc) => {
            const d = doc.data ? (doc.data() || {}) : {};
            const ts = d.timestamp && typeof d.timestamp.toDate === "function"
                ? d.timestamp.toDate().toISOString()
                : (d.timestampIso || null);
            logs.push({
                id: doc.id,
                adminUid: d.adminUid || "",
                adminEmail: d.adminEmail || "Admin",
                action: d.action || "UPDATE",
                collection: d.collection || "system",
                recordId: d.recordId || null,
                summary: d.summary || "",
                details: d.details || null,
                timestamp: ts
            });
        });

        logs.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

        const s = String(search || "").trim().toLowerCase();
        if (s) {
            logs = logs.filter((l) =>
                String(l.adminUid).toLowerCase().includes(s) ||
                String(l.adminEmail).toLowerCase().includes(s) ||
                String(l.action).toLowerCase().includes(s) ||
                String(l.collection).toLowerCase().includes(s) ||
                String(l.recordId || "").toLowerCase().includes(s) ||
                String(l.summary).toLowerCase().includes(s)
            );
        }

        const actFilter = String(action || "all").trim().toLowerCase();
        if (actFilter && actFilter !== "all") {
            logs = logs.filter((l) => String(l.action || "").toLowerCase() === actFilter);
        }

        const total = logs.length;
        const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
        const totalPages = Math.max(1, Math.ceil(total / safeLimit));
        const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
        const start = (safePage - 1) * safeLimit;
        return {
            logs: logs.slice(start, start + safeLimit),
            total,
            page: safePage,
            totalPages,
            limit: safeLimit
        };
    } catch (err) {
        console.warn("[VITALDESK][Audit] Failed to read admin_audit_logs:", err.message);
        return { logs: [], total: 0, page: 1, totalPages: 1, limit };
    }
}

module.exports = {
    CMS_CONTENT_SECTIONS,
    DEFAULT_DOCTOR_IMAGE,
    DEFAULT_MEDICINE_IMAGE,
    DEFAULT_SERVICE_IMAGE,
    DEFAULT_CMS_DOCTORS,
    DEFAULT_CMS_MEDICINES,
    DEFAULT_CMS_SERVICES,
    DEFAULT_CMS_SITE_CONTENT,
    DEFAULT_CMS_CONTENT_ITEMS,
    ServerValue,
    sanitizeText,
    sanitizeImageUrl,
    normalizeSlugKey,
    ensureCmsInitialized,
    readCmsSnapshot,
    writeAdminAuditLog,
    readAdminAuditLogs
};
