<?php

declare(strict_types=1);

use Endroid\QrCode\Color\Color;
use Endroid\QrCode\Encoding\Encoding;
use Endroid\QrCode\ErrorCorrectionLevel;
use Endroid\QrCode\QrCode;
use Endroid\QrCode\RoundBlockSizeMode;
use Endroid\QrCode\Writer\PngWriter;
use MongoDB\BSON\UTCDateTime;
use MongoDB\Driver\Exception\BulkWriteException;

require_once __DIR__ . '/_bootstrap.php';

const ASSET_CODE_PATTERN = '/^ACT-[A-Z0-9]{3,10}-[0-9]{3,4}$/';
const ASSET_STATUSES = ['Operativo', 'En Mantenimiento', 'De Baja'];

/** Genera la imagen PNG del QR con la URL móvil configurada para este despliegue. */
function generateAssetQr(string $assetCode): string
{
    $baseUrl = rtrim((string) appEnv('APP_BASE_URL', 'http://localhost/helpdesk-espe/public'), '/');
    $urlParts = parse_url($baseUrl);

    if (!is_array($urlParts) || !in_array($urlParts['scheme'] ?? '', ['http', 'https'], true) || empty($urlParts['host'])) {
        throw new RuntimeException('APP_BASE_URL debe ser una URL HTTP o HTTPS absoluta.');
    }

    $scanUrl = $baseUrl . '/escaner.html?codigo=' . rawurlencode($assetCode);
    $qrCode = new QrCode(
        data: $scanUrl,
        encoding: new Encoding('UTF-8'),
        errorCorrectionLevel: ErrorCorrectionLevel::High,
        size: 360,
        margin: 12,
        roundBlockSizeMode: RoundBlockSizeMode::Margin,
        foregroundColor: new Color(0, 77, 41),
        backgroundColor: new Color(255, 255, 255)
    );

    return (new PngWriter())->write($qrCode)->getDataUri();
}

/** Verifica formato de código y estado del activo antes de acceder a MongoDB. */
function validateAssetCode(mixed $value): string
{
    if (!is_string($value) || !preg_match(ASSET_CODE_PATTERN, $value)) {
        jsonResponse(400, ['error' => 'El código debe cumplir ACT-AREA-001, en mayúsculas y con área de 3 a 10 caracteres.']);
    }

    return $value;
}

/** Comprueba que el tipo solicitado pertenezca al catálogo administrable. */
function validateAssetType(mixed $value): string
{
    if (!is_string($value) || trim($value) === '') {
        jsonResponse(400, ['error' => 'El tipo de dispositivo es obligatorio.']);
    }

    $name = mb_strtoupper(trim($value), 'UTF-8');

    if (mongoCollection('tipos_activos')->findOne(['nombre' => $name], ['projection' => ['_id' => 1]]) === null) {
        jsonResponse(400, ['error' => 'El tipo de dispositivo no existe en el catálogo.']);
    }

    return $name;
}

/** Devuelve los datos de un activo junto con el historial resumido de tickets. */
function assetWithHistory(object $asset): array
{
    $ticketCollection = mongoCollection('tickets');
    $filter = ['codigo_activo' => (string) $asset['codigo_activo']];
    $total = $ticketCollection->countDocuments($filter);
    $history = $ticketCollection->find(
        $filter,
        [
            'projection' => [
                'codigo_ticket' => 1,
                'titulo' => 1,
                'descripcion' => 1,
                'prioridad' => 1,
                'estado' => 1,
                'fecha_creacion' => 1,
                'fecha_cierre' => 1,
                'comentarios' => 1,
            ],
            'sort' => ['fecha_creacion' => -1],
        ]
    );
    $tickets = [];

    foreach ($history as $ticket) {
        $ticketData = publicDocument($ticket);
        // Expone el nombre corto solicitado y conserva el campo canónico del modelo.
        $ticketData['codigo'] = $ticketData['codigo_ticket'] ?? '';
        $tickets[] = $ticketData;
    }

    return [
        'activo' => publicDocument($asset),
        'historial' => $tickets,
        'total_incidencias' => $total,
    ];
}

