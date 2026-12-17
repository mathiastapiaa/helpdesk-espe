/* Registro de incidencias, lectura QR, seguimiento y acciones sobre tickets. */
(() => {
    "use strict";

    const state = {
        tickets: [],
        assets: [],
        technicians: [],
        selectedTicketId: null,
        ticketModal: null,
        commentsModal: null,
        qrModal: null,
        scanner: null,
        returnToCreateModal: false,
        assetHistoryRequest: 0,
        ticketRefreshPending: false,
        sortField: null,
        sortDirection: 1,
    };

    const STATUS_TRANSITIONS = {
        "Abierto": ["En Proceso"],
        "En Proceso": ["Resuelto"],
        "Resuelto": ["Cerrado"],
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
            && !state.assets.some((asset) => asset.codigo_activo === selectedAsset.codigo_activo)
        ) {
            state.assets.unshift(selectedAsset);
        }

        const select = document.getElementById("ticket-asset");
        const previousCode = selectedCode || select.value;
        select.replaceChildren();
        addSelectOption(select, "", "Selecciona el activo relacionado");

        state.assets.forEach((asset) => {
            const option = addSelectOption(
                select,
                asset.codigo_activo,
                `${asset.codigo_activo} · ${asset.nombre}${asset.estado === "De Baja" ? " · De baja" : ""}`,
                asset.codigo_activo === previousCode
            );

            // Un activo dado de baja puede mostrarse seleccionado al escanearlo,
            // pero no queda disponible para una selección manual posterior.
            option.disabled = asset.estado === "De Baja";
        });
    }

    /** Carga el catálogo de técnicos solo para el rol Admin. */
    async function loadAssignees() {
        const select = document.getElementById("ticket-assignee");
        select.replaceChildren();
        addSelectOption(select, "", "Sin asignar");

        if (window.currentUser.rol !== "Admin") {
            return;
        }

        try {
            const firstPage = await window.apiRequest("usuarios.php", {
                params: { page: 1, limit: 100 },
            });
            const totalPages = Math.ceil((firstPage.paginacion?.total || 0) / 100);
            const remainingPages = await Promise.all(
                Array.from({ length: Math.max(0, totalPages - 1) }, (_, index) => (
                    window.apiRequest("usuarios.php", {
                        params: { page: index + 2, limit: 100 },
                    })
                ))
            );
            const users = [
                ...(firstPage.data || []),
                ...remainingPages.flatMap((page) => page.data || []),
            ];
            state.technicians = users.filter((user) => user.rol === "Tecnico");
            state.technicians.forEach((user) => {
                addSelectOption(select, user._id, user.nombre);
            });
        } catch (error) {
            // La lista de tickets sigue disponible aunque no se pueda cargar el catálogo.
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
        return select;
    }

    /** Crea el selector de asignación que solo ve el administrador. */
    function createTechnicianSelect(ticket) {
        const select = document.createElement("select");
        select.className = "form-select form-select-sm ticket-assignee-select";
        select.dataset.ticketId = ticket._id;
        select.dataset.action = "assign-technician";
        select.setAttribute("aria-label", `Técnico asignado a ${ticket.codigo_ticket}`);

        const currentTechnician = ticket.tecnico_asignado || null;
        addSelectOption(select, "", "Sin asignar", currentTechnician === null);

        if (
            currentTechnician
            && !state.technicians.some((technician) => technician._id === currentTechnician.id)
        ) {
            addSelectOption(select, currentTechnician.id, currentTechnician.nombre, true);
        }

        state.technicians.forEach((technician) => {
            addSelectOption(
                select,
                technician._id,
                technician.nombre,
                technician._id === currentTechnician?.id
            );
        });

        return select;
    }

    /** Devuelve una copia ordenada localmente con la jerarquía propia de cada columna. */
    function sortedTickets(tickets) {
        if (!state.sortField) {
            return [...tickets];
        }

        // Define las jerarquías de prioridad, estado y semáforo en orden ascendente.
        const priorityOrder = { Critica: 0, Alta: 1, Media: 2, Baja: 3 };
        const statusOrder = { Abierto: 0, "En Proceso": 1, Resuelto: 2, Cerrado: 3 };
        const slaOrder = {
            "SLA vencido": 0,
            "SLA incumplido": 0,
            "SLA próximo": 1,
            "SLA en tiempo": 2,
            "SLA cumplido": 3,
        };
        const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });

        return [...tickets].sort((left, right) => {
            let comparison = 0;

            if (state.sortField === "prioridad") {
                comparison = (priorityOrder[left.prioridad] ?? 99) - (priorityOrder[right.prioridad] ?? 99);
            } else if (state.sortField === "creado") {
                comparison = new Date(left.fecha_creacion).getTime() - new Date(right.fecha_creacion).getTime();
            } else if (state.sortField === "activo") {
                comparison = collator.compare(left.nombre_activo || left.codigo_activo, right.nombre_activo || right.codigo_activo);
            } else if (state.sortField === "tecnico") {
                comparison = collator.compare(
                    left.tecnico_asignado?.nombre || "Sin asignar",
                    right.tecnico_asignado?.nombre || "Sin asignar"
                );
            } else if (state.sortField === "estado") {
                comparison = (statusOrder[left.estado] ?? 99) - (statusOrder[right.estado] ?? 99);
            } else if (state.sortField === "sla") {
                const leftSla = window.semaforoSla(left).label;
                const rightSla = window.semaforoSla(right).label;
                comparison = (slaOrder[leftSla] ?? 99) - (slaOrder[rightSla] ?? 99);
            } else if (state.sortField === "incidencia") {
                comparison = collator.compare(left.titulo || "", right.titulo || "");
            } else {
                comparison = new Date(left.fecha_creacion).getTime() - new Date(right.fecha_creacion).getTime();
            }

            return comparison * state.sortDirection;
        });
    }

    /** Actualiza flechas y estado accesible de los encabezados ordenables. */
    function updateSortIndicators() {
        document.querySelectorAll("[data-sort]").forEach((button) => {
            const heading = button.closest("th");
            const indicator = button.querySelector(".sort-indicator");
            const isActive = button.dataset.sort === state.sortField;

            heading.setAttribute(
                "aria-sort",
                isActive ? (state.sortDirection === 1 ? "ascending" : "descending") : "none"
            );
            indicator.textContent = isActive ? (state.sortDirection === 1 ? "▲" : "▼") : "↕";
        });
    }

    /** Ordena por una columna y alterna ascendente/descendente al repetir el clic. */
    function toggleSort(field) {
        if (state.sortField === field) {
            state.sortDirection *= -1;
        } else {
            state.sortField = field;
            state.sortDirection = 1;
        }

        renderTickets(state.tickets);
    }

    /** Construye una fila de ticket con el activo, técnico, SLA y acciones. */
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
        const assetCell = document.createElement("td");
        const assetName = document.createElement("strong");
        assetName.className = "d-block";
        assetName.textContent = ticket.nombre_activo || "Activo no encontrado";
        const assetCode = document.createElement("span");
        assetCode.className = "small text-muted-custom font-monospace";
        assetCode.textContent = ticket.codigo_activo;
        assetCell.append(assetName, assetCode);
        row.append(assetCell);

        const technicianCell = document.createElement("td");
        if (window.currentUser?.rol === "Admin") {
            technicianCell.append(createTechnicianSelect(ticket));
        } else {
            technicianCell.textContent = ticket.tecnico_asignado?.nombre || "Sin asignar";
        }
        row.append(technicianCell);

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
        const commentCount = Array.isArray(ticket.comentarios) ? ticket.comentarios.length : 0;
        const commentsButton = createActionButton(
            `Comentarios (${commentCount})`,
            "bi-chat-left-text",
            "comments",
            ticket,
            "btn-outline-success"
        );
        const countBadge = document.createElement("span");
        countBadge.className = "badge text-bg-light ms-1";
        countBadge.textContent = String(commentCount);
        commentsButton.append(countBadge);
        actions.append(commentsButton);

        if (["Resuelto", "Cerrado"].includes(ticket.estado)) {
            actions.append(createActionButton("Descargar acta PDF", "bi-file-earmark-pdf", "pdf", ticket, "btn-outline-danger"));
        }

        if (
            ["Admin", "Tecnico"].includes(window.currentUser?.rol)
            && ticket.estado !== "Cerrado"
        ) {
            actions.append(createStatusSelect(ticket));
        }

        if (window.currentUser?.rol === "Admin" && ticket.estado === "Abierto" && !(ticket.comentarios || []).length) {
            actions.append(createActionButton("Eliminar ticket", "bi-trash", "delete", ticket, "btn-outline-danger"));
        }

        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    }

    /** Filtra los tickets cargados sin nuevas solicitudes al servidor. */
    function filterLoadedTickets() {
        const searchTerm = document.getElementById("ticket-search").value.trim().toLocaleLowerCase("es");
        const priorityFilter = document.getElementById("ticket-filter-priority").value;
        const statusFilter = document.getElementById("ticket-filter-status").value;

        return state.tickets.filter((ticket) => {
            if (priorityFilter && ticket.prioridad !== priorityFilter) {
                return false;
            }

            if (statusFilter && ticket.estado !== statusFilter) {
                return false;
            }

            if (!searchTerm) {
                return true;
            }

            const searchableValues = [
                ticket.codigo_ticket,
                ticket.codigo,
                ticket.titulo,
                ticket.descripcion,
                ticket.codigo_activo,
                ticket.activo_codigo,
                ticket.nombre_activo,
                ticket.activo_nombre,
            ];

            return searchableValues.some((value) => (
                String(value || "").toLocaleLowerCase("es").includes(searchTerm)
            ));
        });
    }

    /** Pinta el resultado de filtros locales y ordenamiento en el navegador. */
    function renderTickets() {
        const tbody = document.getElementById("tickets-table-body");
        tbody.replaceChildren();
        updateSortIndicators();
        const filteredTickets = filterLoadedTickets();

        if (filteredTickets.length === 0) {
            window.renderTableMessage(tbody, 9, "No hay tickets que coincidan con los filtros.");
            return;
        }

        sortedTickets(filteredTickets).forEach((ticket) => tbody.append(createTicketRow(ticket)));
    }

    /** Carga tickets paginados una vez; la búsqueda y los filtros se aplican localmente. */
    async function loadTickets(options = {}) {
        const tbody = document.getElementById("tickets-table-body");
        const background = options.background === true;

        if (!background) {
            window.renderTableMessage(tbody, 9, "Cargando tickets…");
        }

        try {
            const firstPage = await window.apiRequest("tickets.php", {
                params: { page: 1, limit: 100 },
            });
            const allTickets = [...(firstPage.data || [])];
            const totalTickets = Number(firstPage.paginacion?.total || allTickets.length);
            const totalPages = Math.ceil(totalTickets / 100);

            // Trae el resto de páginas para que los filtros locales cubran todo el inventario.
            for (let page = 2; page <= totalPages; page += 1) {
                const nextPage = await window.apiRequest("tickets.php", {
                    params: { page, limit: 100 },
                });
                allTickets.push(...(nextPage.data || []));
            }

            state.tickets = allTickets;
            renderTickets();
        } catch (error) {
            if (!background) {
                window.renderTableMessage(tbody, 9, error.message);
                window.showAlert(error.message, "danger");
            }
        }
    }

    /** Refresca la tabla sin perder filtros, búsqueda ni ordenamiento actual. */
    function handleNewTickets(event) {
        if (!Array.isArray(event.detail) || event.detail.length === 0) {
            return;
        }

        if (document.querySelector(".modal.show")) {
            state.ticketRefreshPending = true;
            return;
        }

        loadTickets({ background: true });
    }

    /** Ejecuta el refresco pendiente cuando el último modal deja de estar visible. */
    function refreshAfterModalCloses() {
        if (!state.ticketRefreshPending || document.querySelector(".modal.show")) {
            return;
        }

        state.ticketRefreshPending = false;
        loadTickets({ background: true });
    }

    /** Renderiza el historial completo del activo con texto escapado por nodos DOM. */
    function renderAssetHistory(assetData, targetId) {
        const panel = document.getElementById(targetId);
        const history = Array.isArray(assetData.historial) ? assetData.historial : [];
        const total = Number(assetData.total_incidencias ?? history.length);
        panel.replaceChildren();

        const heading = document.createElement("div");
        heading.className = "ticket-history-heading";
        heading.textContent = `${total} incidencia${total === 1 ? "" : "s"} previa${total === 1 ? "" : "s"}`;
        panel.append(heading);

        if (history.length === 0) {
            const empty = document.createElement("p");
            empty.className = "ticket-history-empty mb-0";
            empty.textContent = "No hay incidencias previas registradas para este equipo.";
            panel.append(empty);
            panel.hidden = false;
            return;
        }

        history.forEach((ticket) => {
            const item = document.createElement("article");
            item.className = "ticket-history-item";

            const title = document.createElement("strong");
            title.className = "ticket-history-item-title";
            title.textContent = `${ticket.codigo_ticket || ticket.codigo || "Ticket"} · ${ticket.estado || "Sin estado"} · ${ticket.prioridad || ""}`;

            const meta = document.createElement("span");
            meta.className = "ticket-history-item-meta";
            meta.textContent = `${ticket.titulo || "Incidencia"} · ${window.formatDate(ticket.fecha_creacion)}`;

            const description = document.createElement("p");
            description.className = "ticket-history-description mb-0";
            description.textContent = ticket.descripcion || "Sin descripción registrada.";
            item.append(title, meta, description);

            const comments = Array.isArray(ticket.comentarios) ? ticket.comentarios : [];
            const commentList = document.createElement("div");
            commentList.className = "ticket-history-comments";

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

            item.append(commentList);
            panel.append(item);
        });

        panel.hidden = false;
    }

    /** Muestra solo un aviso breve en la tarjeta de lectura rápida superior. */
    function renderAssetHistoryBrief(assetData) {
        const panel = document.getElementById("ticket-asset-history-alert");
        const history = Array.isArray(assetData.historial) ? assetData.historial : [];
        const total = Number(assetData.total_incidencias ?? history.length);
        const alert = document.createElement("div");
        const hasHistory = total > 0;

        alert.className = `alert ${hasHistory ? "alert-warning" : "alert-success"} py-2 mb-0`;
        alert.textContent = hasHistory
            ? `Este equipo registra ${total} incidencia${total === 1 ? "" : "s"} previa${total === 1 ? "" : "s"}.`
            : "Este equipo no tiene incidencias previas registradas.";
        panel.replaceChildren(alert);
        panel.hidden = false;
    }

    /** Resalta el activo escaneado y actualiza ambos paneles de historial. */
    function showScannedAsset(assetData) {
        const asset = assetData.activo;
        const summary = document.getElementById("ticket-asset-summary");
        document.getElementById("ticket-asset-name").textContent = asset.nombre;
        document.getElementById("ticket-asset-detail").textContent = `${asset.codigo_activo} · ${asset.tipo} · ${asset.ubicacion}`;
        summary.hidden = false;
        document.getElementById("hid-qr-input").value = asset.codigo_activo;
        document.getElementById("ticket-asset").value = asset.codigo_activo;
        renderAssetHistoryBrief(assetData);
        renderAssetHistory(assetData, "ticket-modal-asset-history");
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
            await loadAssets(code, payload.data.activo);
            window.showAlert(`Equipo ${code} seleccionado para la nueva incidencia.`, "success");
        } catch (error) {
            window.showAlert(error.message, error.status === 404 ? "warning" : "danger");
        }
    }

    /** Consulta el historial cuando el usuario selecciona el equipo manualmente. */
    async function loadSelectedAssetHistory() {
        const code = document.getElementById("ticket-asset").value;
        const panel = document.getElementById("ticket-modal-asset-history");
        state.assetHistoryRequest += 1;
        const requestId = state.assetHistoryRequest;

        if (!code) {
            panel.replaceChildren();
            panel.hidden = true;
            return;
        }

        try {
            const payload = await window.apiRequest("activos.php", { params: { codigo: code } });

            // Ignora respuestas antiguas si el usuario cambió de equipo mientras esperaba.
            if (requestId === state.assetHistoryRequest) {
                renderAssetHistory(payload.data, "ticket-modal-asset-history");
            }
        } catch (error) {
            if (requestId === state.assetHistoryRequest) {
                panel.replaceChildren();
                panel.hidden = true;
                window.showAlert(error.message, error.status === 404 ? "warning" : "danger");
            }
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
                    const returnToCreateModal = state.returnToCreateModal;
                    await stopCameraScanner();
                    state.qrModal.hide();
                    await lookupScannedCode(decodedText);

                    // El lector se abrió sin el disparador automático de Bootstrap,
                    // por lo que el formulario conserva sus campos mientras se consulta el QR.
                    if (
                        returnToCreateModal
                        && !document.getElementById("ticket-create-modal").classList.contains("show")
                    ) {
                        state.ticketModal.show();
                    }

                    state.returnToCreateModal = false;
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
        if (window.currentUser.rol === "Admin" && assigneeId) {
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
            const payload = await window.apiRequest("tickets.php", {
                method: "POST",
                params: { id: state.selectedTicketId },
                body: { mensaje: message },
            });
            form.reset();
            form.classList.remove("was-validated");
            renderComments(payload.data);

            const localTicket = state.tickets.find((ticket) => ticket._id === state.selectedTicketId);
            if (localTicket) {
                localTicket.comentarios = payload.data.comentarios || [];
            }
            renderTickets(state.tickets);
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

    /** Asigna o quita el técnico; el endpoint valida rol, ObjectId y rol Tecnico. */
    async function changeTicketAssignee(ticketId, technicianId) {
        try {
            const result = await window.apiRequest("tickets.php", {
                method: "PUT",
                params: { id: ticketId },
                body: { tecnico_asignado_id: technicianId || null },
            });
            window.showAlert(result.mensaje || "Técnico asignado correctamente.", "success");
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
                if (select.dataset.action === "assign-technician") {
                    changeTicketAssignee(select.dataset.ticketId, select.value);
                } else {
                    changeTicketStatus(select.dataset.ticketId, select.value);
                }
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

    // Las notificaciones solo se generan para roles que pueden acceder a esta vista.
    window.addEventListener("helpdesk:nuevo-ticket", handleNewTickets);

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
        document.querySelectorAll(".modal").forEach((modal) => {
            modal.addEventListener("hidden.bs.modal", refreshAfterModalCloses);
        });
        document.getElementById("ticket-create-qr-button").addEventListener("click", () => {
            // Abrir el sublector por API evita que Bootstrap cierre el modal padre.
            state.returnToCreateModal = true;
            state.qrModal.show();
        });
        document.getElementById("ticket-quick-qr-button").addEventListener("click", () => {
            state.returnToCreateModal = false;
        });
        document.getElementById("ticket-qr-modal").addEventListener("shown.bs.modal", startCameraScanner);
        document.getElementById("ticket-qr-modal").addEventListener("hidden.bs.modal", () => {
            state.returnToCreateModal = false;
            stopCameraScanner();
        });
        document.getElementById("ticket-asset").addEventListener("change", loadSelectedAssetHistory);
        document.getElementById("ticket-filter-status").addEventListener("change", renderTickets);
        document.getElementById("ticket-filter-priority").addEventListener("change", renderTickets);
        document.querySelectorAll("[data-sort]").forEach((button) => {
            button.addEventListener("click", () => toggleSort(button.dataset.sort));
        });
        document.getElementById("ticket-search").addEventListener("input", renderTickets);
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
