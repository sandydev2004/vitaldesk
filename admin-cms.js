/**
 * VITALDESK Admin Panel Dynamic CMS & Immutable Audit Logs Controller
 * Consumes /api/admin/cms/* and /api/admin/audit-logs via adminFetch().
 */
const cmsState = {
    loading: false,
    error: null,
    loaded: false,
    storageAvailable: false,
    doctorSearch: "",
    doctorStatus: "all",
    medSearch: "",
    medCategory: "all",
    medRxFilter: "all",
    serviceSearch: "",
    serviceStatus: "all",
    contentSubTab: "notices",
    contentSearch: "",
    doctors: [],
    medicines: [],
    services: [],
    siteContent: {
        heroBanner: {},
        about: {},
        contact: {}
    },
    contentItems: {
        facilities: [],
        notices: [],
        faqs: [],
        testimonials: [],
        gallery: []
    }
};

const auditLogsState = {
    loading: false,
    error: null,
    search: "",
    action: "all",
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
    logs: []
};

let cmsAuditSearchTimer = null;

async function loadCmsAll(showLoading = true) {
    if (!isVerifiedAdmin) return;
    if (showLoading) {
        cmsState.loading = true;
        cmsState.error = null;
        if (currentTab.startsWith("cms_")) renderCurrentTab();
    }
    try {
        const data = await adminFetch("/api/admin/cms/all");
        cmsState.doctors = Array.isArray(data.doctors) ? data.doctors : [];
        cmsState.medicines = Array.isArray(data.medicines) ? data.medicines : [];
        cmsState.services = Array.isArray(data.services) ? data.services : [];
        cmsState.siteContent = data.siteContent || { heroBanner: {}, about: {}, contact: {} };
        cmsState.contentItems = data.contentItems || { facilities: [], notices: [], faqs: [], testimonials: [], gallery: [] };
        cmsState.storageAvailable = Boolean(data.storageAvailable);
        cmsState.loaded = true;
        cmsState.error = null;

        const docBadge = document.getElementById("badge-cms_doctors");
        const medBadge = document.getElementById("badge-cms_medicines");
        const srvBadge = document.getElementById("badge-cms_services");
        const cntBadge = document.getElementById("badge-cms_content");
        if (docBadge) docBadge.textContent = cmsState.doctors.length;
        if (medBadge) medBadge.textContent = cmsState.medicines.length;
        if (srvBadge) srvBadge.textContent = cmsState.services.length;
        if (cntBadge) {
            const totalItems = Object.values(cmsState.contentItems).reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0);
            cntBadge.textContent = totalItems;
        }
    } catch (err) {
        cmsState.error = err.message || "Failed to load CMS content.";
    } finally {
        cmsState.loading = false;
        if (currentTab.startsWith("cms_") || currentTab === "overview") renderCurrentTab();
    }
}

async function loadAuditLogs() {
    if (!isVerifiedAdmin) return;
    auditLogsState.loading = true;
    auditLogsState.error = null;
    if (currentTab === "audit_logs") renderCurrentTab();
    try {
        const params = new URLSearchParams({
            search: auditLogsState.search,
            action: auditLogsState.action,
            page: String(auditLogsState.page),
            limit: String(auditLogsState.limit)
        });
        const data = await adminFetch("/api/admin/audit-logs?" + params.toString());
        auditLogsState.logs = Array.isArray(data.logs) ? data.logs : [];
        auditLogsState.total = data.total || 0;
        auditLogsState.page = data.page || 1;
        auditLogsState.totalPages = data.totalPages || 1;
        const b = document.getElementById("badge-audit_logs");
        if (b) b.textContent = auditLogsState.total;
    } catch (err) {
        auditLogsState.error = err.message || "Failed to load admin audit logs.";
    } finally {
        auditLogsState.loading = false;
        if (currentTab === "audit_logs") renderCurrentTab();
    }
}

function readFileAsBase64Image(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read image file."));
        reader.readAsDataURL(file);
    });
}

async function handleCmsImageUpload(fileInputId, targetUrlInputId, folder) {
    const fileInput = document.getElementById(fileInputId);
    const urlInput = document.getElementById(targetUrlInputId);
    const file = fileInput && fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
        Swal.showValidationMessage("Image file must be 3 MB or smaller.");
        return;
    }
    try {
        const fileBase64 = await readFileAsBase64Image(file);
        const res = await adminFetch("/api/admin/cms/upload-image", {
            method: "POST",
            body: JSON.stringify({ folder, fileBase64 })
        });
        if (urlInput && res.url) {
            urlInput.value = res.url;
        }
    } catch (err) {
        Swal.showValidationMessage(err.message + " You can still paste an Image URL directly.");
    }
}

function cmsStorageNoteHtml() {
    return cmsState.storageAvailable
        ? `<span class="pill pill-success">Firebase Storage Connected</span>`
        : `<span class="pill pill-warn" title="Enable Storage in Firebase Console to upload image files directly; Image URLs work immediately.">Storage Not Enabled (Image URL Fallback Ready)</span>`;
}

// ======================= DOCTORS & SCHEDULES CMS =======================

