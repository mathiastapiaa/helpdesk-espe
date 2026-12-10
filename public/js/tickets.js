/* Registro de incidencias, lectura QR, seguimiento y acciones sobre tickets. */
(() => {
    "use strict";

    const state = {
        tickets: [],
        assets: [],
        selectedTicketId: null,
        ticketModal: null,
        commentsModal: null,
        qrModal: null,
        scanner: null,
        searchTimer: null,
    };

    const STATUS_TRANSITIONS = {
        "Abierto": ["En Proceso"],
        "En Proceso": ["Abierto", "Resuelto"],
        "Resuelto": ["En Proceso", "Cerrado"],
        "Cerrado": [],
    };

    /** Agrega una opción de equipo de forma segura al selector del formulario. */
    function addSelectOption(select, value, label, selected = false) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = selected;
        select.append(option);
        return option;
    }

    /** Carga activos disponibles; la API y MongoDB limitan la búsqueda. */
    async function loadAssets(selectedCode = "", selectedAsset = null) {
        const payload = await window.apiRequest("activos.php", {
            params: { page: 1, limit: 100 },
        });
        state.assets = (payload.data || []).filter((asset) => asset.estado !== "De Baja");

        // Mantiene disponible el activo leído aunque no esté en la primera página del inventario.
        if (
            selectedAsset
            && selectedAsset.estado !== "De Baja"
            && !state.assets.some((asset) => asset.codigo_activo === selectedAsset.codigo_activo)
        ) {
            state.assets.unshift(selectedAsset);
        }

        const select = document.getElementById("ticket-asset");
        const previousCode = selectedCode || select.value;
        select.replaceChildren();
        addSelectOption(select, "", "Selecciona el activo relacionado");

        state.assets.forEach((asset) => {
            addSelectOption(
                select,
                asset.codigo_activo,
                `${asset.codigo_activo} · ${asset.nombre}`,
                asset.codigo_activo === previousCode
            );
        });
    }

    /** Carga técnicos desde el endpoint administrativo o asigna al técnico en sesión. */
    async function loadAssignees() {
        const select = document.getElementById("ticket-assignee");
        select.replaceChildren();
        addSelectOption(select, "", "Sin asignar");

        if (window.currentUser.rol === "Tecnico") {
            addSelectOption(
                select,
                window.currentUser.id,
                `${window.currentUser.nombre} (yo)`,
                true
            );
            return;
        }

        try {
            const payload = await window.apiRequest("usuarios.php", {
                params: { page: 1, limit: 100 },
            });
            (payload.data || [])
                .filter((user) => user.rol === "Tecnico")
                .forEach((user) => addSelectOption(select, user._id, user.nombre));
        } catch (error) {
            // La creación de tickets sigue disponible aunque no se pueda listar técnicos.
            window.showAlert(`No se pudieron cargar técnicos: ${error.message}`, "warning");
        }
    }

    /** Asigna tono visual a prioridad y estado con clases locales controladas. */
    function badgeClass(value) {
        const styles = {
            Critica: "badge-sla-red",
            Alta: "badge-sla-yellow",
            Media: "badge-sla-green",
            Baja: "badge-sla-neutral",
            Abierto: "badge-sla-yellow",
            "En Proceso": "badge-sla-green",
            Resuelto: "badge-sla-green",
            Cerrado: "badge-sla-neutral",
        };
        return styles[value] || "badge-sla-neutral";
    }

    /** Crea un botón delegado de acción para una fila. */
    function createActionButton(label, icon, action, ticket, className = "btn-outline-secondary") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `btn btn-sm ${className}`;
        button.dataset.action = action;
        button.dataset.ticketId = ticket._id;
        button.title = label;
        button.setAttribute("aria-label", `${label}: ${ticket.codigo_ticket}`);

        const iconElement = document.createElement("i");
        iconElement.className = `bi ${icon}`;
        iconElement.setAttribute("aria-hidden", "true");
        button.append(iconElement);
        return button;
    }

    /** Añade opciones de transición válidas para evitar cambios rechazados por el API. */
    function createStatusSelect(ticket) {
        const select = document.createElement("select");
        select.className = "form-select form-select-sm ticket-status-select";
        select.dataset.ticketId = ticket._id;
        select.setAttribute("aria-label", `Cambiar estado de ${ticket.codigo_ticket}`);
        addSelectOption(select, "", "Cambiar estado");
        (STATUS_TRANSITIONS[ticket.estado] || []).forEach((status) => {
            addSelectOption(select, status, status);
        });
        select.disabled = (STATUS_TRANSITIONS[ticket.estado] || []).length === 0;
        return select;
    }

    /** Construye una fila de ticket con los badges de prioridad, estado y semáforo SLA. */
    function createTicketRow(ticket) {
        const row = document.createElement("tr");
        window.appendCell(row, ticket.codigo_ticket, "font-monospace text-nowrap");
        const titleCell = window.appendCell(row, "");
        const title = document.createElement("strong");
        title.textContent = ticket.titulo;
        const description = document.createElement("span");
        description.className = "d-block small text-muted-custom text-truncate ticket-description-cell";
        description.textContent = ticket.descripcion;
        titleCell.append(title, description);
        window.appendCell(row, ticket.codigo_activo);

        const priorityCell = document.createElement("td");
        priorityCell.append(window.createBadge(ticket.prioridad, badgeClass(ticket.prioridad)));
        row.append(priorityCell);

        const statusCell = document.createElement("td");
        statusCell.append(window.createBadge(ticket.estado, badgeClass(ticket.estado)));
        row.append(statusCell);

        const slaCell = document.createElement("td");
        const sla = window.semaforoSla(ticket);
        slaCell.append(window.createBadge(sla.label, sla.className));
        row.append(slaCell);
        window.appendCell(row, window.formatDate(ticket.fecha_creacion), "text-nowrap");

        const actionsCell = document.createElement("td");
        actionsCell.className = "text-end";
        const actions = document.createElement("div");
        actions.className = "d-inline-flex flex-wrap justify-content-end align-items-center gap-1";
        actions.append(createActionButton("Comentarios", "bi-chat-left-text", "comments", ticket, "btn-outline-success"));

        if (["Resuelto", "Cerrado"].includes(ticket.estado)) {
            actions.append(createActionButton("Descargar acta PDF", "bi-file-earmark-pdf", "pdf", ticket, "btn-outline-danger"));
        }

        if (["Admin", "Tecnico"].includes(window.currentUser?.rol)) {
            actions.append(createStatusSelect(ticket));
        }

        if (window.currentUser?.rol === "Admin" && ticket.estado === "Abierto" && !(ticket.comentarios || []).length) {
            actions.append(createActionButton("Eliminar ticket", "bi-trash", "delete", ticket, "btn-outline-danger"));
        }

        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    }

    /** Pinta tickets en orden ya definido por el servidor. */
    function renderTickets(tickets) {
        const tbody = document.getElementById("tickets-table-body");
        tbody.replaceChildren();

        if (tickets.length === 0) {
            window.renderTableMessage(tbody, 8, "No hay tickets que coincidan con los filtros.");
            return;
        }

        tickets.forEach((ticket) => tbody.append(createTicketRow(ticket)));
    }

    /** Consulta al API usando filtros enviados a MongoDB, incluyendo el rol de sesión. */
    async function loadTickets() {
        const tbody = document.getElementById("tickets-table-body");
        window.renderTableMessage(tbody, 8, "Cargando tickets…");
        const params = {
            page: 1,
            limit: 100,
            q: document.getElementById("ticket-search").value.trim(),
            estado: document.getElementById("ticket-filter-status").value,
            prioridad: document.getElementById("ticket-filter-priority").value,
        };

        try {
            const payload = await window.apiRequest("tickets.php", { params });
            state.tickets = payload.data || [];
            renderTickets(state.tickets);
        } catch (error) {
            window.renderTableMessage(tbody, 8, error.message);
            window.showAlert(error.message, "danger");
        }
    }

    /** Resalta el activo escaneado y advierte si ya tiene tickets históricos. */
    function showScannedAsset(assetData) {
        const asset = assetData.activo;
        const summary = document.getElementById("ticket-asset-summary");
        const historyAlert = document.getElementById("ticket-asset-history-alert");
        document.getElementById("ticket-asset-name").textContent = asset.nombre;
        document.getElementById("ticket-asset-detail").textContent = `${asset.codigo_activo} · ${asset.tipo} · ${asset.ubicacion}`;
        summary.hidden = false;
        historyAlert.replaceChildren();
        document.getElementById("hid-qr-input").value = asset.codigo_activo;
        document.getElementById("ticket-asset").value = asset.codigo_activo;

        const count = Number(assetData.total_incidencias || 0);
        if (count > 0) {
            const alert = document.createElement("div");
            alert.className = "alert alert-warning py-2 mb-0";
            alert.textContent = `Este equipo registra ${count} incidencia${count === 1 ? "" : "s"} previa${count === 1 ? "" : "s"}. El historial está disponible en los tickets.`;
            historyAlert.append(alert);
        } else {
            const alert = document.createElement("div");
            alert.className = "alert alert-success py-2 mb-0";
            alert.textContent = "No hay incidencias previas registradas para este equipo.";
            historyAlert.append(alert);
        }
    }

    /** Convierte una lectura de cámara o escáner HID en una consulta del activo. */
    async function lookupScannedCode(rawValue) {
        const code = window.extraerCodigoQR(rawValue);
        if (!code) {
            window.showAlert("El QR no contiene un código de activo válido.", "warning");
            return;
        }

        try {
            const payload = await window.apiRequest("activos.php", { params: { codigo: code } });
            showScannedAsset(payload.data);
            await loadAssets(code, assetData.activo);
            window.showAlert(`Equipo ${code} seleccionado para la nueva incidencia.`, "success");
        } catch (error) {
            window.showAlert(error.message, error.status === 404 ? "warning" : "danger");
        }
    }

    /** Detiene la cámara y limpia su elemento al salir del modal QR. */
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
            // El lector puede haberse detenido al cerrar el navegador o perder permiso.
        }

        state.scanner = null;
    }

    /** Inicializa html5-qrcode al abrir el modal y completa la ficha al detectar un QR. */
    async function startCameraScanner() {
        if (typeof window.Html5Qrcode !== "function") {
            window.showAlert("No se cargó la biblioteca del lector QR. Revisa la conexión.", "danger");
            return;
        }

        await stopCameraScanner();
        state.scanner = new window.Html5Qrcode("ticket-qr-reader");

        try {
            await state.scanner.start(
                { facingMode: "environment" },
                { fps: 10, qrbox: { width: 240, height: 240 } },
                async (decodedText) => {
                    await stopCameraScanner();
                    state.qrModal.hide();
                    await lookupScannedCode(decodedText);
                },
                () => { }
            );
        } catch (error) {
            await stopCameraScanner();
            window.showAlert("No se pudo abrir la cámara. Verifica permisos y HTTPS en la red local.", "warning");
        }
    }

    /** Envía el formulario de incidencia y conserva el equipo escaneado como selección. */
    async function submitTicket(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const button = document.getElementById("ticket-submit-button");

        if (!form.checkValidity()) {
            form.classList.add("was-validated");
            return;
        }

        const body = {
            codigo_activo: document.getElementById("ticket-asset").value,
            titulo: document.getElementById("ticket-title").value.trim(),
            descripcion: document.getElementById("ticket-description").value.trim(),
            prioridad: document.getElementById("ticket-priority").value,
        };
        const assigneeId = document.getElementById("ticket-assignee").value;
        if (["Admin", "Tecnico"].includes(window.currentUser.rol) && assigneeId) {
            body.tecnico_asignado_id = assigneeId;
        }

        if (Object.values(body).some((value) => value === "")) {
            window.showAlert("Completa los datos obligatorios de la incidencia.", "warning");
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
            state.ticketModal.hide();
            window.showAlert(`Ticket ${payload.data.codigo_ticket} creado.`, "success");
            await loadTickets();
            await loadAssets();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Dibuja el historial de comentarios anidados mediante nodos DOM seguros. */
    function renderComments(ticket) {
        const list = document.getElementById("ticket-comments-list");
        list.replaceChildren();
        document.getElementById("ticket-comments-code").textContent = `${ticket.codigo_ticket} · ${ticket.titulo}`;
        const comments = Array.isArray(ticket.comentarios) ? ticket.comentarios : [];

        if (comments.length === 0) {
            const empty = document.createElement("p");
            empty.className = "text-muted-custom small";
            empty.textContent = "Todavía no hay comentarios en el historial.";
            list.append(empty);
        } else {
            comments.forEach((comment) => {
                const entry = document.createElement("article");
                entry.className = "comment-entry";
                const meta = document.createElement("div");
                meta.className = "comment-meta";
                const author = document.createElement("strong");
                author.textContent = comment.autor || "Usuario";
                const role = document.createElement("span");
                role.textContent = comment.rol || "";
                const date = document.createElement("time");
                date.textContent = window.formatDate(comment.fecha);
                meta.append(author, role, date);
                const message = document.createElement("p");
                message.className = "comment-message";
                message.textContent = comment.mensaje || "";
                entry.append(meta, message);
                list.append(entry);
            });
        }

        const form = document.getElementById("ticket-comment-form");
        form.hidden = ticket.estado === "Cerrado";
    }

    /** Abre seguimiento consultando la versión más reciente del ticket. */
    async function openComments(ticketId) {
        try {
            const payload = await window.apiRequest("tickets.php", { params: { id: ticketId } });
            state.selectedTicketId = ticketId;
            renderComments(payload.data);
            state.commentsModal.show();
        } catch (error) {
            window.showAlert(error.message, "danger");
        }
    }

    /** Guarda un comentario anidado y vuelve a cargar el historial completo. */
    async function submitComment(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const message = document.getElementById("ticket-comment-message").value.trim();
        const button = document.getElementById("ticket-comment-submit");

        if (!form.checkValidity() || message === "") {
            form.classList.add("was-validated");
            return;
        }

        button.disabled = true;
        try {
            await window.apiRequest("tickets.php", {
                method: "POST",
                params: { id: state.selectedTicketId },
                body: { mensaje: message },
            });
            form.reset();
            form.classList.remove("was-validated");
            await openComments(state.selectedTicketId);
            await loadTickets();
            window.showAlert("Comentario agregado al historial.", "success");
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Cambia estado solo a una transición permitida por el servidor. */
    async function changeTicketStatus(ticketId, status) {
        if (!status) {
            return;
        }

        try {
            const result = await window.apiRequest("tickets.php", {
                method: "PUT",
                params: { id: ticketId },
                body: { estado: status },
            });
            window.showAlert(result.mensaje || "Estado actualizado.", "success");
            await loadTickets();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
            await loadTickets();
        }
    }

    /** Descarga el acta PDF codificada en la respuesta JSON de la API. */
    async function downloadTicketReport(ticketId) {
        try {
            const payload = await window.apiRequest("reporte_pdf.php", { params: { id: ticketId } });
            window.downloadBase64File(payload.data);
        } catch (error) {
            window.showAlert(error.message, error.status === 404 ? "warning" : "danger");
        }
    }

    /** Permite borrar tickets únicamente al rol Admin si la API confirma la regla. */
    async function deleteTicket(ticketId) {
        const ticket = state.tickets.find((item) => item._id === ticketId);
        if (!ticket || !window.confirm(`¿Eliminar el ticket ${ticket.codigo_ticket}?`)) {
            return;
        }

        try {
            const result = await window.apiRequest("tickets.php", {
                method: "DELETE",
                params: { id: ticketId },
            });
            window.showAlert(result.mensaje || "Ticket eliminado.", "success");
            await loadTickets();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        }
    }

    /** Atiende acciones de botones y selectores añadidos dinámicamente a la tabla. */
    function bindTicketTable() {
        const tbody = document.getElementById("tickets-table-body");
        tbody.addEventListener("click", async (event) => {
            const button = event.target.closest("button[data-action]");
            if (!button) {
                return;
            }

            const { ticketId, action } = button.dataset;
            if (action === "comments") {
                await openComments(ticketId);
            } else if (action === "pdf") {
                await downloadTicketReport(ticketId);
            } else if (action === "delete") {
                await deleteTicket(ticketId);
            }
        });
        tbody.addEventListener("change", (event) => {
            const select = event.target.closest("select[data-ticket-id]");
            if (select) {
                changeTicketStatus(select.dataset.ticketId, select.value);
            }
        });
    }

    /** Evita que un lector USB envíe el formulario actual al pulsar Enter. */
    function bindHidScanner() {
        document.getElementById("hid-qr-input").addEventListener("keydown", async (event) => {
            if (event.key !== "Enter") {
                return;
            }

            event.preventDefault();
            const input = event.currentTarget;
            const value = input.value;
            input.value = "";
            await lookupScannedCode(value);
        });
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const session = await window.requireAuth();
        if (!session) {
            return;
        }

        state.ticketModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("ticket-create-modal"));
        state.commentsModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("ticket-comments-modal"));
        state.qrModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("ticket-qr-modal"));
        document.getElementById("ticket-create-form").addEventListener("submit", submitTicket);
        document.getElementById("ticket-comment-form").addEventListener("submit", submitComment);
        document.getElementById("ticket-qr-modal").addEventListener("shown.bs.modal", startCameraScanner);
        document.getElementById("ticket-qr-modal").addEventListener("hidden.bs.modal", stopCameraScanner);
        document.getElementById("ticket-filter-status").addEventListener("change", loadTickets);
        document.getElementById("ticket-filter-priority").addEventListener("change", loadTickets);
        document.getElementById("ticket-search").addEventListener("input", () => {
            window.clearTimeout(state.searchTimer);
            state.searchTimer = window.setTimeout(loadTickets, 250);
        });
        bindTicketTable();
        bindHidScanner();

        try {
            await Promise.all([loadAssets(), loadAssignees()]);
            await loadTickets();
        } catch (error) {
            window.showAlert(error.message, "danger");
        }
    });
})();
