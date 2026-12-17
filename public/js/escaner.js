/* Vista móvil de consulta QR, ficha de activo e ingreso rápido de incidencias. */
(() => {
    "use strict";

    const state = {
        asset: null,
        cameraModal: null,
        scanner: null,
    };

    /** Busca el activo por el código canónico y muestra ficha e historial. */
    async function loadAsset(rawCode) {
        const code = window.extraerCodigoQR(rawCode);
        const input = document.getElementById("scanner-code-input");

        if (!code) {
            window.showAlert("Ingresa un código ACT válido o escanea su código QR.", "warning");
            input.focus();
            return;
        }

        input.value = code;

        try {
            const payload = await window.apiRequest("activos.php", { params: { codigo: code } });
            state.asset = payload.data.activo;
            renderAsset(payload.data);
        } catch (error) {
            state.asset = null;
            document.getElementById("scanner-asset-card").hidden = true;
            document.getElementById("scanner-history-card").hidden = true;
            document.getElementById("scanner-ticket-card").hidden = true;
            window.showAlert(error.message, error.status === 404 ? "warning" : "danger");
        }
    }

    /** Pinta los campos de la ficha con texto escapado por las APIs de nodos DOM. */
    function renderAsset(assetData) {
        const asset = assetData.activo;
        const history = Array.isArray(assetData.historial) ? assetData.historial : [];
        const status = document.getElementById("scanner-asset-status");
        status.className = "badge-soft mb-2";
        status.classList.add(
            asset.estado === "Operativo"
                ? "badge-sla-green"
                : asset.estado === "En Mantenimiento"
                    ? "badge-sla-yellow"
                    : "badge-sla-red"
        );
        status.textContent = asset.estado;
        document.getElementById("scanner-asset-name").textContent = asset.nombre;
        document.getElementById("scanner-asset-code").textContent = asset.codigo_activo;
        document.getElementById("scanner-asset-type").textContent = asset.tipo;
        document.getElementById("scanner-asset-model").textContent = `${asset.marca} ${asset.modelo}`;
        document.getElementById("scanner-asset-serial").textContent = asset.serie;
        document.getElementById("scanner-asset-location").textContent = asset.ubicacion;
        document.getElementById("scanner-asset-card").hidden = false;

        renderHistory(history, Number(assetData.total_incidencias || history.length));
        const ticketCard = document.getElementById("scanner-ticket-card");
        ticketCard.hidden = asset.estado === "De Baja";
        if (asset.estado === "De Baja") {
            window.showAlert("Este equipo está dado de baja y no admite nuevas incidencias.", "warning");
        }
    }

    /** Presenta resumen de incidencias previas para informar antes de abrir otra. */
    function renderHistory(history, total) {
        const card = document.getElementById("scanner-history-card");
        const list = document.getElementById("scanner-history-list");
        list.replaceChildren();
        document.getElementById("scanner-history-count").textContent =
            `${total} incidencia${total === 1 ? "" : "s"} registrada${total === 1 ? "" : "s"}`;

        if (history.length === 0) {
            const empty = document.createElement("p");
            empty.className = "text-muted-custom small mb-0";
            empty.textContent = "Este equipo no tiene incidencias previas.";
            list.append(empty);
        } else {
            history.forEach((ticket) => {
                const item = document.createElement("article");
                item.className = "scanner-history-item";
                const heading = document.createElement("strong");
                heading.textContent = `${ticket.codigo_ticket} · ${ticket.estado}`;
                const detail = document.createElement("span");
                detail.textContent = `${ticket.titulo} · ${window.formatDate(ticket.fecha_creacion)}`;
                const description = document.createElement("p");
                description.className = "ticket-history-description mb-0";
                description.textContent = ticket.descripcion || "Sin descripción registrada.";

                const commentList = document.createElement("div");
                commentList.className = "ticket-history-comments";
                const comments = Array.isArray(ticket.comentarios) ? ticket.comentarios : [];

                if (comments.length === 0) {
                    const noComments = document.createElement("p");
                    noComments.className = "ticket-history-no-comments mb-0";
                    noComments.textContent = "Sin comentarios registrados.";
                    commentList.append(noComments);
                } else {
                    comments.forEach((comment) => {
                        const commentItem = document.createElement("div");
                        commentItem.className = "ticket-history-comment";

                        const commentMeta = document.createElement("span");
                        commentMeta.className = "ticket-history-comment-meta";
                        commentMeta.textContent = `${comment.autor || "Usuario"} · ${window.formatDate(comment.fecha)}`;

                        const message = document.createElement("p");
                        message.className = "ticket-history-comment-message";
                        message.textContent = comment.mensaje || "";
                        commentItem.append(commentMeta, message);
                        commentList.append(commentItem);
                    });
                }

                item.append(heading, detail, description, commentList);
                list.append(item);
            });
        }

        card.hidden = false;
    }

    /** Atiende tanto el envío del código como la captura del escáner óptico USB. */
    async function submitLookup(event) {
        event.preventDefault();
        await loadAsset(document.getElementById("scanner-code-input").value);
    }

    /** Detiene cámara y limpia los recursos visuales del lector QR. */
    async function stopCameraScanner() {
        if (!state.scanner) {
            return;
        }

        try {
            if (state.scanner.isScanning) {
                await state.scanner.stop();
            }
            await state.scanner.clear();
        } catch (error) {
            // La cámara también puede terminar por pérdida de permiso o cierre del navegador.
        }

        state.scanner = null;
    }

    /** Abre la cámara tras presentar el modal para evitar fallos de tamaño del lector. */
    async function startCameraScanner() {
        if (typeof window.Html5Qrcode !== "function") {
            window.showAlert("No se cargó la biblioteca del lector QR. Revisa la conexión.", "danger");
            return;
        }

        await stopCameraScanner();
        state.scanner = new window.Html5Qrcode("scanner-camera-reader");

        try {
            await state.scanner.start(
                { facingMode: "environment" },
                { fps: 10, qrbox: { width: 240, height: 240 } },
                async (decodedText) => {
                    await stopCameraScanner();
                    state.cameraModal.hide();
                    await loadAsset(decodedText);
                },
                () => { }
            );
        } catch (error) {
            await stopCameraScanner();
            window.showAlert("No se pudo abrir la cámara. Comprueba permisos y HTTPS en la red local.", "warning");
        }
    }

    /** Crea una incidencia con el activo consultado y la prioridad elegida. */
    async function submitTicket(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const button = document.getElementById("scanner-ticket-submit");

        if (!state.asset) {
            window.showAlert("Primero consulta un activo válido.", "warning");
            return;
        }

        if (!form.checkValidity()) {
            form.classList.add("was-validated");
            return;
        }

        const body = {
            codigo_activo: state.asset.codigo_activo,
            titulo: document.getElementById("scanner-ticket-title").value.trim(),
            prioridad: document.getElementById("scanner-ticket-priority").value,
            descripcion: document.getElementById("scanner-ticket-description").value.trim(),
        };

        if (Object.values(body).some((value) => value === "")) {
            window.showAlert("Completa todos los datos obligatorios de la incidencia.", "warning");
            return;
        }

        button.disabled = true;
        try {
            const payload = await window.apiRequest("tickets.php", {
                method: "POST",
                body,
            });
            form.reset();
            form.classList.remove("was-validated");
            window.showAlert(`Incidencia ${payload.data.codigo_ticket} registrada correctamente.`, "success");
            await loadAsset(state.asset.codigo_activo);
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const session = await window.requireAuth();
        if (!session) {
            return;
        }

        state.cameraModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("scanner-camera-modal"));
        document.getElementById("scanner-lookup-form").addEventListener("submit", submitLookup);
        document.getElementById("scanner-ticket-form").addEventListener("submit", submitTicket);
        document.getElementById("scanner-camera-button").addEventListener("click", () => state.cameraModal.show());
        document.getElementById("scanner-camera-modal").addEventListener("shown.bs.modal", startCameraScanner);
        document.getElementById("scanner-camera-modal").addEventListener("hidden.bs.modal", stopCameraScanner);

        const initialCode = new URLSearchParams(window.location.search).get("codigo");
        if (initialCode) {
            await loadAsset(initialCode);
        }
    });
})();