function renderCmsDoctorsHtml() {
    const search = cmsState.doctorSearch.toLowerCase();
    const list = cmsState.doctors.filter((d) => {
        if (cmsState.doctorStatus === "active" && d.active === false) return false;
        if (cmsState.doctorStatus === "inactive" && d.active !== false) return false;
        if (!search) return true;
        return JSON.stringify(d).toLowerCase().includes(search);
    });

    const rows = list.length === 0
        ? `<tr><td colspan="8" class="empty-row">${cmsState.loading ? "Loading doctors..." : "No doctor profiles match the filter."}</td></tr>`
        : list.map((d, idx) => `
            <tr>
                <td>${idx + 1}</td>
                <td>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <img src="${escapeHtml(d.profileImage || "")}" alt="" style="width:42px;height:42px;border-radius:8px;object-fit:cover;background:#e2e8f0;">
                        <div>
                            <b>${escapeHtml(d.name)}</b>
                            <div style="font-size:11px;color:#64748b;">${escapeHtml(d.qualification || "")} • ${escapeHtml(d.experience || "")}</div>
                        </div>
                    </div>
                </td>
                <td>${escapeHtml(d.specialization)}</td>
                <td><b>₹${escapeHtml(d.consultationFee || 500)}</b></td>
                <td>
                    <div>${escapeHtml(d.availableDays || "")} (${escapeHtml(d.timing || "")})</div>
                    <small style="color:#64748b;">Slots: ${escapeHtml(Array.isArray(d.slots) ? d.slots.join(", ") : "")}</small>
                </td>
                <td>
                    <span class="pill ${d.availability === "Available" ? "pill-success" : "pill-warn"}">${escapeHtml(d.availability || "Available")}</span>
                </td>
                <td>
                    <span class="pill ${d.active !== false ? "pill-info" : "pill-muted"}">${d.active !== false ? "Published" : "Hidden"}</span>
                </td>
                <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="btn btn-primary btn-sm" onclick="openCmsDoctorModal('${escapeHtml(d.id)}')">Edit</button>
                        <button class="btn btn-secondary btn-sm" onclick="toggleCmsDoctor('${escapeHtml(d.id)}', ${d.active === false})">${d.active === false ? "Activate" : "Deactivate"}</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteCmsDoctor('${escapeHtml(d.id)}', '${escapeHtml(d.name)}')">Delete</button>
                    </div>
                </td>
            </tr>
        `).join("");

    return `
        <div class="filter-toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                <input type="text" id="cms-doc-search" class="search-box" placeholder="Search doctor, specialization, contact..." value="${escapeHtml(cmsState.doctorSearch)}">
                <select id="cms-doc-status" class="filter-control">
                    <option value="all" ${cmsState.doctorStatus === "all" ? "selected" : ""}>All Doctors (${cmsState.doctors.length})</option>
                    <option value="active" ${cmsState.doctorStatus === "active" ? "selected" : ""}>Published Only</option>
                    <option value="inactive" ${cmsState.doctorStatus === "inactive" ? "selected" : ""}>Hidden / Inactive</option>
                </select>
                ${cmsStorageNoteHtml()}
            </div>
            <button class="btn btn-primary" onclick="openCmsDoctorModal('')">+ Add Doctor Profile &amp; Schedule</button>
        </div>
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Doctor</th>
                        <th>Specialization</th>
                        <th>Fee</th>
                        <th>Schedule &amp; Slots</th>
                        <th>Availability</th>
                        <th>Visibility</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

function bindCmsDoctorsControls() {
    const s = document.getElementById("cms-doc-search");
    const st = document.getElementById("cms-doc-status");
    if (s) s.addEventListener("input", () => { cmsState.doctorSearch = s.value; renderCurrentTab(); document.getElementById("cms-doc-search")?.focus(); });
    if (st) st.addEventListener("change", () => { cmsState.doctorStatus = st.value; renderCurrentTab(); });
}

function openCmsDoctorModal(doctorId) {
    const existing = doctorId ? cmsState.doctors.find((d) => d.id === doctorId) : null;
    const isEdit = Boolean(existing);
    const authDoctorOpts = [
        `<option value="">-- Optional: Link Verified Doctor Auth Account --</option>`,
        ...(typeof doctorsList !== "undefined" ? doctorsList : []).map((u) =>
            `<option value="${escapeHtml(u.uid)}" ${existing && existing.doctorUid === u.uid ? "selected" : ""}>${escapeHtml(u.fullName)} (${escapeHtml(u.email)})</option>`
        )
    ].join("");

    Swal.fire({
        title: isEdit ? `Edit Doctor: ${existing.name}` : "Add Doctor Profile & Schedule",
        width: 640,
        html: `
            <div style="text-align:left;font-size:13px;display:grid;gap:8px;">
                <label><b>Doctor Name *</b><input id="cd-name" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.name || "")}" placeholder="Dr. Priya Sharma"></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <label><b>Specialization *</b><input id="cd-spec" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.specialization || "")}" placeholder="Cardiologist"></label>
                    <label><b>Qualification</b><input id="cd-qual" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.qualification || "MBBS, MD")}" placeholder="MBBS, MD"></label>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;">
                    <label><b>Experience</b><input id="cd-exp" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.experience || "5 Years")}" placeholder="8 Years"></label>
                    <label><b>Fee (INR) *</b><input id="cd-fee" type="number" min="50" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.consultationFee || 500)}"></label>
                    <label><b>Availability</b>
                        <select id="cd-avail" class="swal2-input" style="width:100%;margin:4px 0;">
                            <option value="Available" ${existing?.availability === "Available" ? "selected" : ""}>Available</option>
                            <option value="On Leave" ${existing?.availability === "On Leave" ? "selected" : ""}>On Leave</option>
                            <option value="Unavailable" ${existing?.availability === "Unavailable" ? "selected" : ""}>Unavailable</option>
                        </select>
                    </label>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <label><b>Available Days</b><input id="cd-days" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.availableDays || "Mon–Fri")}" placeholder="Mon–Fri"></label>
                    <label><b>Consultation Timing</b><input id="cd-time" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.timing || "10:00 AM – 4:00 PM")}" placeholder="10:00 AM – 4:00 PM"></label>
                </div>
                <label><b>Time Slots (comma-separated)</b><input id="cd-slots" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(Array.isArray(existing?.slots) ? existing.slots.join(", ") : "10:00 AM, 11:30 AM, 02:00 PM, 04:00 PM")}"></label>
                <label><b>Profile Image URL</b><input id="cd-img" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.profileImage || "")}" placeholder="https://... or upload below"></label>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <input type="file" id="cd-img-file" accept="image/jpeg,image/png,image/webp" onchange="handleCmsImageUpload('cd-img-file','cd-img','doctors')">
                </div>
                <label><b>Linked Doctor Auth Account</b><select id="cd-uid" class="swal2-input" style="width:100%;margin:4px 0;">${authDoctorOpts}</select></label>
                <label><b>Contact Info</b><input id="cd-contact" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.contactInfo || "")}" placeholder="OPD Room 102 • +91 ..."></label>
                <label><b>Bio / Description</b><textarea id="cd-desc" class="swal2-textarea" style="width:100%;margin:4px 0;height:65px;">${escapeHtml(existing?.description || "")}</textarea></label>
                <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="cd-active" ${!existing || existing.active !== false ? "checked" : ""}> <b>Publish on Website</b></label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: isEdit ? "Save Changes" : "Add Doctor",
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        preConfirm: async () => {
            const payload = {
                name: document.getElementById("cd-name").value.trim(),
                specialization: document.getElementById("cd-spec").value.trim(),
                qualification: document.getElementById("cd-qual").value.trim(),
                experience: document.getElementById("cd-exp").value.trim(),
                consultationFee: Number(document.getElementById("cd-fee").value),
                availability: document.getElementById("cd-avail").value,
                availableDays: document.getElementById("cd-days").value.trim(),
                timing: document.getElementById("cd-time").value.trim(),
                slots: document.getElementById("cd-slots").value,
                profileImage: document.getElementById("cd-img").value.trim(),
                doctorUid: document.getElementById("cd-uid").value,
                contactInfo: document.getElementById("cd-contact").value.trim(),
                description: document.getElementById("cd-desc").value.trim(),
                active: document.getElementById("cd-active").checked
            };
            try {
                const url = isEdit ? `/api/admin/cms/doctors/${encodeURIComponent(existing.id)}` : "/api/admin/cms/doctors";
                return await adminFetch(url, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(payload) });
            } catch (err) {
                Swal.showValidationMessage(err.message);
                return false;
            }
        }
    }).then((res) => {
        if (res.isConfirmed && res.value) {
            loadCmsAll(false);
            loadAuthAnalytics();
            loadAuditLogs();
            Swal.fire("Saved!", "Doctor profile and schedule are now live on the website.", "success");
        }
    });
}

