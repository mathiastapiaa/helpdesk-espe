<?php

declare(strict_types=1);

use MongoDB\BSON\ObjectId;
use MongoDB\Driver\Exception\BulkWriteException;

// Toda respuesta de esta carpeta es JSON, incluso si ocurre un error inesperado.
ini_set('display_errors', '0');
error_reporting(E_ALL);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');

set_error_handler(
    static function (int $severity, string $message, string $file, int $line): bool {
        if (!(error_reporting() & $severity)) {
            return false;
        }

        throw new ErrorException($message, 0, $severity, $file, $line);
    }
);

/** Envía una respuesta JSON y termina la ejecución del endpoint. */
function jsonResponse(int $status, array $payload): never
{
    http_response_code($status);

    try {
        echo json_encode(
            $payload,
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR
        );
    } catch (JsonException $exception) {
        error_log('HelpDesk: no se pudo codificar la respuesta JSON: ' . $exception->getMessage());
        http_response_code(500);
        echo '{"error":"No se pudo generar la respuesta JSON."}';
    }

    exit;
}

/** Devuelve el cuerpo JSON como arreglo asociativo y rechaza arrays u otros tipos. */
function jsonBody(): array
{
    $contentType = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));

    if ($contentType !== 'application/json') {
        jsonResponse(400, ['error' => 'El cuerpo de la solicitud debe usar Content-Type: application/json.']);
    }

    $rawBody = file_get_contents('php://input');

    if ($rawBody === false || trim($rawBody) === '') {
        jsonResponse(400, ['error' => 'El cuerpo JSON es obligatorio.']);
    }

    try {
        $decoded = json_decode($rawBody, false, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        jsonResponse(400, ['error' => 'El cuerpo no contiene JSON válido.']);
    }

    if (!$decoded instanceof stdClass) {
        jsonResponse(400, ['error' => 'El cuerpo JSON debe ser un objeto.']);
    }

    return get_object_vars($decoded);
}

/** Valida, normaliza y devuelve un texto obligatorio del JSON recibido. */
function requiredText(array $body, string $field, int $minimum, int $maximum): string
{
    if (!array_key_exists($field, $body) || !is_string($body[$field])) {
        jsonResponse(400, ['error' => "El campo {$field} es obligatorio y debe ser texto."]);
    }

    // Se eliminan etiquetas y caracteres de control antes de validar y persistir.
    // El escape HTML se aplica al presentar datos en HTML; la API nunca devuelve HTML.
    $value = trim(strip_tags($body[$field]));
    $value = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $value) ?? '';

    if ($value === '') {
        jsonResponse(400, ['error' => "El campo {$field} no puede estar vacío ni contener solo espacios."]);
    }

    $length = mb_strlen($value, 'UTF-8');

    if ($length < $minimum || $length > $maximum) {
        jsonResponse(400, ['error' => "El campo {$field} debe tener entre {$minimum} y {$maximum} caracteres."]);
    }

    return $value;
}

/** Rechaza propiedades JSON no contempladas para impedir escrituras accidentales. */
function assertAllowedKeys(array $body, array $allowedKeys): void
{
    $unknownKeys = array_diff(array_keys($body), $allowedKeys);

    if ($unknownKeys !== []) {
        jsonResponse(400, ['error' => 'La solicitud contiene campos no permitidos: ' . implode(', ', $unknownKeys) . '.']);
    }
}

/** Lee un parámetro de consulta opcional y rechaza valores que no sean texto. */
function optionalQueryText(string $name, int $maximum = 200): ?string
{
    if (!array_key_exists($name, $_GET)) {
        return null;
    }

    if (!is_string($_GET[$name])) {
        jsonResponse(400, [
            'error' => "El parámetro {$name} debe ser texto.",
        ]);
    }

    $value = trim($_GET[$name]);

    if (mb_strlen($value, 'UTF-8') > $maximum) {
        jsonResponse(400, [
            'error' => "El parámetro {$name} no puede superar {$maximum} caracteres.",
        ]);
    }

    return $value;
}

/** Lee un entero de consulta y responde 400 si está fuera del rango permitido. */
function queryInteger(string $name, int $default, int $minimum, int $maximum): int
{
    if (!array_key_exists($name, $_GET)) {
        return $default;
    }

    if (!is_string($_GET[$name])) {
        jsonResponse(400, ['error' => "El parámetro {$name} debe ser un número entero."]);
    }

    $value = filter_var($_GET[$name], FILTER_VALIDATE_INT);

    if ($value === false || $value < $minimum || $value > $maximum) {
        jsonResponse(400, ['error' => "El parámetro {$name} debe estar entre {$minimum} y {$maximum}."]);
    }

    return $value;
}

