/* Login, sesión del cliente, cierre de sesión y guardas de acceso por rol. */
(() => {
    "use strict";

    const ALLOWED_DESTINATIONS = new Set([
        "dashboard.html",
        "activos.html",
        "tickets.html",
        "usuarios.html",
        "escaner.html",
    ]);

    /** Guarda el usuario y token que devuelve auth.php al validar la sesión. */
    function acceptSession(sessionData) {
        window.currentUser = sessionData.usuario;
        window.csrfToken = sessionData.csrf_token || "";

        try {
            if (window.csrfToken) {
                sessionStorage.setItem("helpdesk_csrf_token", window.csrfToken);
            }
        } catch (error) {
            // El token sigue disponible en memoria si el navegador bloquea el almacenamiento.
        }

        updateUserLabels(window.currentUser);
        updateRoleNavigation(window.currentUser.rol);

        // Informa a módulos comunes qué sesión acaba de validar el servidor.
        window.dispatchEvent(new CustomEvent("helpdesk:sesion-validada", {
            detail: { usuario: window.currentUser },
        }));
    }

    /** Actualiza las etiquetas comunes de usuario y rol presentes en cada página. */
    function updateUserLabels(user) {
        if (!user) {
            return;
        }

        document.querySelectorAll("[data-user-name]").forEach((element) => {
            element.textContent = user.nombre;
        });

        document.querySelectorAll("[data-user-role]").forEach((element) => {
            element.textContent = user.rol;
        });
    }

    /** Oculta opciones de navegación que no correspondan al rol autenticado. */
    function updateRoleNavigation(role) {
        document.querySelectorAll("[data-roles]").forEach((element) => {
            const roles = element.dataset.roles.split(",").map((item) => item.trim());
            element.hidden = !roles.includes(role);
        });
    }

    /** Construye un destino de retorno local que solo admite páginas de la aplicación. */
    function safeDestination(candidate) {
        if (typeof candidate !== "string" || candidate === "") {
            return null;
        }

        const [page, ...queryParts] = candidate.split("?");
        if (!ALLOWED_DESTINATIONS.has(page)) {
            return null;
        }

        return queryParts.length > 0 ? `${page}?${queryParts.join("?")}` : page;
    }

    /** Selecciona el inicio apropiado según el rol que devolvió la API. */
    function defaultDestination(role) {
        return role === "Usuario" ? "tickets.html" : "dashboard.html";
    }

    /** Lleva al login conservando la página local que el usuario intentaba abrir. */
    function redirectToLogin() {
        const page = window.location.pathname.split("/").pop();
        const localTarget = ALLOWED_DESTINATIONS.has(page)
            ? `${page}${window.location.search}`
            : "tickets.html";

        window.location.replace(`index.html?next=${encodeURIComponent(localTarget)}`);
    }

    /** Carga la sesión, aplica los permisos y redirige si el rol no puede entrar. */
    async function requireAuth(options = {}) {
        let payload;

        try {
            payload = await window.apiRequest("auth.php");
        } catch (error) {
            if (error.status === 401) {
                redirectToLogin();
                return null;
            }

            window.showAlert(error.message, "danger");
            return null;
        }

        acceptSession(payload.data);

        const allowedRoles = options.roles || [];
        if (allowedRoles.length > 0 && !allowedRoles.includes(window.currentUser.rol)) {
            window.showAlert("Tu rol no tiene acceso a esta página.", "warning");
            window.location.replace(defaultDestination(window.currentUser.rol));
            return null;
        }

        return payload.data;
    }

    /** Atiende el formulario corporativo de inicio de sesión. */
    async function handleLoginSubmit(event) {
        event.preventDefault();

        const form = event.currentTarget;
        const submitButton = form.querySelector("[type='submit']");
        const originalText = submitButton.textContent;

        if (!form.checkValidity()) {
            form.classList.add("was-validated");
            return;
        }

        submitButton.disabled = true;
        submitButton.innerHTML = '<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>Ingresando';

        try {
            const payload = await window.apiRequest("auth.php", {
                method: "POST",
                body: {
                    email: form.elements.email.value.trim(),
                    password: form.elements.password.value,
                },
            });

            acceptSession(payload.data);
            const requested = new URLSearchParams(window.location.search).get("next");
            const destination = safeDestination(requested)
                || defaultDestination(payload.data.usuario.rol);
            window.location.assign(destination);
        } catch (error) {
            window.showAlert(error.message, error.status === 401 ? "warning" : "danger", "login-alerts", 0);
        } finally {
            submitButton.disabled = false;
            submitButton.textContent = originalText;
        }
    }

    /** Cierra la sesión en el servidor y elimina el token CSRF de la pestaña. */
    async function handleLogout(event) {
        event.preventDefault();
        const button = event.currentTarget;
        button.disabled = true;

        try {
            await window.apiRequest("auth.php", { method: "DELETE" });
        } catch (error) {
            if (error.status !== 401) {
                window.showAlert(error.message, "danger");
                button.disabled = false;
                return;
            }
        }

        window.csrfToken = "";

        try {
            sessionStorage.removeItem("helpdesk_csrf_token");
        } catch (error) {
            // La sesión del servidor ya fue cerrada aunque storage esté deshabilitado.
        }

        window.location.replace("index.html");
    }

    /** Si ya existe una sesión al abrir el login, evita pedir credenciales de nuevo. */
    async function redirectIfAlreadyLoggedIn() {
        try {
            const payload = await window.apiRequest("auth.php");
            acceptSession(payload.data);

            const requested = new URLSearchParams(window.location.search).get("next");
            window.location.replace(
                safeDestination(requested) || defaultDestination(payload.data.usuario.rol)
            );
        } catch (error) {
            if (error.status !== 401) {
                window.showAlert(error.message, "danger", "login-alerts", 0);
            }
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        document.querySelectorAll("[data-action='logout']").forEach((button) => {
            button.addEventListener("click", handleLogout);
        });

        const loginForm = document.getElementById("login-form");
        if (loginForm) {
            loginForm.addEventListener("submit", handleLoginSubmit);
            redirectIfAlreadyLoggedIn();
        }
    });

    window.requireAuth = requireAuth;
})();