async function toggleCmsDoctor(id, nextActive) {
    try {
        await adminFetch(`/api/admin/cms/doctors/${encodeURIComponent(id)}/toggle`, {
            method: "PATCH",
            body: JSON.stringify({ active: nextActive })
        });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire({ toast: true, position: "top-end", icon: "success", title: nextActive ? "Doctor published" : "Doctor hidden", showConfirmButton: false, timer: 1600 });
    } catch (err) {
        Swal.fire("Error", err.message, "error");
    }
}

async function deleteCmsDoctor(id, name) {
    const c = await Swal.fire({
        title: "Delete Doctor Profile?",
        text: `Remove "${name}" from Expert Doctors and Doctor Schedule pages?`,
        icon: "warning",
        showCancelButton: true,
        confirmButtonColor: "#ef4444",
        confirmButtonText: "Delete"
    });
    if (!c.isConfirmed) return;
    try {
        await adminFetch(`/api/admin/cms/doctors/${encodeURIComponent(id)}`, { method: "DELETE" });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire("Deleted", `${name} removed.`, "success");
    } catch (err) {
        Swal.fire("Delete Failed", err.message, "error");
    }
}

// ======================= MEDICINES CATALOG CMS =======================

function renderCmsMedicinesHtml() {
    const search = cmsState.medSearch.toLowerCase();
    const categories = Array.from(new Set(cmsState.medicines.map((m) => m.category).filter(Boolean))).sort();
    const list = cmsState.medicines.filter((m) => {
        if (cmsState.medCategory !== "all" && m.category !== cmsState.medCategory) return false;
        if (cmsState.medRxFilter === "rx" && !m.requiresPrescription) return false;
        if (cmsState.medRxFilter === "otc" && m.requiresPrescription) return false;
        if (!search) return true;
        return JSON.stringify(m).toLowerCase().includes(search);
    });

    const rows = list.length === 0
        ? `<tr><td colspan="8" class="empty-row">${cmsState.loading ? "Loading medicines..." : "No medicines match the current filters."}</td></tr>`
        : list.map((m, idx) => `
            <tr>
                <td>${idx + 1}</td>
                <td>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <img src="${escapeHtml(m.imageUrl || "")}" alt="" style="width:42px;height:42px;border-radius:8px;object-fit:cover;background:#e2e8f0;">
                        <div>
                            <b>${escapeHtml(m.name)}</b>
                            <div style="font-size:11px;color:#64748b;max-width:220px;">${escapeHtml(m.description || "")}</div>
                        </div>
                    </div>
                </td>
                <td>${escapeHtml(m.category)}</td>
                <td><b>₹${escapeHtml(m.price)}</b></td>
                <td>${m.requiresPrescription ? `<span class="pill pill-danger">Rx Required</span>` : `<span class="pill pill-success">OTC</span>`}</td>
                <td><span class="pill ${m.availability === "Out of Stock" ? "pill-danger" : m.availability === "Low Stock" ? "pill-warn" : "pill-success"}">${escapeHtml(m.availability || "In Stock")}</span></td>
                <td><span class="pill ${m.active !== false ? "pill-info" : "pill-muted"}">${m.active !== false ? "Active" : "Hidden"}</span></td>
                <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="btn btn-primary btn-sm" onclick="openCmsMedicineModal('${escapeHtml(m.id)}')">Edit</button>
                        <button class="btn btn-secondary btn-sm" onclick="toggleCmsMedicine('${escapeHtml(m.id)}', ${m.active === false})">${m.active === false ? "Activate" : "Deactivate"}</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteCmsMedicine('${escapeHtml(m.id)}', '${escapeHtml(m.name)}')">Delete</button>
                    </div>
                </td>
            </tr>
        `).join("");

    return `
        <div class="filter-toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
                <input type="text" id="cms-med-search" class="search-box" placeholder="Search medicine or description..." value="${escapeHtml(cmsState.medSearch)}">
                <select id="cms-med-cat" class="filter-control">
                    <option value="all">All Categories</option>
                    ${categories.map((c) => `<option value="${escapeHtml(c)}" ${cmsState.medCategory === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                </select>
                <select id="cms-med-rx" class="filter-control">
                    <option value="all" ${cmsState.medRxFilter === "all" ? "selected" : ""}>All Types (OTC &amp; Rx)</option>
                    <option value="rx" ${cmsState.medRxFilter === "rx" ? "selected" : ""}>Rx Required Only</option>
                    <option value="otc" ${cmsState.medRxFilter === "otc" ? "selected" : ""}>OTC Only</option>
                </select>
            </div>
            <button class="btn btn-primary" onclick="openCmsMedicineModal('')">+ Add Medicine</button>
        </div>
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Medicine</th>
                        <th>Category</th>
                        <th>Price (INR)</th>
                        <th>Rx Verification</th>
                        <th>Availability</th>
                        <th>Status</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

function bindCmsMedicinesControls() {
    const s = document.getElementById("cms-med-search");
    const c = document.getElementById("cms-med-cat");
    const r = document.getElementById("cms-med-rx");
    if (s) s.addEventListener("input", () => { cmsState.medSearch = s.value; renderCurrentTab(); document.getElementById("cms-med-search")?.focus(); });
    if (c) c.addEventListener("change", () => { cmsState.medCategory = c.value; renderCurrentTab(); });
    if (r) r.addEventListener("change", () => { cmsState.medRxFilter = r.value; renderCurrentTab(); });
}

function openCmsMedicineModal(medicineId) {
    const existing = medicineId ? cmsState.medicines.find((m) => m.id === medicineId) : null;
    const isEdit = Boolean(existing);

    Swal.fire({
        title: isEdit ? `Edit Medicine: ${existing.name}` : "Add New Medicine",
        width: 560,
        html: `
            <div style="text-align:left;font-size:13px;display:grid;gap:8px;">
                <label><b>Medicine Name *</b><input id="cm-name" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.name || "")}" placeholder="e.g. Paracetamol"></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <label><b>Category *</b><input id="cm-cat" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.category || "")}" placeholder="Pain Relief / Antibiotic"></label>
                    <label><b>Price (INR) *</b><input id="cm-price" type="number" min="1" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.price || 50)}"></label>
                </div>
                <label><b>Availability</b>
                    <select id="cm-avail" class="swal2-input" style="width:100%;margin:4px 0;">
                        <option value="In Stock" ${existing?.availability === "In Stock" ? "selected" : ""}>In Stock</option>
                        <option value="Low Stock" ${existing?.availability === "Low Stock" ? "selected" : ""}>Low Stock</option>
                        <option value="Out of Stock" ${existing?.availability === "Out of Stock" ? "selected" : ""}>Out of Stock</option>
                    </select>
                </label>
                <label><b>Medicine Image URL</b><input id="cm-img" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.imageUrl || "")}" placeholder="https://..."></label>
                <input type="file" id="cm-img-file" accept="image/jpeg,image/png,image/webp" onchange="handleCmsImageUpload('cm-img-file','cm-img','medicines')">
                <label><b>Description</b><textarea id="cm-desc" class="swal2-textarea" style="width:100%;margin:4px 0;height:70px;">${escapeHtml(existing?.description || "")}</textarea></label>
                <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="cm-rx" ${existing?.requiresPrescription ? "checked" : ""}> <b>Requires Valid Doctor Prescription (Rx)</b></label>
                <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="cm-active" ${!existing || existing.active !== false ? "checked" : ""}> <b>Publish on Pharmacy Page</b></label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: isEdit ? "Save Changes" : "Add Medicine",
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        preConfirm: async () => {
            const payload = {
                name: document.getElementById("cm-name").value.trim(),
                category: document.getElementById("cm-cat").value.trim(),
                price: Number(document.getElementById("cm-price").value),
                availability: document.getElementById("cm-avail").value,
                imageUrl: document.getElementById("cm-img").value.trim(),
                description: document.getElementById("cm-desc").value.trim(),
                requiresPrescription: document.getElementById("cm-rx").checked,
                active: document.getElementById("cm-active").checked
            };
            try {
                const url = isEdit ? `/api/admin/cms/medicines/${encodeURIComponent(existing.id)}` : "/api/admin/cms/medicines";
                return await adminFetch(url, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(payload) });
            } catch (err) {
                Swal.showValidationMessage(err.message);
                return false;
            }
        }
    }).then((res) => {
        if (res.isConfirmed && res.value) {
            loadCmsAll(false);
            loadAuthAnalytics();
            loadAuditLogs();
            Swal.fire("Saved!", "Medicine catalog and live checkout pricing updated.", "success");
        }
    });
}

async function toggleCmsMedicine(id, nextActive) {
    try {
        await adminFetch(`/api/admin/cms/medicines/${encodeURIComponent(id)}/toggle`, {
            method: "PATCH",
            body: JSON.stringify({ active: nextActive })
        });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire({ toast: true, position: "top-end", icon: "success", title: nextActive ? "Medicine activated" : "Medicine hidden", showConfirmButton: false, timer: 1600 });
    } catch (err) {
        Swal.fire("Error", err.message, "error");
    }
}

async function deleteCmsMedicine(id, name) {
    const c = await Swal.fire({
        title: "Delete Medicine?",
        text: `Remove "${name}" from the Pharmacy catalog?`,
        icon: "warning",
        showCancelButton: true,
        confirmButtonColor: "#ef4444",
        confirmButtonText: "Delete"
    });
    if (!c.isConfirmed) return;
    try {
        await adminFetch(`/api/admin/cms/medicines/${encodeURIComponent(id)}`, { method: "DELETE" });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire("Deleted", `${name} deleted.`, "success");
    } catch (err) {
        Swal.fire("Delete Failed", err.message, "error");
    }
}

// ======================= HOSPITAL SERVICES CMS =======================

function renderCmsServicesHtml() {
    const search = cmsState.serviceSearch.toLowerCase();
    const list = cmsState.services.filter((s) => {
        if (cmsState.serviceStatus === "active" && s.active === false) return false;
        if (cmsState.serviceStatus === "inactive" && s.active !== false) return false;
        if (!search) return true;
        return JSON.stringify(s).toLowerCase().includes(search);
    });

    const rows = list.length === 0
        ? `<tr><td colspan="7" class="empty-row">${cmsState.loading ? "Loading services..." : "No hospital services found."}</td></tr>`
        : list.map((s, idx) => `
            <tr>
                <td>${idx + 1}</td>
                <td>
                    <div style="display:flex;align-items:center;gap:10px;">
                        <img src="${escapeHtml(s.imageUrl || "")}" alt="" style="width:42px;height:42px;border-radius:8px;object-fit:cover;background:#e2e8f0;">
                        <div>
                            <b>${escapeHtml(s.name)}</b>
                            <div style="font-size:11px;color:#64748b;">${escapeHtml(s.category || "")} ${s.feeLabel ? "• " + escapeHtml(s.feeLabel) : ""}</div>
                        </div>
                    </div>
                </td>
                <td style="max-width:260px;">${escapeHtml(s.description)}</td>
                <td><code>${escapeHtml(s.actionLink || "book1.html")}</code></td>
                <td><span class="pill ${s.active !== false ? "pill-success" : "pill-muted"}">${s.active !== false ? "Active" : "Hidden"}</span></td>
                <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="btn btn-primary btn-sm" onclick="openCmsServiceModal('${escapeHtml(s.id)}')">Edit</button>
                        <button class="btn btn-secondary btn-sm" onclick="toggleCmsService('${escapeHtml(s.id)}', ${s.active === false})">${s.active === false ? "Activate" : "Deactivate"}</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteCmsService('${escapeHtml(s.id)}', '${escapeHtml(s.name)}')">Delete</button>
                    </div>
                </td>
            </tr>
        `).join("");

    return `
        <div class="filter-toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
                <input type="text" id="cms-srv-search" class="search-box" placeholder="Search services..." value="${escapeHtml(cmsState.serviceSearch)}">
                <select id="cms-srv-status" class="filter-control">
                    <option value="all" ${cmsState.serviceStatus === "all" ? "selected" : ""}>All Services (${cmsState.services.length})</option>
                    <option value="active" ${cmsState.serviceStatus === "active" ? "selected" : ""}>Active Only</option>
                    <option value="inactive" ${cmsState.serviceStatus === "inactive" ? "selected" : ""}>Hidden Only</option>
                </select>
            </div>
            <button class="btn btn-primary" onclick="openCmsServiceModal('')">+ Add Hospital Service</button>
        </div>
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Service</th>
                        <th>Description</th>
                        <th>Target Link</th>
                        <th>Status</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

function bindCmsServicesControls() {
    const s = document.getElementById("cms-srv-search");
    const st = document.getElementById("cms-srv-status");
    if (s) s.addEventListener("input", () => { cmsState.serviceSearch = s.value; renderCurrentTab(); document.getElementById("cms-srv-search")?.focus(); });
    if (st) st.addEventListener("change", () => { cmsState.serviceStatus = st.value; renderCurrentTab(); });
}

function openCmsServiceModal(serviceId) {
    const existing = serviceId ? cmsState.services.find((s) => s.id === serviceId) : null;
    const isEdit = Boolean(existing);

    Swal.fire({
        title: isEdit ? `Edit Service: ${existing.name}` : "Add Hospital Service",
        width: 560,
        html: `
            <div style="text-align:left;font-size:13px;display:grid;gap:8px;">
                <label><b>Service Name *</b><input id="cs-name" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.name || "")}" placeholder="e.g. Cardiology Care"></label>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <label><b>Category</b><input id="cs-cat" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.category || "Hospital Service")}"></label>
                    <label><b>Badge / Fee Note</b><input id="cs-fee" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.feeLabel || "")}" placeholder="e.g. 24/7 Available"></label>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
                    <label><b>Button Label</b><input id="cs-btn" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.actionLabel || "Explore")}"></label>
                    <label><b>Target Page Link</b><input id="cs-link" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.actionLink || "book1.html")}"></label>
                </div>
                <label><b>Service Image URL</b><input id="cs-img" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.imageUrl || "")}" placeholder="https://..."></label>
                <input type="file" id="cs-img-file" accept="image/jpeg,image/png,image/webp" onchange="handleCmsImageUpload('cs-img-file','cs-img','services')">
                <label><b>Description *</b><textarea id="cs-desc" class="swal2-textarea" style="width:100%;margin:4px 0;height:70px;">${escapeHtml(existing?.description || "")}</textarea></label>
                <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="cs-active" ${!existing || existing.active !== false ? "checked" : ""}> <b>Publish on Website</b></label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: isEdit ? "Save Changes" : "Add Service",
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        preConfirm: async () => {
            const payload = {
                name: document.getElementById("cs-name").value.trim(),
                category: document.getElementById("cs-cat").value.trim(),
                feeLabel: document.getElementById("cs-fee").value.trim(),
                actionLabel: document.getElementById("cs-btn").value.trim(),
                actionLink: document.getElementById("cs-link").value.trim(),
                imageUrl: document.getElementById("cs-img").value.trim(),
                description: document.getElementById("cs-desc").value.trim(),
                active: document.getElementById("cs-active").checked
            };
            try {
                const url = isEdit ? `/api/admin/cms/services/${encodeURIComponent(existing.id)}` : "/api/admin/cms/services";
                return await adminFetch(url, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(payload) });
            } catch (err) {
                Swal.showValidationMessage(err.message);
                return false;
            }
        }
    }).then((res) => {
        if (res.isConfirmed && res.value) {
            loadCmsAll(false);
            loadAuthAnalytics();
            loadAuditLogs();
            Swal.fire("Saved!", "Hospital services updated.", "success");
        }
    });
}

async function toggleCmsService(id, nextActive) {
    try {
        await adminFetch(`/api/admin/cms/services/${encodeURIComponent(id)}/toggle`, {
            method: "PATCH",
            body: JSON.stringify({ active: nextActive })
        });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire({ toast: true, position: "top-end", icon: "success", title: nextActive ? "Service activated" : "Service hidden", showConfirmButton: false, timer: 1600 });
    } catch (err) {
        Swal.fire("Error", err.message, "error");
    }
}

async function deleteCmsService(id, name) {
    const c = await Swal.fire({
        title: "Delete Service?",
        text: `Remove "${name}" from Hospital Services?`,
        icon: "warning",
        showCancelButton: true,
        confirmButtonColor: "#ef4444",
        confirmButtonText: "Delete"
    });
    if (!c.isConfirmed) return;
    try {
        await adminFetch(`/api/admin/cms/services/${encodeURIComponent(id)}`, { method: "DELETE" });
        await Promise.all([loadCmsAll(false), loadAuthAnalytics(), loadAuditLogs()]);
        Swal.fire("Deleted", `${name} removed.`, "success");
    } catch (err) {
        Swal.fire("Delete Failed", err.message, "error");
    }
}

// ======================= WEBSITE CONTENT & PAGES CMS =======================

function renderCmsContentHtml() {
    const sc = cmsState.siteContent || {};
    const hero = sc.heroBanner || {};
    const about = sc.about || {};
    const contact = sc.contact || {};

    const subTabs = [
        { key: "notices", label: "Notices & Announcements" },
        { key: "facilities", label: "Facilities" },
        { key: "faqs", label: "FAQs" },
        { key: "testimonials", label: "Testimonials" },
        { key: "gallery", label: "Image Gallery" }
    ];
    const activeSection = cmsState.contentSubTab || "notices";
    const items = (cmsState.contentItems && cmsState.contentItems[activeSection]) || [];
    const search = cmsState.contentSearch.toLowerCase();
    const filteredItems = items.filter((it) => !search || JSON.stringify(it).toLowerCase().includes(search));

    const itemRows = filteredItems.length === 0
        ? `<tr><td colspan="6" class="empty-row">No items in this section yet.</td></tr>`
        : filteredItems.map((it, idx) => `
            <tr>
                <td>${idx + 1}</td>
                <td><b>${escapeHtml(it.title)}</b>${it.subtitle ? `<div style="font-size:11px;color:#64748b;">${escapeHtml(it.subtitle)}</div>` : ""}</td>
                <td style="max-width:280px;">${escapeHtml(it.body || "")}</td>
                <td>${it.imageUrl ? `<img src="${escapeHtml(it.imageUrl)}" alt="" style="width:48px;height:36px;object-fit:cover;border-radius:6px;">` : "—"}</td>
                <td><span class="pill ${it.published !== false ? "pill-success" : "pill-muted"}">${it.published !== false ? "Published" : "Draft"}</span></td>
                <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        <button class="btn btn-primary btn-sm" onclick="openCmsItemModal('${escapeHtml(activeSection)}','${escapeHtml(it.id)}')">Edit</button>
                        <button class="btn btn-secondary btn-sm" onclick="toggleCmsItem('${escapeHtml(activeSection)}','${escapeHtml(it.id)}', ${it.published === false})">${it.published === false ? "Publish" : "Unpublish"}</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteCmsItem('${escapeHtml(activeSection)}','${escapeHtml(it.id)}','${escapeHtml(it.title)}')">Delete</button>
                    </div>
                </td>
            </tr>
        `).join("");

    return `
        <div class="mini-card" style="margin-bottom:20px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
                <h3 style="margin:0;">Homepage Banner, About Hospital, Contact &amp; Hours</h3>
                <button class="btn btn-primary" id="save-site-content-btn" onclick="saveCmsSiteContent()">Save Website Settings</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;font-size:13px;">
                <div>
                    <label><b>Hero Title</b><input id="sc-hero-title" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(hero.title || "")}"></label>
                    <label><b>Hero Subtitle</b><input id="sc-hero-sub" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(hero.subtitle || "")}"></label>
                    <label><b>Top Announcement Banner</b><input id="sc-hero-ann" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(hero.announcementBanner || "")}"></label>
                    <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="sc-hero-ann-on" ${hero.announcementActive !== false ? "checked" : ""}> Show Announcement Banner</label>
                </div>
                <div>
                    <label><b>About Section Heading</b><input id="sc-about-head" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(about.heading || "")}"></label>
                    <label><b>About Description</b><textarea id="sc-about-desc" class="search-box" style="width:100%;margin:4px 0 8px;height:68px;">${escapeHtml(about.description || "")}</textarea></label>
                    <label><b>Mission Statement</b><input id="sc-about-mission" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(about.mission || "")}"></label>
                    <label style="display:flex;align-items:center;gap:6px;"><input type="checkbox" id="sc-about-on" ${about.active !== false ? "checked" : ""}> Show About &amp; Facilities Section</label>
                </div>
                <div>
                    <label><b>Hospital Address</b><input id="sc-addr" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(contact.address || "")}"></label>
                    <label><b>Phone &amp; Emergency</b><input id="sc-phone" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(contact.phone || "")}"></label>
                    <label><b>Support Email</b><input id="sc-email" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(contact.email || "")}"></label>
                    <label><b>Working Hours</b><input id="sc-hours" class="search-box" style="width:100%;margin:4px 0 8px;" value="${escapeHtml(contact.workingHours || "")}"></label>
                </div>
            </div>
        </div>

        <div class="filter-toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                ${subTabs.map((t) => `<button class="btn ${activeSection === t.key ? "btn-primary" : "btn-secondary"} btn-sm" onclick="switchCmsContentSubTab('${t.key}')">${escapeHtml(t.label)} (${((cmsState.contentItems && cmsState.contentItems[t.key]) || []).length})</button>`).join("")}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input type="text" id="cms-item-search" class="search-box" placeholder="Filter items..." value="${escapeHtml(cmsState.contentSearch)}">
                <button class="btn btn-primary btn-sm" onclick="openCmsItemModal('${escapeHtml(activeSection)}','')">+ Add Item</button>
            </div>
        </div>
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Title / Label</th>
                        <th>Details / Answer</th>
                        <th>Image</th>
                        <th>Status</th>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>${itemRows}</tbody>
            </table>
        </div>
    `;
}

function bindCmsContentControls() {
    const s = document.getElementById("cms-item-search");
    if (s) s.addEventListener("input", () => { cmsState.contentSearch = s.value; renderCurrentTab(); document.getElementById("cms-item-search")?.focus(); });
}

function switchCmsContentSubTab(section) {
    cmsState.contentSubTab = section;
    renderCurrentTab();
}

async function saveCmsSiteContent() {
    const btn = document.getElementById("save-site-content-btn");
    if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }
    try {
        const current = cmsState.siteContent || {};
        const payload = {
            heroBanner: {
                ...(current.heroBanner || {}),
                title: document.getElementById("sc-hero-title").value.trim(),
                subtitle: document.getElementById("sc-hero-sub").value.trim(),
                announcementBanner: document.getElementById("sc-hero-ann").value.trim(),
                announcementActive: document.getElementById("sc-hero-ann-on").checked
            },
            about: {
                ...(current.about || {}),
                heading: document.getElementById("sc-about-head").value.trim(),
                description: document.getElementById("sc-about-desc").value.trim(),
                mission: document.getElementById("sc-about-mission").value.trim(),
                active: document.getElementById("sc-about-on").checked
            },
            contact: {
                ...(current.contact || {}),
                address: document.getElementById("sc-addr").value.trim(),
                phone: document.getElementById("sc-phone").value.trim(),
                email: document.getElementById("sc-email").value.trim(),
                workingHours: document.getElementById("sc-hours").value.trim()
            }
        };
        await adminFetch("/api/admin/cms/site-content", { method: "PUT", body: JSON.stringify(payload) });
        await Promise.all([loadCmsAll(false), loadAuditLogs()]);
        Swal.fire("Website Updated!", "Homepage banner, About, Contact info, and Hours are now live.", "success");
    } catch (err) {
        Swal.fire("Save Failed", err.message, "error");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Save Website Settings"; }
    }
}

function openCmsItemModal(section, itemId) {
    const list = (cmsState.contentItems && cmsState.contentItems[section]) || [];
    const existing = itemId ? list.find((i) => i.id === itemId) : null;
    const isEdit = Boolean(existing);

    Swal.fire({
        title: `${isEdit ? "Edit" : "Add"} ${section.charAt(0).toUpperCase() + section.slice(1)} Item`,
        width: 540,
        html: `
            <div style="text-align:left;font-size:13px;display:grid;gap:8px;">
                <label><b>Title / Question *</b><input id="ci-title" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.title || "")}"></label>
                <label><b>Subtitle / Tag / Author</b><input id="ci-sub" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.subtitle || "")}"></label>
                <label><b>Content / Answer</b><textarea id="ci-body" class="swal2-textarea" style="width:100%;margin:4px 0;height:80px;">${escapeHtml(existing?.body || "")}</textarea></label>
                <label><b>Image URL (Optional / Required for Gallery)</b><input id="ci-img" class="swal2-input" style="width:100%;margin:4px 0;" value="${escapeHtml(existing?.imageUrl || "")}" placeholder="https://..."></label>
                <input type="file" id="ci-img-file" accept="image/jpeg,image/png,image/webp" onchange="handleCmsImageUpload('ci-img-file','ci-img','gallery')">
                <label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="ci-pub" ${!existing || existing.published !== false ? "checked" : ""}> <b>Published on Public Website</b></label>
            </div>
        `,
        showCancelButton: true,
        confirmButtonText: isEdit ? "Save Changes" : "Add Item",
        showLoaderOnConfirm: true,
        allowOutsideClick: () => !Swal.isLoading(),
        preConfirm: async () => {
            const payload = {
                title: document.getElementById("ci-title").value.trim(),
                subtitle: document.getElementById("ci-sub").value.trim(),
                body: document.getElementById("ci-body").value.trim(),
                imageUrl: document.getElementById("ci-img").value.trim(),
                published: document.getElementById("ci-pub").checked
            };
            try {
                const url = isEdit
                    ? `/api/admin/cms/items/${encodeURIComponent(section)}/${encodeURIComponent(existing.id)}`
                    : `/api/admin/cms/items/${encodeURIComponent(section)}`;
                return await adminFetch(url, { method: isEdit ? "PUT" : "POST", body: JSON.stringify(payload) });
            } catch (err) {
                Swal.showValidationMessage(err.message);
                return false;
            }
        }
    }).then((res) => {
        if (res.isConfirmed && res.value) {
            loadCmsAll(false);
            loadAuditLogs();
            Swal.fire("Saved!", "Website content updated.", "success");
        }
    });
}

async function toggleCmsItem(section, id, nextPublished) {
    try {
        await adminFetch(`/api/admin/cms/items/${encodeURIComponent(section)}/${encodeURIComponent(id)}/toggle`, {
            method: "PATCH",
            body: JSON.stringify({ published: nextPublished })
        });
        await Promise.all([loadCmsAll(false), loadAuditLogs()]);
        Swal.fire({ toast: true, position: "top-end", icon: "success", title: nextPublished ? "Published" : "Unpublished", showConfirmButton: false, timer: 1600 });
    } catch (err) {
        Swal.fire("Error", err.message, "error");
    }
}

async function deleteCmsItem(section, id, title) {
    const c = await Swal.fire({
        title: "Delete Content Item?",
        text: `Remove "${title}" from ${section}?`,
        icon: "warning",
        showCancelButton: true,
        confirmButtonColor: "#ef4444",
        confirmButtonText: "Delete"
    });
    if (!c.isConfirmed) return;
    try {
        await adminFetch(`/api/admin/cms/items/${encodeURIComponent(section)}/${encodeURIComponent(id)}`, { method: "DELETE" });
        await Promise.all([loadCmsAll(false), loadAuditLogs()]);
        Swal.fire("Deleted", "Item removed.", "success");
    } catch (err) {
        Swal.fire("Delete Failed", err.message, "error");
    }
}

// ======================= ADMIN ACTIVITY AUDIT LOGS =======================

function renderAuditLogsHtml() {
    const startItem = auditLogsState.total === 0 ? 0 : (auditLogsState.page - 1) * auditLogsState.limit + 1;
    const endItem = Math.min(auditLogsState.total, auditLogsState.page * auditLogsState.limit);

    const rows = auditLogsState.loading
        ? `<tr><td colspan="6" class="empty-row">Loading immutable Admin Activity Logs...</td></tr>`
        : auditLogsState.error
            ? `<tr><td colspan="6" class="empty-row" style="color:#b91c1c;">${escapeHtml(auditLogsState.error)}</td></tr>`
            : auditLogsState.logs.length === 0
                ? `<tr><td colspan="6" class="empty-row">No admin activity logs match the current filters.</td></tr>`
                : auditLogsState.logs.map((l, idx) => `
                    <tr>
                        <td>${startItem + idx}</td>
                        <td>${escapeHtml(formatDateTime(l.timestamp))}</td>
                        <td>
                            <div><b>${escapeHtml(l.adminEmail || "Admin")}</b></div>
                            <span class="uid-code">${escapeHtml(l.adminUid || "")}</span>
                        </td>
                        <td><span class="pill pill-info">${escapeHtml(l.action)}</span></td>
                        <td><code>${escapeHtml(l.collection)}${l.recordId ? "/" + escapeHtml(l.recordId) : ""}</code></td>
                        <td>${escapeHtml(l.summary || "")}</td>
                    </tr>
                `).join("");

    return `
        <div class="filter-toolbar">
            <input type="text" id="audit-search" class="search-box" placeholder="Search admin email, UID, action, summary..." value="${escapeHtml(auditLogsState.search)}">
            <button id="audit-refresh" class="btn btn-primary">Refresh Logs</button>
        </div>
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Date &amp; Time</th>
                        <th>Administrator</th>
                        <th>Action</th>
                        <th>Record Affected</th>
                        <th>Summary</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        <div class="pagination-bar">
            <span>Showing ${startItem}–${endItem} of ${auditLogsState.total} immutable audit entries</span>
            <div class="pagination-actions">
                <button id="audit-prev" class="btn btn-secondary btn-sm" ${auditLogsState.page <= 1 ? "disabled" : ""}>Previous</button>
                <span>Page ${auditLogsState.page} of ${auditLogsState.totalPages}</span>
                <button id="audit-next" class="btn btn-secondary btn-sm" ${auditLogsState.page >= auditLogsState.totalPages ? "disabled" : ""}>Next</button>
            </div>
        </div>
    `;
}

function bindAuditLogsControls() {
    const s = document.getElementById("audit-search");
    const ref = document.getElementById("audit-refresh");
    const prev = document.getElementById("audit-prev");
    const next = document.getElementById("audit-next");
    if (s) s.addEventListener("input", () => {
        auditLogsState.search = s.value.trim();
        auditLogsState.page = 1;
        clearTimeout(cmsAuditSearchTimer);
        cmsAuditSearchTimer = setTimeout(loadAuditLogs, 250);
    });
    if (ref) ref.addEventListener("click", loadAuditLogs);
    if (prev) prev.addEventListener("click", () => { if (auditLogsState.page > 1) { auditLogsState.page -= 1; loadAuditLogs(); } });
    if (next) next.addEventListener("click", () => { if (auditLogsState.page < auditLogsState.totalPages) { auditLogsState.page += 1; loadAuditLogs(); } });
}
