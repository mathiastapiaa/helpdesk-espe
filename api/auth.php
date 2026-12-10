<?php

declare(strict_types=1);

require_once __DIR__ . '/_bootstrap.php';

try {
    allowMethods(['GET', 'POST', 'DELETE']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

    if ($method === 'GET') {
        // Devuelve la sesión actual y un token que el cliente enviará en cambios de estado.
        $usuario = requireUser();
        $csrfToken = $_SESSION['csrf_token'] ?? bin2hex(random_bytes(32));
        $_SESSION['csrf_token'] = $csrfToken;

        jsonResponse(200, [
            'data' => [
                'usuario' => $usuario,
                'csrf_token' => $csrfToken,
            ],
        ]);
    }

    if ($method === 'POST') {
        // El inicio de sesión es la única operación de escritura que aún no tiene CSRF.
        $body = jsonBody();
        assertAllowedKeys($body, ['email', 'password']);
        $emailInput = $body['email'] ?? null;
        $password = $body['password'] ?? null;

        if (!is_string($emailInput)) {
            jsonResponse(400, ['error' => 'Ingresa un correo electrónico válido.']);
        }

        $email = strtolower(trim($emailInput));

        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || mb_strlen($email, 'UTF-8') > 254) {
            jsonResponse(400, ['error' => 'Ingresa un correo electrónico válido.']);
        }

        if (!is_string($password) || $password === '' || trim($password) === '' || strlen($password) > 4096) {
            jsonResponse(400, ['error' => 'La contraseña es obligatoria.']);
        }

        // La búsqueda es exacta sobre el correo normalizado en minúsculas.
        $usuario = mongoCollection('usuarios')->findOne(['email' => $email]);

        if ($usuario === null || !password_verify($password, (string) $usuario['password'])) {
            jsonResponse(401, ['error' => 'Correo o contraseña incorrectos.']);
        }

        session_regenerate_id(true);
        $usuarioPublico = [
            'id' => (string) $usuario['_id'],
            'nombre' => (string) $usuario['nombre'],
            'email' => (string) $usuario['email'],
            'rol' => (string) $usuario['rol'],
        ];
        $_SESSION['usuario'] = $usuarioPublico;
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));

        jsonResponse(200, [
            'data' => [
                'usuario' => $usuarioPublico,
                'csrf_token' => $_SESSION['csrf_token'],
            ],
            'mensaje' => 'Sesión iniciada correctamente.',
        ]);
    }

    // Invalidar token e identificador evita reutilizar una sesión ya cerrada.
    requireUser();
    requireCsrfToken();
    $_SESSION = [];

    if (ini_get('session.use_cookies')) {
        $cookie = session_get_cookie_params();
        setcookie(session_name(), '', [
            'expires' => time() - 42000,
            'path' => $cookie['path'],
            'domain' => $cookie['domain'],
            'secure' => $cookie['secure'],
            'httponly' => $cookie['httponly'],
            'samesite' => 'Strict',
        ]);
    }

    session_destroy();
    jsonResponse(200, ['data' => null, 'mensaje' => 'Sesión cerrada correctamente.']);
} catch (Throwable $exception) {
    handleApiException($exception);
}
