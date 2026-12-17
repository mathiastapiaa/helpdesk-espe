/* Notificaciones de tickets nuevos para Administración y Soporte Técnico. */
(() => {
    "use strict";

    const INTERVALO_POLLING_MS = 5000;
    const MAXIMO_NOTIFICACIONES = 30;
    const VENTANA_SOLAPAMIENTO_MS = 2000;

    const state = {
        usuarioId: null,
        intervaloId: null,
        enCurso: false,
        ultimaRevision: null,
        codigosNotificados: [],
        notificaciones: [],
        centro: null,
        lista: null,
        badge: null,
        menu: null,
    };

    /** Limita los datos persistidos a la sesión del usuario autenticado. */
    function claveAlmacenamiento(nombre) {
        return `helpdesk_notificaciones:${state.usuarioId}:${nombre}`;
    }

    /** Lee JSON de localStorage y devuelve un valor alternativo si no está disponible. */
    function leerAlmacenamiento(nombre, alternativa) {
        try {
            const contenido = localStorage.getItem(claveAlmacenamiento(nombre));
            return contenido === null ? alternativa : JSON.parse(contenido);
        } catch (error) {
            return alternativa;
        }
    }

    /** Escribe JSON de forma segura; la aplicación continúa si el navegador bloquea storage. */
    function guardarAlmacenamiento(nombre, valor) {
        try {
            localStorage.setItem(claveAlmacenamiento(nombre), JSON.stringify(valor));
        } catch (error) {
            // Las notificaciones continúan en memoria durante la vista actual.
        }
    }

    /** Formatea una fecha con el helper común de la aplicación. */
    function fechaLegible(valor) {
        return window.formatDate(valor, "Ahora");
    }

    /** Convierte prioridad en una clase CSS definida localmente. */
    function clasePrioridad(prioridad) {
        const clases = {
            Critica: "notification-priority-critical",
            Alta: "notification-priority-high",
            Media: "notification-priority-medium",
            Baja: "notification-priority-low",
        };

        return clases[prioridad] || "notification-priority-low";
    }

    /** Cierra el desplegable y actualiza su estado accesible. */
    function cerrarMenu() {
        if (!state.menu || !state.centro) {
            return;
        }

        state.menu.hidden = true;
        state.centro.querySelector(".notification-bell-button")
            ?.setAttribute("aria-expanded", "false");
    }

    /** Cambia a leído un registro de la lista y lo persiste para las otras vistas. */
    function marcarUnaLeida(codigo) {
        state.notificaciones = state.notificaciones.map((notificacion) => (
            notificacion.codigo === codigo
                ? { ...notificacion, leida: true }
                : notificacion
        ));

        guardarAlmacenamiento("historial", state.notificaciones);
        pintarLista();
    }

    /** Crea un elemento de historial usando textContent para evitar interpretar datos. */
    function crearElementoLista(notificacion) {
        const boton = document.createElement("button");
        boton.type = "button";
        boton.className = `notification-entry${notificacion.leida ? "" : " is-unread"}`;
        boton.dataset.codigoTicket = notificacion.codigo;

        const filaSuperior = document.createElement("span");
        filaSuperior.className = "notification-entry-topline";

        const codigo = document.createElement("strong");
        codigo.className = "font-monospace";
        codigo.textContent = notificacion.codigo;

        const fecha = document.createElement("time");
        fecha.textContent = fechaLegible(notificacion.fecha_creacion);
        filaSuperior.append(codigo, fecha);

        const titulo = document.createElement("span");
        titulo.className = "notification-entry-title";
        titulo.textContent = notificacion.titulo || "Incidencia sin título";

        const detalle = document.createElement("span");
        detalle.className = "notification-entry-detail";
        detalle.textContent = `${notificacion.prioridad || "Prioridad no definida"} · ${notificacion.activo_codigo || "Sin activo"}`;

        boton.append(filaSuperior, titulo, detalle);
        return boton;
    }

    /** Actualiza el contador y las últimas notificaciones visibles en el menú. */
    function pintarLista() {
        if (!state.lista || !state.badge) {
            return;
        }

        const sinLeer = state.notificaciones.filter((notificacion) => !notificacion.leida).length;
        state.badge.textContent = sinLeer > 99 ? "99+" : String(sinLeer);
        state.badge.hidden = sinLeer === 0;

        const botonCampana = state.centro.querySelector(".notification-bell-button");
        botonCampana?.setAttribute(
            "aria-label",
            sinLeer === 1 ? "Notificaciones, 1 sin leer" : `Notificaciones, ${sinLeer} sin leer`
        );

        state.lista.replaceChildren();

        if (state.notificaciones.length === 0) {
            const vacio = document.createElement("p");
            vacio.className = "notification-empty";
            vacio.textContent = "Todavía no hay notificaciones.";
            state.lista.append(vacio);
            return;
        }

        state.notificaciones.slice(0, MAXIMO_NOTIFICACIONES).forEach((notificacion) => {
            state.lista.append(crearElementoLista(notificacion));
        });
    }

    /** Inserta el botón de campana y el menú dentro del encabezado compartido. */
    function crearCentroNotificaciones() {
        const encabezado = document.querySelector(".app-header");
        const usuario = encabezado?.querySelector(".header-user");

        if (!encabezado || !usuario) {
            return false;
        }

        state.centro = document.createElement("div");
        state.centro.className = "notification-center";

        const botonCampana = document.createElement("button");
        botonCampana.type = "button";
        botonCampana.className = "notification-bell-button";
        botonCampana.setAttribute("aria-expanded", "false");
        botonCampana.setAttribute("aria-haspopup", "true");
        botonCampana.setAttribute("aria-controls", "helpdesk-notification-menu");
        botonCampana.setAttribute("aria-label", "Notificaciones");

        const icono = document.createElement("i");
        icono.className = "bi bi-bell";
        icono.setAttribute("aria-hidden", "true");

        state.badge = document.createElement("span");
        state.badge.className = "notification-count";
        state.badge.hidden = true;

        botonCampana.append(icono, state.badge);

        state.menu = document.createElement("section");
        state.menu.id = "helpdesk-notification-menu";
        state.menu.className = "notification-dropdown";
        state.menu.setAttribute("aria-label", "Notificaciones recientes");
        state.menu.hidden = true;

        const cabeceraMenu = document.createElement("div");
        cabeceraMenu.className = "notification-dropdown-header";

        const tituloMenu = document.createElement("strong");
        tituloMenu.textContent = "Notificaciones";

        const marcarLeidas = document.createElement("button");
        marcarLeidas.type = "button";
        marcarLeidas.className = "notification-mark-read";
        marcarLeidas.textContent = "Marcar como leídas";

        cabeceraMenu.append(tituloMenu, marcarLeidas);

        state.lista = document.createElement("div");
        state.lista.className = "notification-list";
        state.lista.setAttribute("aria-live", "polite");

        state.menu.append(cabeceraMenu, state.lista);
        state.centro.append(botonCampana, state.menu);
        encabezado.insertBefore(state.centro, usuario);

        botonCampana.addEventListener("click", () => {
            state.menu.hidden = !state.menu.hidden;
            botonCampana.setAttribute("aria-expanded", String(!state.menu.hidden));
        });

        marcarLeidas.addEventListener("click", () => {
            state.notificaciones = state.notificaciones.map((notificacion) => ({
                ...notificacion,
                leida: true,
            }));
            guardarAlmacenamiento("historial", state.notificaciones);
            pintarLista();
        });

        state.lista.addEventListener("click", (event) => {
            const boton = event.target.closest("button[data-codigo-ticket]");

            if (!boton) {
                return;
            }

            marcarUnaLeida(boton.dataset.codigoTicket);
            cerrarMenu();
            window.location.href = "tickets.html";
        });

        document.addEventListener("click", (event) => {
            if (!state.centro.contains(event.target)) {
                cerrarMenu();
            }
        });

        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                cerrarMenu();
            }
        });

        return true;
    }

    /** Construye un Toast Bootstrap con prioridad y acceso a la tabla de tickets. */
    function mostrarToast(ticket) {
        if (!window.bootstrap?.Toast) {
            return;
        }

        let contenedor = document.querySelector(".notification-toast-container");

        if (!contenedor) {
            contenedor = document.createElement("div");
            contenedor.className = "toast-container position-fixed top-0 end-0 p-3 notification-toast-container";
            contenedor.setAttribute("aria-live", "polite");
            contenedor.setAttribute("aria-atomic", "true");
            document.body.append(contenedor);
        }

        const toast = document.createElement("div");
        toast.className = "toast notification-toast";
        toast.setAttribute("role", "status");
        toast.setAttribute("aria-atomic", "true");

        const cabecera = document.createElement("div");
        cabecera.className = "toast-header notification-toast-header";

        const icono = document.createElement("i");
        icono.className = "bi bi-ticket-perforated-fill me-2";
        icono.setAttribute("aria-hidden", "true");

        const tituloCabecera = document.createElement("strong");
        tituloCabecera.className = "me-auto";
        tituloCabecera.textContent = "Nuevo ticket registrado";

        const botonCerrar = document.createElement("button");
        botonCerrar.type = "button";
        botonCerrar.className = "btn-close";
        botonCerrar.setAttribute("data-bs-dismiss", "toast");
        botonCerrar.setAttribute("aria-label", "Cerrar notificación");

        cabecera.append(icono, tituloCabecera, botonCerrar);

        const cuerpo = document.createElement("div");
        cuerpo.className = "toast-body";

        const linea = document.createElement("div");
        linea.className = "notification-toast-line";

        const codigo = document.createElement("strong");
        codigo.className = "font-monospace";
        codigo.textContent = ticket.codigo;

        const prioridad = document.createElement("span");
        prioridad.className = `notification-priority ${clasePrioridad(ticket.prioridad)}`;
        prioridad.textContent = ticket.prioridad || "Sin prioridad";
        linea.append(codigo, prioridad);

        const descripcion = document.createElement("p");
        descripcion.className = "notification-toast-description";
        descripcion.textContent = ticket.titulo || "Incidencia sin título";

        const enlace = document.createElement("button");
        enlace.type = "button";
        enlace.className = "notification-toast-link";
        enlace.textContent = "Ver tickets";
        enlace.addEventListener("click", () => {
            marcarUnaLeida(ticket.codigo);
            window.location.href = "tickets.html";
        });

        cuerpo.append(linea, descripcion, enlace);
        toast.append(cabecera, cuerpo);
        contenedor.append(toast);

        toast.addEventListener("hidden.bs.toast", () => toast.remove(), { once: true });
        window.bootstrap.Toast.getOrCreateInstance(toast, {
            autohide: true,
            delay: 6000,
        }).show();
    }

    /** Persiste una notificación nueva y la marca para no volver a mostrar su Toast. */
    function registrarTicket(ticket) {
        const codigo = String(ticket.codigo || "").trim();

        if (!codigo || state.codigosNotificados.includes(codigo)) {
            return false;
        }

        state.codigosNotificados.push(codigo);
        state.codigosNotificados = state.codigosNotificados.slice(-MAXIMO_NOTIFICACIONES);
        state.notificaciones.unshift({
            codigo,
            titulo: String(ticket.titulo || ""),
            prioridad: String(ticket.prioridad || ""),
            activo_codigo: String(ticket.activo_codigo || ""),
            fecha_creacion: String(ticket.fecha_creacion || ""),
            leida: false,
        });
        state.notificaciones = state.notificaciones.slice(0, MAXIMO_NOTIFICACIONES);

        return true;
    }

    /** Actualiza la marca de tiempo compartida entre vistas del mismo usuario. */
    function guardarUltimaRevision(serverTime) {
        if (typeof serverTime !== "string" || !Number.isFinite(Date.parse(serverTime))) {
            return false;
        }

        state.ultimaRevision = serverTime;
        guardarAlmacenamiento("ultima_revision", serverTime);
        return true;
    }

    /** Retrocede brevemente el cursor para cubrir escrituras concurrentes ya iniciadas. */
    function cursorDeConsulta() {
        const timestamp = Date.parse(state.ultimaRevision || "");

        if (!Number.isFinite(timestamp)) {
            return null;
        }

        return new Date(timestamp - VENTANA_SOLAPAMIENTO_MS).toISOString();
    }

    /** Consulta tickets recientes, omite pestañas ocultas y evita solicitudes simultáneas. */
    async function consultarNotificaciones() {
        if (state.enCurso || document.hidden) {
            return;
        }

        state.enCurso = true;

        try {
            const cursor = cursorDeConsulta();
            const parametros = cursor ? { nuevos_desde: cursor } : {};
            const respuesta = await window.apiRequest("notificaciones.php", { params: parametros });
            const tickets = Array.isArray(respuesta.tickets) ? respuesta.tickets : [];

            // La respuesta inicial solo fija el cursor; nunca alerta tickets antiguos.
            if (state.ultimaRevision === null) {
                guardarUltimaRevision(respuesta.server_time);
                return;
            }

            const ticketsSinDuplicar = tickets.filter((ticket) => registrarTicket(ticket));

            if (tickets.length > 0) {
                // La tabla escucha este evento y conserva filtros y ordenamiento locales.
                window.dispatchEvent(new CustomEvent("helpdesk:nuevo-ticket", {
                    detail: tickets,
                }));
            }

            guardarAlmacenamiento("codigos", state.codigosNotificados);
            guardarAlmacenamiento("historial", state.notificaciones);
            pintarLista();
            ticketsSinDuplicar.forEach(mostrarToast);
            guardarUltimaRevision(respuesta.server_time);
        } catch (error) {
            // No se muestran avisos repetidos por una caída breve de red o sesión.
            if (error.status === 401 || error.status === 403) {
                detenerPolling();
            }
        } finally {
            state.enCurso = false;
        }
    }

    /** Detiene el intervalo cuando la sesión pierde permisos o termina. */
    function detenerPolling() {
        if (state.intervaloId !== null) {
            window.clearInterval(state.intervaloId);
            state.intervaloId = null;
        }
    }

    /** Reanuda enseguida al volver a la pestaña visible. */
    function atenderVisibilidad() {
        if (!document.hidden) {
            consultarNotificaciones();
        }
    }

    /** Inicializa centro y polling solo para roles de administración o soporte. */
    function iniciarNotificaciones(usuario) {
        if (!usuario || !["Admin", "Tecnico"].includes(usuario.rol) || !usuario.id) {
            return;
        }

        if (state.usuarioId === usuario.id && state.intervaloId !== null) {
            return;
        }

        detenerPolling();
        state.usuarioId = usuario.id;

        const revisionGuardada = leerAlmacenamiento("ultima_revision", null);
        state.ultimaRevision = typeof revisionGuardada === "string"
            && Number.isFinite(Date.parse(revisionGuardada))
            ? revisionGuardada
            : null;

        const codigosGuardados = leerAlmacenamiento("codigos", []);
        state.codigosNotificados = Array.isArray(codigosGuardados)
            ? codigosGuardados.filter((codigo) => typeof codigo === "string").slice(-MAXIMO_NOTIFICACIONES)
            : [];

        const historialGuardado = leerAlmacenamiento("historial", []);
        state.notificaciones = Array.isArray(historialGuardado)
            ? historialGuardado
                .filter((notificacion) => notificacion && typeof notificacion.codigo === "string")
                .slice(0, MAXIMO_NOTIFICACIONES)
            : [];

        if (!crearCentroNotificaciones()) {
            return;
        }

        pintarLista();
        document.addEventListener("visibilitychange", atenderVisibilidad);
        consultarNotificaciones();
        state.intervaloId = window.setInterval(consultarNotificaciones, INTERVALO_POLLING_MS);
    }

    window.addEventListener("helpdesk:sesion-validada", (event) => {
        iniciarNotificaciones(event.detail?.usuario || null);
    });
})();
