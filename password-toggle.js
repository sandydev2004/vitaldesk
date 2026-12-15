/**
 * Shared accessible Show/Hide Password toggle for VITALDESK.
 * Enhances static and dynamically rendered password inputs (e.g., SweetAlert modals)
 * without altering existing form validation or Firebase Authentication handlers.
 */
(function (global, doc) {
    if (!doc) return;

    const STYLE_ID = "vitaldesk-password-toggle-styles";

    const EYE_SVG =
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>' +
        '<circle cx="12" cy="12" r="3"></circle>' +
        "</svg>";

    const EYE_OFF_SVG =
        '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path>' +
        '<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path>' +
        '<path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path>' +
        '<line x1="1" y1="1" x2="23" y2="23"></line>' +
        "</svg>";

    function injectStyles() {
        if (doc.getElementById(STYLE_ID)) return;
        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = [
            ".vd-password-wrap {",
            "    position: relative;",
            "    display: block;",
            "    width: 100%;",
            "    box-sizing: border-box;",
            "}",
            ".vd-password-wrap.vd-swal-wrap {",
            "    width: auto;",
            "    margin: 1em 2em 3px;",
            "}",
            ".vd-password-wrap > input.vd-password-input {",
            "    width: 100%;",
            "    box-sizing: border-box;",
            "    padding-right: 42px !important;",
            "}",
            ".vd-password-wrap.vd-swal-wrap > input.swal2-input.vd-password-input {",
            "    width: 100% !important;",
            "    margin: 0 !important;",
            "}",
            ".vd-password-wrap > input.vd-password-input::-ms-reveal,",
            ".vd-password-wrap > input.vd-password-input::-ms-clear {",
            "    display: none;",
            "}",
            ".vd-password-toggle {",
            "    position: absolute;",
            "    right: 8px;",
            "    top: 50%;",
            "    transform: translateY(-50%);",
            "    display: inline-flex;",
            "    align-items: center;",
            "    justify-content: center;",
            "    width: 32px;",
            "    height: 32px;",
            "    padding: 0;",
            "    margin: 0;",
            "    border: none;",
            "    border-radius: 6px;",
            "    background: transparent;",
            "    color: #475569;",
            "    cursor: pointer;",
            "    line-height: 1;",
            "    z-index: 3;",
            "    touch-action: manipulation;",
            "    transition: color 0.15s ease, background-color 0.15s ease;",
            "}",
            ".vd-password-toggle:hover {",
            "    color: #0284c7;",
            "    background: rgba(2, 132, 199, 0.08);",
            "}",
            ".vd-password-toggle:focus-visible {",
            "    outline: 2px solid #0284c7;",
            "    outline-offset: 1px;",
            "}",
            "@media (max-width: 480px) {",
            "    .vd-password-wrap.vd-swal-wrap {",
            "        margin: 1em 0.5em 3px;",
            "    }",
            "    .vd-password-toggle {",
            "        width: 36px;",
            "        height: 36px;",
            "        right: 6px;",
            "    }",
            "    .vd-password-wrap > input.vd-password-input {",
            "        padding-right: 46px !important;",
            "    }",
            "}"
        ].join("\n");
        (doc.head || doc.documentElement).appendChild(style);
    }

    function updateToggleUi(button, isVisible) {
        button.innerHTML = isVisible ? EYE_OFF_SVG : EYE_SVG;
        const label = isVisible ? "Hide password" : "Show password";
        button.setAttribute("aria-label", label);
        button.setAttribute("title", label);
        button.setAttribute("aria-pressed", isVisible ? "true" : "false");
    }

    function enhanceInput(input) {
        if (!input || input.tagName !== "INPUT") return null;
        if (input.dataset.vdPasswordEnhanced === "true") {
            return input.parentElement && input.parentElement.querySelector(".vd-password-toggle");
        }
        if (String(input.type || "").toLowerCase() !== "password") return null;

        injectStyles();

        const isSwal = input.classList.contains("swal2-input");
        let wrap = input.parentElement;
        if (!wrap || !wrap.classList.contains("vd-password-wrap")) {
            wrap = doc.createElement("div");
            wrap.className = isSwal ? "vd-password-wrap vd-swal-wrap" : "vd-password-wrap";
            if (input.parentNode) {
                input.parentNode.insertBefore(wrap, input);
            }
            wrap.appendChild(input);
        } else if (isSwal && !wrap.classList.contains("vd-swal-wrap")) {
            wrap.classList.add("vd-swal-wrap");
        }

        input.classList.add("vd-password-input");
        input.dataset.vdPasswordEnhanced = "true";

        const toggleBtn = doc.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "vd-password-toggle";
        updateToggleUi(toggleBtn, false);

        toggleBtn.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            const currentlyHidden = input.type === "password";
            input.type = currentlyHidden ? "text" : "password";
            updateToggleUi(toggleBtn, currentlyHidden);
        });

        wrap.appendChild(toggleBtn);
        return toggleBtn;
    }

    function enhanceAll(root) {
        const container = root && root.querySelectorAll ? root : doc;
        const inputs = container.querySelectorAll('input[type="password"]');
        for (let i = 0; i < inputs.length; i++) {
            enhanceInput(inputs[i]);
        }
    }

    function initObserver() {
        enhanceAll(doc);
        if (typeof global.MutationObserver !== "function" || !doc.body) return;
        const observer = new global.MutationObserver(function (mutations) {
            for (let i = 0; i < mutations.length; i++) {
                const added = mutations[i].addedNodes;
                for (let j = 0; j < added.length; j++) {
                    const node = added[j];
                    if (node.nodeType !== 1) continue;
                    if (node.tagName === "INPUT" && String(node.type || "").toLowerCase() === "password") {
                        enhanceInput(node);
                    } else if (node.querySelectorAll) {
                        enhanceAll(node);
                    }
                }
            }
        });
        observer.observe(doc.body, { childList: true, subtree: true });
    }

    if (doc.readyState === "loading") {
        doc.addEventListener("DOMContentLoaded", initObserver);
    } else {
        initObserver();
    }

    global.VITALDESK_PASSWORD = Object.freeze({
        enhance: enhanceInput,
        enhanceAll: enhanceAll
    });
})(window, document);
