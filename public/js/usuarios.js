/* Administración de cuentas, perfiles y contraseñas de acceso. */
(() => {
    "use strict";

    const state = {
        users: [],
        editingId: null,
        modal: null,
        searchTimer: null,
    };

    /** Representa cada rol con una clase visual controlada por la aplicación. */
    function userRoleClass(role) {
        if (role === "Admin") {
            return "badge-sla-green";
        }

        if (role === "Tecnico") {
            return "badge-sla-yellow";
        }

        return "badge-sla-neutral";
    }

    /** Crea un botón de acción sin insertar datos del usuario como HTML. */
    function createUserAction(label, icon, action, user, disabled = false) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `btn btn-sm ${action === "delete" ? "btn-outline-danger" : "btn-outline-secondary"}`;
        button.dataset.action = action;
        button.dataset.userId = user._id;
        button.title = label;
        button.setAttribute("aria-label", `${label}: ${user.nombre}`);
        button.disabled = disabled;

        const iconElement = document.createElement("i");
        iconElement.className = `bi ${icon}`;
        iconElement.setAttribute("aria-hidden", "true");
        button.append(iconElement);
        return button;
    }

    /** Construye una fila y bloquea visualmente la eliminación de la cuenta actual. */
    function createUserRow(user) {
        const row = document.createElement("tr");
        window.appendCell(row, user.nombre);
        window.appendCell(row, user.email);

        const roleCell = document.createElement("td");
        roleCell.append(window.createBadge(user.rol, userRoleClass(user.rol)));
        row.append(roleCell);
        window.appendCell(row, window.formatDate(user.fecha_creacion), "text-nowrap");

        const actionsCell = document.createElement("td");
        actionsCell.className = "text-end text-nowrap";
        const actions = document.createElement("div");
        actions.className = "d-inline-flex gap-1";
        actions.append(createUserAction("Editar usuario", "bi-pencil", "edit", user));
        actions.append(
            createUserAction(
                "Eliminar usuario",
                "bi-trash",
                "delete",
                user,
                user._id === window.currentUser?.id
            )
        );
        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    }

    /** Pinta de forma segura la lista de usuarios que devuelve el endpoint Admin. */
    function renderUsers(users) {
        const tbody = document.getElementById("users-table-body");
        tbody.replaceChildren();

        if (users.length === 0) {
            window.renderTableMessage(tbody, 5, "No se encontraron usuarios.");
            return;
        }

        users.forEach((user) => tbody.append(createUserRow(user)));
    }

    /** Consulta la lista paginada y envía el filtro a MongoDB mediante el endpoint. */
    async function loadUsers() {
        const tbody = document.getElementById("users-table-body");
        window.renderTableMessage(tbody, 5, "Cargando usuarios…");

        try {
            const payload = await window.apiRequest("usuarios.php", {
                params: {
                    page: 1,
                    limit: 100,
                    q: document.getElementById("user-search").value.trim(),
                },
            });
            state.users = payload.data || [];
            renderUsers(state.users);
        } catch (error) {
            window.renderTableMessage(tbody, 5, error.message);
            window.showAlert(error.message, "danger");
        }
    }

    /** Configura el formulario en modo creación y exige contraseña nueva. */
    function prepareNewUser() {
        state.editingId = null;
        const form = document.getElementById("user-form");
        const password = document.getElementById("user-password");
        form.reset();
        form.classList.remove("was-validated");
        password.required = true;
        password.value = "";
        password.placeholder = "Mínimo 12 caracteres";
        document.getElementById("user-password-hint").textContent = "Usa al menos 12 caracteres.";
        document.getElementById("user-modal-title").textContent = "Crear usuario";
        document.getElementById("save-user-button").textContent = "Crear usuario";
    }

    /** Carga un usuario en el formulario; la contraseña puede permanecer sin cambios. */
    function prepareEditUser(userId) {
        const user = state.users.find((item) => item._id === userId);
        if (!user) {
            window.showAlert("El usuario ya no está en la lista. Actualiza la tabla.", "warning");
            return;
        }

        state.editingId = user._id;
        const form = document.getElementById("user-form");
        const password = document.getElementById("user-password");
        form.reset();
        form.classList.remove("was-validated");
        document.getElementById("user-name").value = user.nombre;
        document.getElementById("user-email").value = user.email;
        document.getElementById("user-role").value = user.rol;
        password.required = false;
        password.value = "";
        password.placeholder = "Deja vacío para conservarla";
        document.getElementById("user-password-hint").textContent = "La contraseña solo cambia si escribes una nueva de 12 caracteres o más.";
        document.getElementById("user-modal-title").textContent = "Editar usuario";
        document.getElementById("save-user-button").textContent = "Guardar cambios";
        state.modal.show();
    }

    /** Valida y envía los campos admitidos por POST/PUT de usuarios.php. */
    async function submitUserForm(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const button = document.getElementById("save-user-button");
        const passwordField = document.getElementById("user-password");
        const password = passwordField.value;

        if (!form.checkValidity() || (passwordField.required && password.trim() === "")) {
            form.classList.add("was-validated");
            return;
        }

        const body = {
            nombre: document.getElementById("user-name").value.trim(),
            email: document.getElementById("user-email").value.trim(),
            rol: document.getElementById("user-role").value,
        };

        if (password !== "") {
            body.password = password;
        }

        if (state.editingId === window.currentUser?.id && body.rol !== "Admin") {
            window.showAlert("No puedes cambiar tu propio rol y perder el acceso de administrador.", "warning");
            return;
        }

        button.disabled = true;
        try {
            const request = state.editingId
                ? { method: "PUT", params: { id: state.editingId }, body }
                : { method: "POST", body };
            const result = await window.apiRequest("usuarios.php", request);
            state.modal.hide();
            window.showAlert(result.mensaje || "Usuario guardado correctamente.", "success");
            await loadUsers();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        } finally {
            button.disabled = false;
        }
    }

    /** Elimina la cuenta seleccionada; el servidor conserva las reglas del último Admin. */
    async function deleteUser(userId) {
        const user = state.users.find((item) => item._id === userId);
        if (!user || userId === window.currentUser?.id) {
            window.showAlert("No puedes eliminar la cuenta que está usando esta sesión.", "warning");
            return;
        }

        if (!window.confirm(`¿Eliminar la cuenta de ${user.nombre} (${user.email})?`)) {
            return;
        }

        try {
            const result = await window.apiRequest("usuarios.php", {
                method: "DELETE",
                params: { id: userId },
            });
            window.showAlert(result.mensaje || "Usuario eliminado.", "success");
            await loadUsers();
        } catch (error) {
            window.showAlert(error.message, error.status === 409 ? "warning" : "danger");
        }
    }

    /** Atiende los botones de cada fila mediante delegación de eventos. */
    function bindUserTable() {
        document.getElementById("users-table-body").addEventListener("click", (event) => {
            const button = event.target.closest("button[data-action]");
            if (!button) {
                return;
            }

            if (button.dataset.action === "edit") {
                prepareEditUser(button.dataset.userId);
            } else if (button.dataset.action === "delete") {
                deleteUser(button.dataset.userId);
            }
        });
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const session = await window.requireAuth({ roles: ["Admin"] });
        if (!session) {
            return;
        }

        state.modal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById("user-modal"));
        document.getElementById("user-form").addEventListener("submit", submitUserForm);
        document.getElementById("new-user-button").addEventListener("click", prepareNewUser);
        document.getElementById("user-search").addEventListener("input", () => {
            window.clearTimeout(state.searchTimer);
            state.searchTimer = window.setTimeout(loadUsers, 250);
        });
        bindUserTable();
        await loadUsers();
    });
})();