/** Rechaza códigos o números de serie ya asignados, excluyendo un activo al editar. */
function assertAssetUnique(string $field, string $value, ?MongoDB\BSON\ObjectId $exceptId = null): void
{
    $filter = [$field => $value];

    if ($exceptId !== null) {
        $filter['_id'] = ['$ne' => $exceptId];
    }

    if (mongoCollection('activos')->findOne($filter, ['projection' => ['_id' => 1]]) !== null) {
        $label = $field === 'serie' ? 'El número de serie' : 'El código de activo';
        jsonResponse(409, ['error' => "{$label} {$value} ya existe."]);
    }
}

/** Construye los campos del activo aplicando límites, catálogo y valores permitidos. */
function validateAssetPayload(array $body): array
{
    assertAllowedKeys($body, [
        'codigo_activo',
        'nombre',
        'tipo',
        'marca',
        'modelo',
        'serie',
        'ubicacion',
        'estado',
    ]);

    $code = validateAssetCode($body['codigo_activo'] ?? null);
    $status = $body['estado'] ?? null;

    if (!is_string($status) || !in_array($status, ASSET_STATUSES, true)) {
        jsonResponse(400, ['error' => 'El estado debe ser Operativo, En Mantenimiento o De Baja.']);
    }

    return [
        'codigo_activo' => $code,
        'nombre' => requiredText($body, 'nombre', 2, 120),
        'tipo' => validateAssetType($body['tipo'] ?? null),
        'marca' => requiredText($body, 'marca', 1, 80),
        'modelo' => requiredText($body, 'modelo', 1, 100),
        'serie' => requiredText($body, 'serie', 1, 100),
        'ubicacion' => requiredText($body, 'ubicacion', 2, 160),
        'estado' => $status,
    ];
}

/** Entrega el menor correlativo disponible para un área de activo. */
function nextAvailableAssetCode(string $area): string
{
    $area = strtoupper(trim($area));

    if (!preg_match('/^[A-Z0-9]{3,10}$/', $area)) {
        jsonResponse(400, ['error' => 'El área debe tener entre 3 y 10 letras o números en mayúscula.']);
    }

    $prefix = 'ACT-' . $area . '-';
    $documents = mongoCollection('activos')->find(
        ['codigo_activo' => ['$regex' => '^' . preg_quote($prefix, '/') . '[0-9]{3,4}$']],
        ['projection' => ['codigo_activo' => 1]]
    );
    $used = [];

    foreach ($documents as $document) {
        $used[(string) $document['codigo_activo']] = true;
    }

    for ($number = 1; $number <= 9999; $number++) {
        $suffix = $number <= 999 ? str_pad((string) $number, 3, '0', STR_PAD_LEFT) : (string) $number;
        $candidate = $prefix . $suffix;

        if (!isset($used[$candidate])) {
            return $candidate;
        }
    }

    jsonResponse(409, ['error' => 'El área ya alcanzó el máximo de códigos disponibles.']);
}

