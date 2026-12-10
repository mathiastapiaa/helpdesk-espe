<?php

declare(strict_types=1);

use MongoDB\BSON\UTCDateTime;
use MongoDB\Driver\Exception\BulkWriteException;

require_once __DIR__ . '/_bootstrap.php';

try {
    allowMethods(['GET', 'POST']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    requireUser();
    $tipos = mongoCollection('tipos_activos');

    if ($method === 'GET') {
        // El catálogo es dinámico; el selector del formulario consume esta lista.
        $documents = $tipos->find([], ['sort' => ['nombre' => 1]]);
        $items = [];

        foreach ($documents as $document) {
            $items[] = publicDocument($document);
        }

        jsonResponse(200, ['data' => $items]);
    }

    requireUser(['Admin', 'Tecnico']);
    requireCsrfToken();
    $body = jsonBody();
    assertAllowedKeys($body, ['nombre']);
    $nombre = requiredText($body, 'nombre', 2, 50);
    $nombre = mb_strtoupper($nombre, 'UTF-8');

    if (!preg_match('/^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,49}$/u', $nombre)) {
        jsonResponse(400, ['error' => 'El tipo solo puede incluir letras, números, espacios, punto, guion o guion bajo.']);
    }

    if ($tipos->findOne(['nombre' => $nombre], ['projection' => ['_id' => 1]]) !== null) {
        jsonResponse(409, ['error' => "El tipo de activo {$nombre} ya existe."]);
    }

    $document = [
        'nombre' => $nombre,
        'fecha_creacion' => new UTCDateTime(),
    ];

    try {
        $result = $tipos->insertOne($document);
    } catch (BulkWriteException $exception) {
        if (duplicateField($exception, ['nombre']) === 'nombre') {
            jsonResponse(409, ['error' => "El tipo de activo {$nombre} ya existe."]);
        }

        throw $exception;
    }

    $document['_id'] = $result->getInsertedId();
    jsonResponse(201, ['data' => publicDocument($document), 'mensaje' => 'Tipo de activo creado correctamente.']);
} catch (Throwable $exception) {
    handleApiException($exception);
}
