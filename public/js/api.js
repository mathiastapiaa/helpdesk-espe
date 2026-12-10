/* Helpers comunes para solicitudes JSON y operaciones sencillas del navegador. */
(() => {
    "use strict";

    const API_DIRECTORY = "../api/";

    /** Error con el código HTTP para mostrar mensajes útiles en cada formulario. */
    class ApiError extends Error {
        constructor(message, status = 0, details = null) {
            super(message);
            this.name = "ApiError";
            this.status = status;
            this.details = details;
        }
    }

    /** Devuelve la ruta relativa y agrega únicamente parámetros de consulta. */
    function apiPath(endpoint, params = {}) {
        if (!/^[a-z_]+\.php$/i.test(endpoint)) {
            throw new Error("El nombre del endpoint API no es válido.");
        }

        const query = new URLSearchParams();

        Object.entries(params).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== "") {
                query.set(key, String(value));
            }
        });

        const queryString = query.toString();
        return `${API_DIRECTORY}${endpoint}${queryString ? `?${queryString}` : ""}`;
    }

    /** Lee el token CSRF cargado durante la autenticación de esta pestaña. */
    function currentCsrfToken() {
        if (typeof window.csrfToken === "string" && window.csrfToken !== "") {
            return window.csrfToken;
        }

        try {
            return sessionStorage.getItem("helpdesk_csrf_token") || "";
        } catch (error) {
            return "";
        }
    }

    /** Envía JSON a un endpoint relativo y normaliza los errores HTTP en ApiError. */
    async function apiRequest(endpoint, options = {}) {
        const method = String(options.method || "GET").toUpperCase();
        const headers = new Headers({
            Accept: "application/json",
        });

        if (options.body !== undefined) {
            headers.set("Content-Type", "application/json; charset=utf-8");
        }

        const csrfToken = currentCsrfToken();
        if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken !== "") {
            headers.set("X-CSRF-Token", csrfToken);
        }

        let response;

        try {
            response = await fetch(apiPath(endpoint, options.params || {}), {
                method,
                headers,
                credentials: "same-origin",
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: options.signal,
            });
        } catch (error) {
            throw new ApiError("No se pudo conectar con el servidor. Revisa la red e inténtalo otra vez.");
        }

        let payload;

        try {
            payload = await response.json();
        } catch (error) {
            throw new ApiError("El servidor devolvió una respuesta que no es JSON.", response.status);
        }

        if (!response.ok) {
            throw new ApiError(
                payload.error || `La solicitud falló con el estado HTTP ${response.status}.`,
                response.status,
                payload
            );
        }

        return payload;
    }

    /** Extrae el código de activo desde una etiqueta pura o una URL de escaneo. */
    function extraerCodigoQR(textoEscaneado) {
        const texto = String(textoEscaneado || "").trim();

        if (texto === "") {
            return null;
        }

        try {
            const url = new URL(texto);
            const parametro = url.searchParams.get("codigo");

            if (parametro && /^ACT-[A-Z0-9]{3,10}-[0-9]{3,4}$/i.test(parametro)) {
                return parametro.toUpperCase();
            }
        } catch (error) {
            // El texto puede ser el identificador puro que entrega el lector HID.
        }

        const coincidencia = texto.match(/\b(ACT-[A-Z0-9]{3,10}-[0-9]{3,4})\b/i);
        return coincidencia ? coincidencia[1].toUpperCase() : null;
    }

    /** Muestra una alerta accesible sin interpolar mensajes dentro de HTML. */
    function showAlert(message, type = "info", target = "app-alerts", timeout = 6000) {
        const container = typeof target === "string" ? document.getElementById(target) : target;

        if (!container) {
            return null;
        }

        const alert = document.createElement("div");
        const allowedTypes = ["success", "danger", "warning", "info"];
        alert.className = `alert alert-${allowedTypes.includes(type) ? type : "info"} alert-dismissible fade show`;
        alert.setAttribute("role", type === "danger" ? "alert" : "status");

        const text = document.createElement("span");
        text.textContent = String(message);
        alert.append(text);

        const closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.className = "btn-close";
        closeButton.setAttribute("data-bs-dismiss", "alert");
        closeButton.setAttribute("aria-label", "Cerrar mensaje");
        alert.append(closeButton);

        container.replaceChildren(alert);

        if (timeout > 0) {
            window.setTimeout(() => {
                if (alert.isConnected && window.bootstrap?.Alert) {
                    window.bootstrap.Alert.getOrCreateInstance(alert).close();
                }
            }, timeout);
        }

        return alert;
    }

    /** Devuelve la fecha local con formato breve y un texto de respaldo. */
    function formatDate(value, fallback = "—") {
        if (!value) {
            return fallback;
        }

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            return fallback;
        }

        return new Intl.DateTimeFormat("es-EC", {
            dateStyle: "medium",
            timeStyle: "short",
        }).format(date);
    }

    /** Calcula el badge de semáforo a partir de fechas SLA que vienen de MongoDB. */
    function semaforoSla(ticket, now = Date.now()) {
        const deadline = new Date(ticket.fecha_limite_sla || "").getTime();
        const created = new Date(ticket.fecha_creacion || "").getTime();

        if (ticket.fecha_cierre) {
            return ticket.sla_cumplido
                ? { label: "SLA cumplido", className: "badge-sla-green" }
                : { label: "SLA incumplido", className: "badge-sla-red" };
        }

        if (!Number.isFinite(deadline) || !Number.isFinite(created) || deadline <= now) {
            return { label: "SLA vencido", className: "badge-sla-red" };
        }

        const total = deadline - created;
        const remaining = deadline - now;
        const percentage = total > 0 ? (remaining / total) * 100 : 0;

        if (percentage <= 30) {
            return { label: "SLA próximo", className: "badge-sla-yellow" };
        }

        return { label: "SLA en tiempo", className: "badge-sla-green" };
    }

    /** Crea un badge sin usar datos externos como HTML. */
    function createBadge(label, className = "") {
        const badge = document.createElement("span");
        badge.className = `badge-soft ${className}`.trim();
        badge.textContent = String(label ?? "—");
        return badge;
    }

    /** Agrega una celda de texto a una fila de tabla. */
    function appendCell(row, value, className = "") {
        const cell = document.createElement("td");
        if (className) {
            cell.className = className;
        }
        cell.textContent = String(value ?? "—");
        row.append(cell);
        return cell;
    }

    /** Reemplaza el contenido de una tabla por un mensaje vacío accesible. */
    function renderTableMessage(tbody, columnCount, message) {
        tbody.replaceChildren();
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = columnCount;
        cell.className = "table-empty";
        cell.textContent = message;
        row.append(cell);
        tbody.append(row);
    }

    /** Descarga un documento PDF que la API entregó codificado dentro de JSON. */
    function downloadBase64File(fileData) {
        const binary = window.atob(fileData.contenido_base64 || "");
        const bytes = new Uint8Array(binary.length);

        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }

        const blob = new Blob([bytes], { type: fileData.mime_type || "application/pdf" });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = objectUrl;
        link.download = fileData.filename || "acta-ticket.pdf";
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }

    window.ApiError = ApiError;
    window.apiPath = apiPath;
    window.apiRequest = apiRequest;
    window.extraerCodigoQR = extraerCodigoQR;
    window.showAlert = showAlert;
    window.formatDate = formatDate;
    window.semaforoSla = semaforoSla;
    window.createBadge = createBadge;
    window.appendCell = appendCell;
    window.renderTableMessage = renderTableMessage;
    window.downloadBase64File = downloadBase64File;
})();