/** Escapa texto para cuando se inserte en un contexto HTML, como un reporte PDF. */
function escapeHtml(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** Obtiene la colección indicada usando la conexión Singleton. */
function mongoCollection(string $name): MongoDB\Collection
{
    return MongoDatabase::instance()->collection($name);
}

/** Inicia la sesión con atributos seguros antes de leer la identidad autenticada. */
function startApiSession(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }

    $sessionName = appEnv('SESSION_NAME', 'HELPDESK_ESPE_SESSION');

    if ($sessionName === null || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $sessionName)) {
        throw new RuntimeException('SESSION_NAME solo puede contener letras, números, guion o guion bajo.');
    }

    session_name($sessionName ?? 'HELPDESK_ESPE_SESSION');
    session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'secure' => isset($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off',
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    session_start();
}

// La configuración define appEnv() y la clase MongoDatabase; la conexión es diferida.
try {
    require_once dirname(__DIR__) . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'database.php';
    startApiSession();
} catch (Throwable $exception) {
    error_log('HelpDesk API bootstrap: ' . $exception->getMessage());
    jsonResponse(500, ['error' => 'La aplicación no pudo iniciar. Verifica Composer, .env y la extensión de MongoDB.']);
}

/** Devuelve el usuario almacenado en la sesión o responde con 401. */
function requireUser(array $allowedRoles = []): array
{
    $user = $_SESSION['usuario'] ?? null;

    if (!is_array($user) || empty($user['id']) || empty($user['rol'])) {
        jsonResponse(401, ['error' => 'La sesión no está autenticada o ha expirado.']);
    }

    if ($allowedRoles !== [] && !in_array($user['rol'], $allowedRoles, true)) {
        jsonResponse(403, ['error' => 'No tienes permisos para realizar esta operación.']);
    }

    return $user;
}

/** Verifica el token CSRF exigido en las operaciones que modifican datos. */
function requireCsrfToken(): void
{
    $expectedToken = $_SESSION['csrf_token'] ?? '';
    $receivedToken = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';

    if (!is_string($expectedToken) || $expectedToken === '' || !is_string($receivedToken)) {
        jsonResponse(403, ['error' => 'La solicitud no incluye un token de seguridad válido.']);
    }

    if (!hash_equals($expectedToken, $receivedToken)) {
        jsonResponse(403, ['error' => 'El token de seguridad expiró; actualiza la sesión e inténtalo de nuevo.']);
    }
}

/** Valida el identificador MongoDB recibido como parámetro y entrega un ObjectId. */
function objectIdFromQuery(string $parameter = 'id'): ObjectId
{
    $value = $_GET[$parameter] ?? '';

    if (!is_string($value) || !preg_match('/^[a-f0-9]{24}$/i', $value)) {
        jsonResponse(400, ['error' => "El parámetro {$parameter} debe ser un identificador válido."]);
    }

    return new ObjectId($value);
}

/** Convierte un documento BSON a datos JSON simples y elimina secretos de usuario. */
function normalizeMongoValue(mixed $value): mixed
{
    if ($value instanceof ObjectId) {
        return (string) $value;
    }

    if ($value instanceof MongoDB\BSON\UTCDateTime) {
        return $value->toDateTime()->setTimezone(new DateTimeZone('UTC'))->format(DATE_ATOM);
    }

    if ($value instanceof ArrayObject) {
        $value = $value->getArrayCopy();
    }

    if (is_array($value)) {
        foreach ($value as $key => $nestedValue) {
            $value[$key] = normalizeMongoValue($nestedValue);
        }
    }

    return $value;
}

/** Convierte un documento BSON a JSON plano y quita el hash de contraseña. */
function publicDocument(object|array|null $document, bool $hidePassword = true): ?array
{
    if ($document === null) {
        return null;
    }

    $data = is_array($document) ? $document : $document->getArrayCopy();

    if ($hidePassword) {
        unset($data['password']);
    }

    return normalizeMongoValue($data);
}

/** Resuelve el nombre del campo duplicado a partir del error de índice MongoDB. */
function duplicateField(Throwable $exception, array $knownFields): ?string
{
    $isDuplicate = $exception instanceof BulkWriteException
        && $exception->getCode() === 11000;

    if (!$isDuplicate && (int) $exception->getCode() !== 11000) {
        return null;
    }

    $message = strtolower($exception->getMessage());

    foreach ($knownFields as $field) {
        if (str_contains($message, strtolower($field))) {
            return $field;
        }
    }

    return $knownFields[0] ?? null;
}

/** Rechaza métodos HTTP que el recurso no declara como compatibles. */
function allowMethods(array $methods): void
{
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

    if (!in_array($method, $methods, true)) {
        header('Allow: ' . implode(', ', $methods));
        jsonResponse(405, ['error' => 'El método HTTP no está permitido para este recurso.']);
    }
}

/** Registra detalles técnicos solo en el log del servidor y responde sin filtrar secretos. */
function handleApiException(Throwable $exception): never
{
    error_log(sprintf(
        'HelpDesk API [%s]: %s en %s:%d',
        $exception::class,
        $exception->getMessage(),
        $exception->getFile(),
        $exception->getLine()
    ));

    jsonResponse(500, ['error' => 'Ocurrió un error interno. Revisa el registro del servidor.']);
}
