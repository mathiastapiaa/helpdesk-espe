/* Interacciones del inventario de activos, catálogo de tipos y etiquetas QR. */
(() => {
    "use strict";

    const state = {
        assetModal: null,
        qrModal: null,
        editingId: null,
        assets: [],
        types: [],
        searchTimer: null,
        sortField: null,
        sortDirection: 1,
    };

    /** Añade una opción de forma segura, sin interpretar contenido como HTML. */
    function appendOption(select, value, label, selected = false) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = selected;
        select.append(option);
        return option;
    }

    /** Carga tipos del catálogo y conserva el tipo seleccionado si todavía existe. */
    async function loadTypes(selectedType = "") {
        const payload = await window.apiRequest("tipos_activos.php");
        state.types = payload.data || [];

        const typeSelect = document.getElementById("asset-type");
        const filterSelect = document.getElementById("asset-filter-type");
        const previousFilter = filterSelect.value;

        typeSelect.replaceChildren();
        filterSelect.replaceChildren();
        appendOption(typeSelect, "", "Selecciona un tipo");
        appendOption(filterSelect, "", "Todos los tipos");

        state.types.forEach((type) => {
            appendOption(typeSelect, type.nombre, type.nombre, type.nombre === selectedType);
            appendOption(filterSelect, type.nombre, type.nombre);
        });

        filterSelect.value = state.types.some((type) => type.nombre === previousFilter)
            ? previousFilter
            : "";
    }

    /** Devuelve el nombre legible de un estado de activo. */
    function assetStatusClass(status) {
        if (status === "Operativo") {
            return "badge-sla-green";
        }

        if (status === "En Mantenimiento") {
            return "badge-sla-yellow";
        }

        return "badge-sla-red";
    }

    /** Ordena en el navegador con una jerarquía operativa para el estado del equipo. */
    function sortedAssets(assets) {
        if (!state.sortField) {
            return [...assets];
        }

        const statusOrder = {
            Operativo: 0,
            "En Mantenimiento": 1,
            "De Baja": 2,
        };
        const collator = new Intl.Collator("es", { sensitivity: "base", numeric: true });
        const fieldNames = {
            codigo: "codigo_activo",
            nombre: "nombre",
            tipo: "tipo",
            ubicacion: "ubicacion",
            estado: "estado",
        };

        return [...assets].sort((left, right) => {
            const property = fieldNames[state.sortField];
            const leftValue = left[property] || "";
            const rightValue = right[property] || "";
            const comparison = state.sortField === "estado"
                ? statusOrder[leftValue] - statusOrder[rightValue]
                : collator.compare(String(leftValue), String(rightValue));

            return comparison * state.sortDirection;
        });
    }

    /** Muestra flecha ascendente o descendente en la columna seleccionada. */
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

    /** Alterna la dirección del ordenamiento cuando se vuelve a pulsar el mismo encabezado. */
    function toggleSort(field) {
        if (state.sortField === field) {
            state.sortDirection *= -1;
        } else {
            state.sortField = field;
            state.sortDirection = 1;
        }

        renderAssets(state.assets);
    }

    /** Construye los botones de acciones disponibles según el rol del usuario. */
    function createActionButton(label, icon, action, asset, className = "btn-outline-secondary") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `btn btn-sm ${className}`;
        button.dataset.action = action;
        button.dataset.assetId = asset._id;
        button.setAttribute("aria-label", `${label}: ${asset.codigo_activo}`);
        button.title = label;

        const iconElement = document.createElement("i");
        iconElement.className = `bi ${icon}`;
        iconElement.setAttribute("aria-hidden", "true");
        button.append(iconElement);
        return button;
    }

    /** Pinta la tabla con los activos que devuelve el servidor. */
    function renderAssets(assets) {
        const tbody = document.getElementById("assets-table-body");
        tbody.replaceChildren();
        updateSortIndicators();

        if (assets.length === 0) {
            window.renderTableMessage(tbody, 7, "No se encontraron activos con esos filtros.");
            return;
        }

        sortedAssets(assets).forEach((asset) => {
            const row = document.createElement("tr");
            window.appendCell(row, asset.codigo_activo, "font-monospace text-nowrap");
            window.appendCell(row, asset.nombre);
            window.appendCell(row, asset.tipo);
            window.appendCell(row, asset.serie);
            window.appendCell(row, asset.ubicacion);

            const statusCell = document.createElement("td");
            statusCell.append(window.createBadge(asset.estado, assetStatusClass(asset.estado)));
            row.append(statusCell);

            const actionsCell = document.createElement("td");
            actionsCell.className = "text-end text-nowrap";
            const actions = document.createElement("div");
            actions.className = "d-inline-flex gap-1";
            actions.append(createActionButton("Ver QR", "bi-qr-code", "qr", asset, "btn-outline-success"));

            if (["Admin", "Tecnico"].includes(window.currentUser?.rol)) {
                actions.append(createActionButton("Editar", "bi-pencil", "edit", asset));
                actions.append(createActionButton("Eliminar", "bi-trash", "delete", asset, "btn-outline-danger"));
            }

            actionsCell.append(actions);
            row.append(actionsCell);
            tbody.append(row);
        });
    }

    /** Solicita inventario con filtros y deja que MongoDB aplique búsqueda y paginación. */
    async function loadAssets() {
        const tbody = document.getElementById("assets-table-body");
        const query = {
            page: 1,
            limit: 100,
            q: document.getElementById("asset-search").value.trim(),
            tipo: document.getElementById("asset-filter-type").value,
            estado: document.getElementById("asset-filter-status").value,
        };

        window.renderTableMessage(tbody, 7, "Cargando activos…");

        try {
            const payload = await window.apiRequest("activos.php", { params: query });
            state.assets = payload.data || [];
            renderAssets(state.assets);
        } catch (error) {
            window.renderTableMessage(tbody, 7, error.message);
            window.showAlert(error.message, "danger");
        }
    }

    /** Vacía el formulario y configura el modal para un nuevo registro. */
    function prepareNewAsset() {
        state.editingId = null;
        const form = document.getElementById("asset-form");
        form.reset();
        form.classList.remove("was-validated");
        document.getElementById("asset-modal-title").textContent = "Registrar activo";
        document.getElementById("save-asset-button").textContent = "Guardar activo";
        document.getElementById("new-type-panel").hidden = true;
        document.getElementById("new-type-panel").classList.remove("is-visible");
        document.getElementById("new-type-name").value = "";
        loadTypes().catch((error) => window.showAlert(error.message, "danger"));
    }

    /** Rellena el modal con la ficha actual y conserva el identificador de MongoDB. */
    async function prepareEditAsset(assetId) {
        const asset = state.assets.find((item) => item._id === assetId);
        if (!asset) {
            window.showAlert("El activo ya no está en la lista. Actualiza el inventario.", "warning");
            return;
        }

        state.editingId = asset._id;
        const form = document.getElementById("asset-form");
        form.reset();
        form.classList.remove("was-validated");
        document.getElementById("asset-modal-title").textContent = "Editar activo";
        document.getElementById("save-asset-button").textContent = "Guardar cambios";
        document.getElementById("asset-name").value = asset.nombre;
        document.getElementById("asset-status").value = asset.estado;
        document.getElementById("asset-area").value = asset.codigo_activo.split("-")[1] || "";
        document.getElementById("asset-code").value = asset.codigo_activo;
        document.getElementById("asset-serial").value = asset.serie;
        document.getElementById("asset-brand").value = asset.marca;
        document.getElementById("asset-model").value = asset.modelo;
        document.getElementById("asset-location").value = asset.ubicacion;
        document.getElementById("new-type-panel").hidden = true;
        document.getElementById("new-type-panel").classList.remove("is-visible");
        await loadTypes(asset.tipo);
        state.assetModal.show();
    }

    /** Reúne los campos permitidos por la API en un documento JSON. */
    function readAssetForm() {
        return {
            codigo_activo: document.getElementById("asset-code").value.trim().toUpperCase(),
            nombre: document.getElementById("asset-name").value.trim(),
            tipo: document.getElementById("asset-type").value,
            marca: document.getElementById("asset-brand").value.trim(),
            modelo: document.getElementById("asset-model").value.trim(),
            serie: document.getElementById("asset-serial").value.trim(),
            ubicacion: document.getElementById("asset-location").value.trim(),
            estado: document.getElementById("asset-status").value,
        };
    }

    /** Guarda un activo nuevo o actualiza el existente, evitando dobles envíos. */
    async function submitAssetForm(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const button = document.getElementById("save-asset-button");

        if (!form.checkValidity()) {
            form.classList.add("was-validated");
            return;
        }

        const payload = readAssetForm();
        if (Object.values(payload).some((value) => value === "")) {
            window.showAlert("Completa todos los campos antes de guardar.", "warning");
            return;
        }

        button.disabled = true;

        try {
            const request = state.editingId
                ? { method: "PUT", params: { id: state.editingId }, body: payload }
                : { method: "POST", body: payload };
            const result = await window.apiRequest("activos.php", request);
            state.assetModal.hide();
            window.showAlert(result.mensaje || "Activo guardado correctamente.", "success");
            await loadAssets();
            await loadTypes();

            if (!state.editingId && result.data?.qr_base64) {
                showQrPreview(result.data);
            }
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Registra un tipo de dispositivo normalizado en mayúsculas. */
    async function saveNewType() {
        const input = document.getElementById("new-type-name");
        const button = document.getElementById("save-new-type");
        const name = input.value.trim().toLocaleUpperCase("es-EC");

        if (name.length < 2 || name.length > 50) {
            input.setCustomValidity("El nombre debe tener entre 2 y 50 caracteres.");
            input.reportValidity();
            input.setCustomValidity("");
            return;
        }

        button.disabled = true;

        try {
            const payload = await window.apiRequest("tipos_activos.php", {
                method: "POST",
                body: { nombre: name },
            });
            await loadTypes(payload.data.nombre);
            input.value = "";
            const panel = document.getElementById("new-type-panel");
            panel.hidden = true;
            panel.classList.remove("is-visible");
            window.showAlert("Tipo guardado y seleccionado.", "success");
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Consulta el próximo código disponible para el área escrita en el formulario. */
    async function generateAssetCode() {
        const areaInput = document.getElementById("asset-area");
        const area = areaInput.value.trim().toUpperCase();

        if (!/^[A-Z0-9]{3,10}$/.test(area)) {
            areaInput.setCustomValidity("El área debe tener de 3 a 10 letras o números.");
            areaInput.reportValidity();
            areaInput.setCustomValidity("");
            return;
        }

        const button = document.getElementById("generate-asset-code");
        button.disabled = true;

        try {
            const payload = await window.apiRequest("activos.php", {
                params: { siguiente_codigo: area },
            });
            document.getElementById("asset-code").value = payload.data.codigo_activo;
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Abre la vista previa del QR devuelto por la API. */
    function showQrPreview(asset) {
        if (!asset.qr_base64) {
            window.showAlert("El servidor no devolvió la imagen QR de este activo.", "warning");
            return;
        }

        const image = document.getElementById("qr-preview-image");
        image.src = asset.qr_base64;
        document.getElementById("qr-preview-code").textContent = asset.codigo_activo;
        document.getElementById("qr-preview-name").textContent = asset.nombre;
        const downloadLink = document.getElementById("download-qr-link");
        downloadLink.href = asset.qr_base64;
        downloadLink.download = `${asset.codigo_activo}.png`;
        state.qrModal.show();
    }

    /** Imprime una etiqueta QR con un documento efímero construido con nodos seguros. */
    function printQrLabel() {
        const popup = window.open("", "_blank", "width=460,height=560");
        if (!popup) {
            window.showAlert("Permite las ventanas emergentes para imprimir la etiqueta QR.", "warning");
            return;
        }

        const imageSource = document.getElementById("qr-preview-image").src;
        const code = document.getElementById("qr-preview-code").textContent;
        const name = document.getElementById("qr-preview-name").textContent;
        popup.document.title = "Etiqueta QR HelpDesk ESPE";
        const style = popup.document.createElement("style");
        style.textContent = "body{font:16px Arial,sans-serif;text-align:center;padding:30px;color:#1e293b}img{width:260px;height:260px;object-fit:contain}h1{font-size:22px;margin:12px 0 5px}p{margin:0;color:#64748b}@media print{body{padding:0}}";
        const image = popup.document.createElement("img");
        image.src = imageSource;
        image.alt = "Código QR del activo";
        const heading = popup.document.createElement("h1");
        heading.textContent = code;
        const caption = popup.document.createElement("p");
        caption.textContent = name;
        popup.document.head.append(style);
        popup.document.body.append(image, heading, caption);
        image.addEventListener("load", () => popup.print(), { once: true });
    }

    /** Elimina el activo después de informar la consecuencia al usuario. */
    async function deleteAsset(assetId) {
        const asset = state.assets.find((item) => item._id === assetId);
        if (!asset || !window.confirm(`¿Eliminar el activo ${asset.codigo_activo}?`)) {
            return;
        }

        try {
            const result = await window.apiRequest("activos.php", {
                method: "DELETE",
                params: { id: assetId },
            });
            window.showAlert(result.mensaje || "Activo eliminado.", "success");
            await loadAssets();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        }
    }

    /** Conecta eventos de la tabla mediante delegación para botones regenerados. */
    function bindAssetTable() {
        document.getElementById("assets-table-body").addEventListener("click", async (event) => {
            const button = event.target.closest("button[data-action]");
            if (!button) {
                return;
            }

            const asset = state.assets.find((item) => item._id === button.dataset.assetId);
            if (!asset) {
                return;
            }

            if (button.dataset.action === "qr") {
                showQrPreview(asset);
            } else if (button.dataset.action === "edit") {
                try {
                    await prepareEditAsset(asset._id);
                } catch (error) {
                    window.showAlert(error.message, "danger");
                }
            } else if (button.dataset.action === "delete") {
                await deleteAsset(asset._id);
            }
        });
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const session = await window.requireAuth();
        if (!session) {
            return;
        }

        state.assetModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("asset-modal"));
        state.qrModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("qr-modal"));
        document.getElementById("asset-form").addEventListener("submit", submitAssetForm);
        document.getElementById("new-asset-button").addEventListener("click", prepareNewAsset);
        document.getElementById("toggle-new-type").addEventListener("click", () => {
            const panel = document.getElementById("new-type-panel");
            panel.hidden = !panel.hidden;
            panel.classList.toggle("is-visible", !panel.hidden);
            if (!panel.hidden) {
                document.getElementById("new-type-name").focus();
            }
        });
        document.getElementById("save-new-type").addEventListener("click", saveNewType);
        document.getElementById("generate-asset-code").addEventListener("click", generateAssetCode);
        document.getElementById("print-qr-button").addEventListener("click", printQrLabel);
        document.getElementById("asset-filter-type").addEventListener("change", loadAssets);
        document.getElementById("asset-filter-status").addEventListener("change", loadAssets);
        document.querySelectorAll("[data-sort]").forEach((button) => {
            button.addEventListener("click", () => toggleSort(button.dataset.sort));
        });
        document.getElementById("asset-search").addEventListener("input", () => {
            window.clearTimeout(state.searchTimer);
            state.searchTimer = window.setTimeout(loadAssets, 250);
        });
        bindAssetTable();

        try {
            await loadTypes();
            await loadAssets();
        } catch (error) {
            window.showAlert(error.message, "danger");
        }
    });
})();
