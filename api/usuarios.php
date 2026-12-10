<?php

declare(strict_types=1);

use MongoDB\BSON\UTCDateTime;
use MongoDB\Driver\Exception\BulkWriteException;

require_once __DIR__ . '/_bootstrap.php';

/** Normaliza y comprueba uno de los roles que existen en el sistema. */
function validateRole(mixed $value): string
{
    $roles = ['Admin', 'Tecnico', 'Usuario'];

    if (!is_string($value) || !in_array($value, $roles, true)) {
        jsonResponse(400, ['error' => 'El rol debe ser Admin, Tecnico o Usuario.']);
    }

    return $value;
}

/** Comprueba formato de correo y devuelve la forma canónica en minúsculas. */
function validateEmail(mixed $value): string
{
    if (!is_string($value)) {
        jsonResponse(400, ['error' => 'El correo electrónico es obligatorio.']);
    }

    $email = strtolower(trim($value));

    if ($email === '' || mb_strlen($email, 'UTF-8') > 254 || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
        jsonResponse(400, ['error' => 'El correo electrónico no tiene un formato válido.']);
    }

    return $email;
}

/** Lee una contraseña sin alterar caracteres que pueden ser parte de la clave. */
function validatePassword(mixed $value, bool $required = true): ?string
{
    if ($value === null && !$required) {
        return null;
    }

    if (!is_string($value) || trim($value) === '') {
        jsonResponse(400, ['error' => 'La contraseña no puede estar vacía.']);
    }

    if (strlen($value) < 12 || strlen($value) > 255) {
        jsonResponse(400, ['error' => 'La contraseña debe tener entre 12 y 255 bytes.']);
    }

    return $value;
}

try {
    allowMethods(['GET', 'POST', 'PUT', 'DELETE']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $actor = requireUser(['Admin']);
    $usuarios = mongoCollection('usuarios');

    if ($method === 'GET') {
        $id = $_GET['id'] ?? null;

        if ($id !== null) {
            $usuario = $usuarios->findOne(['_id' => objectIdFromQuery()]);

            if ($usuario === null) {
                jsonResponse(404, ['error' => 'No se encontró el usuario solicitado.']);
            }

            jsonResponse(200, ['data' => publicDocument($usuario)]);
        }

        $page = queryInteger('page', 1, 1, 100000);
        $limit = queryInteger('limit', 50, 1, 100);
        $search = optionalQueryText('q', 100) ?? '';
        $filter = [];

        if ($search !== '') {
            $safeSearch = preg_quote($search, '/');
            $filter['$or'] = [
                ['nombre' => ['$regex' => $safeSearch, '$options' => 'i']],
                ['email' => ['$regex' => $safeSearch, '$options' => 'i']],
            ];
        }

        $total = $usuarios->countDocuments($filter);
        $documents = $usuarios->find($filter, [
            'sort' => ['nombre' => 1],
            'skip' => ($page - 1) * $limit,
            'limit' => $limit,
        ]);
        $items = [];

        foreach ($documents as $document) {
            $items[] = publicDocument($document);
        }

        jsonResponse(200, [
            'data' => $items,
            'paginacion' => ['pagina' => $page, 'limite' => $limit, 'total' => $total],
        ]);
    }

    requireCsrfToken();

    if ($method === 'POST') {
        $body = jsonBody();
        assertAllowedKeys($body, ['nombre', 'email', 'password', 'rol']);
        $nombre = requiredText($body, 'nombre', 2, 100);
        $email = validateEmail($body['email'] ?? null);
        $password = validatePassword($body['password'] ?? null);
        $rol = validateRole($body['rol'] ?? null);

        if ($usuarios->findOne(['email' => $email], ['projection' => ['_id' => 1]]) !== null) {
            jsonResponse(409, ['error' => 'El correo electrónico ya existe.']);
        }

        $document = [
            'nombre' => $nombre,
            'email' => $email,
            'password' => password_hash($password, PASSWORD_DEFAULT),
            'rol' => $rol,
            'fecha_creacion' => new UTCDateTime(),
        ];

        try {
            $result = $usuarios->insertOne($document);
        } catch (BulkWriteException $exception) {
            if (duplicateField($exception, ['email']) === 'email') {
                jsonResponse(409, ['error' => 'El correo electrónico ya existe.']);
            }

            throw $exception;
        }

        $document['_id'] = $result->getInsertedId();
        jsonResponse(201, ['data' => publicDocument($document), 'mensaje' => 'Usuario creado correctamente.']);
    }

    $id = objectIdFromQuery();
    $existing = $usuarios->findOne(['_id' => $id]);

    if ($existing === null) {
        jsonResponse(404, ['error' => 'No se encontró el usuario solicitado.']);
    }

    if ($method === 'PUT') {
        $body = jsonBody();
        assertAllowedKeys($body, ['nombre', 'email', 'password', 'rol']);
        $nombre = requiredText($body, 'nombre', 2, 100);
        $email = validateEmail($body['email'] ?? null);
        $rol = validateRole($body['rol'] ?? null);
        $password = validatePassword($body['password'] ?? null, false);

        if ($existing['rol'] === 'Admin' && $rol !== 'Admin' && $usuarios->countDocuments(['rol' => 'Admin']) <= 1) {
            jsonResponse(409, ['error' => 'Debe permanecer al menos un usuario administrador activo.']);
        }

        if ((string) $existing['_id'] === $actor['id'] && $rol !== 'Admin') {
            jsonResponse(409, ['error' => 'No puedes cambiar tu propio rol y perder el acceso de administrador.']);
        }

        $duplicate = $usuarios->findOne([
            'email' => $email,
            '_id' => ['$ne' => $id],
        ], ['projection' => ['_id' => 1]]);

        if ($duplicate !== null) {
            jsonResponse(409, ['error' => 'El correo electrónico ya existe.']);
        }

        $changes = [
            'nombre' => $nombre,
            'email' => $email,
            'rol' => $rol,
        ];

        if ($password !== null) {
            $changes['password'] = password_hash($password, PASSWORD_DEFAULT);
        }

        try {
            $usuarios->updateOne(['_id' => $id], ['$set' => $changes]);
        } catch (BulkWriteException $exception) {
            if (duplicateField($exception, ['email']) === 'email') {
                jsonResponse(409, ['error' => 'El correo electrónico ya existe.']);
            }

            throw $exception;
        }

        $updated = $usuarios->findOne(['_id' => $id]);
        jsonResponse(200, ['data' => publicDocument($updated), 'mensaje' => 'Usuario actualizado correctamente.']);
    }

    if ((string) $existing['_id'] === $actor['id']) {
        jsonResponse(409, ['error' => 'No puedes eliminar la cuenta que está usando esta sesión.']);
    }

    if ($existing['rol'] === 'Admin' && $usuarios->countDocuments(['rol' => 'Admin']) <= 1) {
        jsonResponse(409, ['error' => 'Debe permanecer al menos un usuario administrador activo.']);
    }

    $usuarios->deleteOne(['_id' => $id]);
    jsonResponse(200, ['data' => null, 'mensaje' => 'Usuario eliminado correctamente.']);
} catch (Throwable $exception) {
    handleApiException($exception);
}