try {
    allowMethods(['GET', 'POST', 'PUT', 'DELETE']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    requireUser();
    $activos = mongoCollection('activos');

    if ($method === 'GET') {
        if (isset($_GET['siguiente_codigo'])) {
            requireUser(['Admin', 'Tecnico']);
            $area = $_GET['siguiente_codigo'];

            if (!is_string($area)) {
                jsonResponse(400, ['error' => 'El área para generar el código debe ser texto.']);
            }

            jsonResponse(200, ['data' => ['codigo_activo' => nextAvailableAssetCode($area)]]);
        }

        if (isset($_GET['codigo'])) {
            $code = validateAssetCode($_GET['codigo']);
            $asset = $activos->findOne(['codigo_activo' => $code]);

            if ($asset === null) {
                jsonResponse(404, ['error' => 'No se encontró un activo con ese código.']);
            }

            jsonResponse(200, ['data' => assetWithHistory($asset)]);
        }

        if (isset($_GET['id'])) {
            $asset = $activos->findOne(['_id' => objectIdFromQuery()]);

            if ($asset === null) {
                jsonResponse(404, ['error' => 'No se encontró el activo solicitado.']);
            }

            jsonResponse(200, ['data' => assetWithHistory($asset)]);
        }

        $page = queryInteger('page', 1, 1, 100000);
        $limit = queryInteger('limit', 50, 1, 100);
        $filter = [];

        $typeFilter = optionalQueryText('tipo', 50);
        $statusFilter = optionalQueryText('estado', 40);

        if ($typeFilter !== null && $typeFilter !== '') {
            $filter['tipo'] = mb_strtoupper($typeFilter, 'UTF-8');
        }

        if ($statusFilter !== null && $statusFilter !== '') {
            if (!in_array($statusFilter, ASSET_STATUSES, true)) {
                jsonResponse(400, ['error' => 'El filtro de estado no es válido.']);
            }

            $filter['estado'] = $statusFilter;
        }

        $search = optionalQueryText('q', 120) ?? '';

        if ($search !== '') {
            $safeSearch = preg_quote($search, '/');
            $filter['$or'] = [
                ['codigo_activo' => ['$regex' => $safeSearch, '$options' => 'i']],
                ['nombre' => ['$regex' => $safeSearch, '$options' => 'i']],
                ['serie' => ['$regex' => $safeSearch, '$options' => 'i']],
                ['ubicacion' => ['$regex' => $safeSearch, '$options' => 'i']],
            ];
        }

        $total = $activos->countDocuments($filter);
        $documents = $activos->find($filter, [
            'sort' => ['codigo_activo' => 1],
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

    $actor = requireUser(['Admin', 'Tecnico']);
    requireCsrfToken();

    if ($method === 'POST') {
        $body = jsonBody();
        $fields = validateAssetPayload($body);
        assertAssetUnique('codigo_activo', $fields['codigo_activo']);
        assertAssetUnique('serie', $fields['serie']);

        $document = $fields + [
            'qr_base64' => generateAssetQr($fields['codigo_activo']),
            'creado_por' => [
                'id' => $actor['id'],
                'nombre' => $actor['nombre'],
            ],
            'fecha_creacion' => new UTCDateTime(),
            'fecha_actualizacion' => new UTCDateTime(),
        ];

        try {
            $result = $activos->insertOne($document);
        } catch (BulkWriteException $exception) {
            $duplicate = duplicateField($exception, ['codigo_activo', 'serie']);

            if ($duplicate === 'codigo_activo') {
                jsonResponse(409, ['error' => 'El código de activo ya existe.']);
            }

            if ($duplicate === 'serie') {
                jsonResponse(409, ['error' => 'El número de serie ya existe.']);
            }

            throw $exception;
        }

        $document['_id'] = $result->getInsertedId();
        jsonResponse(201, ['data' => publicDocument($document), 'mensaje' => 'Activo creado correctamente.']);
    }

    $id = objectIdFromQuery();
    $existing = $activos->findOne(['_id' => $id]);

    if ($existing === null) {
        jsonResponse(404, ['error' => 'No se encontró el activo solicitado.']);
    }

    if ($method === 'PUT') {
        $body = jsonBody();
        $fields = validateAssetPayload($body);
        assertAssetUnique('codigo_activo', $fields['codigo_activo'], $id);
        assertAssetUnique('serie', $fields['serie'], $id);
        $fields['qr_base64'] = generateAssetQr($fields['codigo_activo']);
        $fields['fecha_actualizacion'] = new UTCDateTime();

        try {
            $activos->updateOne(['_id' => $id], ['$set' => $fields]);
        } catch (BulkWriteException $exception) {
            $duplicate = duplicateField($exception, ['codigo_activo', 'serie']);

            if ($duplicate === 'codigo_activo') {
                jsonResponse(409, ['error' => 'El código de activo ya existe.']);
            }

            if ($duplicate === 'serie') {
                jsonResponse(409, ['error' => 'El número de serie ya existe.']);
            }

            throw $exception;
        }

        $updated = $activos->findOne(['_id' => $id]);
        jsonResponse(200, ['data' => publicDocument($updated), 'mensaje' => 'Activo actualizado correctamente.']);
    }

    if (mongoCollection('tickets')->countDocuments(['codigo_activo' => (string) $existing['codigo_activo']]) > 0) {
        jsonResponse(409, ['error' => 'No se puede eliminar un activo con tickets asociados.']);
    }

    $activos->deleteOne(['_id' => $id]);
    jsonResponse(200, ['data' => null, 'mensaje' => 'Activo eliminado correctamente.']);
} catch (Throwable $exception) {
    handleApiException($exception);
}
