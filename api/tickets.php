<?php

declare(strict_types=1);

use MongoDB\BSON\ObjectId;
use MongoDB\BSON\UTCDateTime;
use MongoDB\Driver\Exception\BulkWriteException;

require_once __DIR__ . '/_bootstrap.php';

const TICKET_PRIORITIES = ['Critica', 'Alta', 'Media', 'Baja'];
const TICKET_STATUSES = ['Abierto', 'En Proceso', 'Resuelto', 'Cerrado'];

/** Devuelve el número de horas del SLA configurado para cada prioridad. */
function ticketSlaHours(string $priority): int
{
    return match ($priority) {
        'Critica' => 2,
        'Alta' => 4,
        'Media' => 12,
        'Baja' => 24,
        default => throw new InvalidArgumentException('La prioridad del ticket no es válida.'),
    };
}

/** Calcula la fecha límite a partir de la fecha de creación y la prioridad. */
function ticketSlaDeadline(UTCDateTime $createdAt, string $priority): UTCDateTime
{
    $createdDate = DateTimeImmutable::createFromMutable($createdAt->toDateTime())
        ->setTimezone(new DateTimeZone('UTC'));
    $interval = new DateInterval('PT' . ticketSlaHours($priority) . 'H');

    return new UTCDateTime($createdDate->add($interval));
}

/** Convierte una fecha BSON a fecha inmutable UTC para comparar el cumplimiento. */
function ticketUtcDate(mixed $value): DateTimeImmutable
{
    if (!$value instanceof UTCDateTime) {
        throw new RuntimeException('El ticket contiene una fecha MongoDB inválida.');
    }

    return DateTimeImmutable::createFromMutable($value->toDateTime())
        ->setTimezone(new DateTimeZone('UTC'));
}

/** Valida la prioridad recibida y limita el valor a las opciones institucionales. */
function validateTicketPriority(mixed $value): string
{
    if (!is_string($value) || !in_array($value, TICKET_PRIORITIES, true)) {
        jsonResponse(400, ['error' => 'La prioridad debe ser Critica, Alta, Media o Baja.']);
    }

    return $value;
}

/** Valida el estado recibido antes de permitir una transición de ticket. */
function validateTicketStatus(mixed $value): string
{
    if (!is_string($value) || !in_array($value, TICKET_STATUSES, true)) {
        jsonResponse(400, ['error' => 'El estado debe ser Abierto, En Proceso, Resuelto o Cerrado.']);
    }

    return $value;
}

/** Obtiene el documento del técnico asignado o acepta null para dejar el ticket sin asignar. */
function ticketTechnician(mixed $value): ?array
{
    if ($value === null) {
        return null;
    }

    if (!is_string($value) || !preg_match('/^[a-f0-9]{24}$/i', $value)) {
        jsonResponse(400, ['error' => 'tecnico_asignado_id debe ser un ObjectId válido o null.']);
    }

    $technician = mongoCollection('usuarios')->findOne([
        '_id' => new ObjectId($value),
        'rol' => 'Tecnico',
    ], [
        'projection' => ['nombre' => 1, 'rol' => 1],
    ]);

    if ($technician === null) {
        jsonResponse(400, ['error' => 'El técnico asignado no existe o no tiene el rol Tecnico.']);
    }

    return [
        'id' => (string) $technician['_id'],
        'nombre' => (string) $technician['nombre'],
    ];
}

/** Valida el código ACT del activo asociado al ticket. */
function validateTicketAssetCode(mixed $value): string
{
    if (!is_string($value) || !preg_match('/^ACT-[A-Z0-9]{3,10}-[0-9]{3,4}$/', $value)) {
        jsonResponse(400, ['error' => 'El código de activo no tiene el formato ACT-AREA-001 esperado.']);
    }

    return $value;
}

/** Restringe la lectura de tickets para que un usuario final solo vea los propios. */
function ticketVisibilityFilter(array $user): array
{
    if ($user['rol'] === 'Usuario') {
        return ['creado_por.id' => $user['id']];
    }

    return [];
}

/** Busca un ticket visible para la sesión; devuelve 404 para ocultar recursos ajenos. */
function findVisibleTicket(ObjectId $id, array $user): object
{
    $filter = ['_id' => $id] + ticketVisibilityFilter($user);
    $ticket = mongoCollection('tickets')->findOne($filter);

    if ($ticket === null) {
        jsonResponse(404, ['error' => 'No se encontró el ticket solicitado.']);
    }

    return $ticket;
}

/** Calcula el siguiente código del año en curso; el índice único resuelve concurrencia. */
function nextTicketCode(): string
{
    $year = (new DateTimeImmutable('now', new DateTimeZone('UTC')))->format('Y');
    $prefix = 'TCK-' . $year . '-';
    $documents = mongoCollection('tickets')->find(
        ['codigo_ticket' => ['$regex' => '^' . preg_quote($prefix, '/') . '[0-9]+$']],
        ['projection' => ['codigo_ticket' => 1]]
    );
    $maximum = 0;

    foreach ($documents as $document) {
        $code = (string) $document['codigo_ticket'];

        if (preg_match('/-(\d+)$/', $code, $matches)) {
            $maximum = max($maximum, (int) $matches[1]);
        }
    }

    return $prefix . str_pad((string) ($maximum + 1), 4, '0', STR_PAD_LEFT);
}

/** Comprueba los cambios de estado autorizados y bloquea la reapertura de tickets cerrados. */
function assertTicketTransition(string $current, string $next): void
{
    if ($current === $next) {
        return;
    }

    $transitions = [
        'Abierto' => ['En Proceso'],
        'En Proceso' => ['Resuelto'],
        'Resuelto' => ['Cerrado'],
        'Cerrado' => [],
    ];

    if (!in_array($next, $transitions[$current] ?? [], true)) {
        jsonResponse(409, ['error' => "No se permite cambiar el estado de {$current} a {$next}."]);
    }
}

/** Indica si el usuario actual creó el ticket. */
function userOwnsTicket(array $user, object $ticket): bool
{
    return $user['rol'] === 'Usuario'
        && isset($ticket['creado_por']['id'])
        && (string) $ticket['creado_por']['id'] === $user['id'];
}

/** Inserta una nota de auditoría anidada con el formato común de comentarios. */
function ticketAuditComment(array $user, string $message): array
{
    return [
        'autor' => $user['nombre'],
        'rol' => $user['rol'],
        'mensaje' => $message,
        'fecha' => new UTCDateTime(),
    ];
}

try {
    allowMethods(['GET', 'POST', 'PUT', 'DELETE']);
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    $actor = requireUser(['Admin', 'Tecnico', 'Usuario']);
    $tickets = mongoCollection('tickets');

    if ($method === 'GET') {
        $ticketId = optionalQueryText('id', 24);
        $ticketCode = optionalQueryText('codigo_ticket', 32);

        if ($ticketId !== null) {
            $ticket = findVisibleTicket(objectIdFromQuery(), $actor);
            jsonResponse(200, ['data' => publicDocument($ticket)]);
        }

        if ($ticketCode !== null) {
            if (!preg_match('/^TCK-[0-9]{4}-[0-9]{4,}$/', $ticketCode)) {
                jsonResponse(400, ['error' => 'El código de ticket no tiene un formato válido.']);
            }

            $filter = ['codigo_ticket' => $ticketCode] + ticketVisibilityFilter($actor);
            $ticket = $tickets->findOne($filter);

            if ($ticket === null) {
                jsonResponse(404, ['error' => 'No se encontró el ticket solicitado.']);
            }

            jsonResponse(200, ['data' => publicDocument($ticket)]);
        }

        $filter = ticketVisibilityFilter($actor);
        $status = optionalQueryText('estado', 32);
        $priority = optionalQueryText('prioridad', 16);
        $assetCode = optionalQueryText('codigo_activo', 32);
        $technicianId = optionalQueryText('tecnico_id', 24);

        if ($status !== null && $status !== '') {
            $filter['estado'] = validateTicketStatus($status);
        }

        if ($priority !== null && $priority !== '') {
            $filter['prioridad'] = validateTicketPriority($priority);
        }

        if ($assetCode !== null && $assetCode !== '') {
            $filter['codigo_activo'] = validateTicketAssetCode($assetCode);
        }

        if ($technicianId !== null && $technicianId !== '') {
            if (!in_array($actor['rol'], ['Admin', 'Tecnico'], true)) {
                jsonResponse(403, ['error' => 'Solo un administrador o técnico puede filtrar por técnico asignado.']);
            }

            if ($technicianId === 'sin_asignar') {
                // La igualdad null también encuentra documentos sin la ruta anidada.
                $filter['tecnico_asignado.id'] = null;
            } elseif (!preg_match('/^[a-f0-9]{24}$/i', $technicianId)) {
                jsonResponse(400, ['error' => 'tecnico_id debe ser un ObjectId válido.']);
            } else {
                $filter['tecnico_asignado.id'] = strtolower($technicianId);
            }
        }

        $search = optionalQueryText('q', 120);

        if ($search === null || $search === '') {
            $search = optionalQueryText('buscar', 120) ?? '';
        }

        $page = queryInteger('page', 1, 1, 100000);
        $limit = queryInteger('limit', 50, 1, 100);

        if ($search !== '') {
            // El lookup permite buscar por nombre del activo sin descargar tickets a PHP.
            $safeSearch = preg_quote($search, '/');
            $pipeline = [];

            // Evita serializar un filtro vacío como arreglo BSON dentro de $match.
            if ($filter !== []) {
                $pipeline[] = ['$match' => (object) $filter];
            }

            $pipeline[] = [
                '$lookup' => [
                    'from' => 'activos',
                    'localField' => 'codigo_activo',
                    'foreignField' => 'codigo_activo',
                    'as' => 'activo_busqueda',
                ],
            ];

            // Busca tanto los nombres canónicos como los alias usados por clientes externos.
            $pipeline[] = [
                '$match' => [
                    '$or' => [
                        ['codigo_ticket' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['codigo' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['titulo' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['descripcion' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['codigo_activo' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['activo_codigo' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['activo_nombre' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['activo_busqueda.codigo_activo' => ['$regex' => $safeSearch, '$options' => 'i']],
                        ['activo_busqueda.nombre' => ['$regex' => $safeSearch, '$options' => 'i']],
                    ],
                ],
            ];

            $pipeline[] = [
                '$facet' => [
                    'data' => [
                        ['$sort' => ['fecha_creacion' => -1]],
                        ['$skip' => ($page - 1) * $limit],
                        ['$limit' => $limit],
                        ['$project' => ['activo_busqueda' => 0]],
                    ],
                    'total' => [
                        ['$count' => 'total'],
                    ],
                ],
            ];

            $aggregateResults = iterator_to_array($tickets->aggregate($pipeline), false);
            $searchResult = $aggregateResults[0] ?? [];
            $documents = $searchResult['data'] ?? [];
            $total = (int) ($searchResult['total'][0]['total'] ?? 0);
        } else {
            $total = $tickets->countDocuments($filter);
            $documents = $tickets->find($filter, [
                'sort' => ['fecha_creacion' => -1],
                'skip' => ($page - 1) * $limit,
                'limit' => $limit,
            ]);
        }

        $items = [];
        $assetCodes = [];

        foreach ($documents as $document) {
            $ticketData = publicDocument($document);
            $items[] = $ticketData;
            $assetCodes[$ticketData['codigo_activo']] = true;
        }

        // Consulta todos los nombres de activo de la página en una sola operación.
        $assetNames = [];
        if ($assetCodes !== []) {
            $assetDocuments = mongoCollection('activos')->find(
                ['codigo_activo' => ['$in' => array_keys($assetCodes)]],
                ['projection' => ['codigo_activo' => 1, 'nombre' => 1]]
            );

            foreach ($assetDocuments as $assetDocument) {
                $assetNames[(string) $assetDocument['codigo_activo']] = (string) $assetDocument['nombre'];
            }
        }

        foreach ($items as &$ticketData) {
            $ticketData['nombre_activo'] = $assetNames[$ticketData['codigo_activo']] ?? 'Activo no encontrado';
        }
        unset($ticketData);

        jsonResponse(200, [
            'data' => $items,
            'paginacion' => ['pagina' => $page, 'limite' => $limit, 'total' => $total],
        ]);
    }

    requireCsrfToken();

    if ($method === 'POST' && isset($_GET['id'])) {
        // POST con id agrega un comentario sin reemplazar el documento del ticket.
        $ticket = findVisibleTicket(objectIdFromQuery(), $actor);

        if ($ticket['estado'] === 'Cerrado') {
            jsonResponse(409, ['error' => 'No se pueden agregar comentarios a un ticket cerrado.']);
        }

        $body = jsonBody();
        assertAllowedKeys($body, ['mensaje']);
        $message = requiredText($body, 'mensaje', 1, 2000);
        $comment = ticketAuditComment($actor, $message);

        $tickets->updateOne(
            ['_id' => $ticket['_id']],
            [
                '$push' => ['comentarios' => $comment],
                '$set' => ['fecha_actualizacion' => new UTCDateTime()],
            ]
        );

        $updated = $tickets->findOne(['_id' => $ticket['_id']]);
        jsonResponse(201, ['data' => publicDocument($updated), 'mensaje' => 'Comentario agregado correctamente.']);
    }

    if ($method === 'POST') {
        $body = jsonBody();
        assertAllowedKeys($body, [
            'codigo_activo',
            'titulo',
            'descripcion',
            'prioridad',
            'tecnico_asignado_id',
        ]);
        $assetCode = validateTicketAssetCode($body['codigo_activo'] ?? null);
        $asset = mongoCollection('activos')->findOne(['codigo_activo' => $assetCode]);

        if ($asset === null) {
            jsonResponse(404, ['error' => 'No existe un activo con el código indicado.']);
        }

        if ($asset['estado'] === 'De Baja') {
            jsonResponse(409, ['error' => 'No se puede abrir un ticket para un activo dado de baja.']);
        }

        $title = requiredText($body, 'titulo', 4, 140);
        $description = requiredText($body, 'descripcion', 10, 5000);
        $priority = validateTicketPriority($body['prioridad'] ?? null);
        $assignee = null;

        if (array_key_exists('tecnico_asignado_id', $body)) {
            if ($actor['rol'] !== 'Admin') {
                jsonResponse(403, ['error' => 'Solo un administrador puede asignar técnicos al crear un ticket.']);
            }

            $assignee = ticketTechnician($body['tecnico_asignado_id']);
        }

        $createdAt = new UTCDateTime();
        $deadline = ticketSlaDeadline($createdAt, $priority);
        $baseDocument = [
            'codigo_activo' => $assetCode,
            'titulo' => $title,
            'descripcion' => $description,
            'prioridad' => $priority,
            'estado' => 'Abierto',
            'creado_por' => [
                'id' => $actor['id'],
                'nombre' => $actor['nombre'],
            ],
            'tecnico_asignado' => $assignee,
            'fecha_creacion' => $createdAt,
            'fecha_limite_sla' => $deadline,
            'fecha_cierre' => null,
            'sla_cumplido' => false,
            'comentarios' => [],
            'fecha_actualizacion' => $createdAt,
        ];

        // El índice único es la garantía final; si dos solicitudes calculan el mismo
        // correlativo, se vuelve a consultar el máximo antes del siguiente intento.
        for ($attempt = 0; $attempt < 3; $attempt++) {
            $document = ['codigo_ticket' => nextTicketCode()] + $baseDocument;

            try {
                $result = $tickets->insertOne($document);
                $document['_id'] = $result->getInsertedId();

                jsonResponse(201, [
                    'data' => publicDocument($document),
                    'mensaje' => 'Ticket creado correctamente.',
                ]);
            } catch (BulkWriteException $exception) {
                if (duplicateField($exception, ['codigo_ticket']) === 'codigo_ticket') {
                    continue;
                }

                throw $exception;
            }
        }

        jsonResponse(409, ['error' => 'No se pudo reservar un código de ticket. Vuelve a intentarlo.']);
    }

    $ticketId = objectIdFromQuery();
    $ticket = findVisibleTicket($ticketId, $actor);

    if ($method === 'PUT') {
        $body = jsonBody();
        assertAllowedKeys($body, [
            'titulo',
            'descripcion',
            'prioridad',
            'estado',
            'tecnico_asignado_id',
        ]);

        if ($body === []) {
            jsonResponse(400, ['error' => 'Incluye al menos un campo para actualizar.']);
        }

        $isEndUser = $actor['rol'] === 'Usuario';

        if (array_key_exists('tecnico_asignado_id', $body) && $actor['rol'] !== 'Admin') {
            jsonResponse(403, ['error' => 'Solo un administrador puede asignar o reasignar técnicos.']);
        }

        if ($isEndUser) {
            if (!userOwnsTicket($actor, $ticket) || $ticket['estado'] !== 'Abierto') {
                jsonResponse(403, ['error' => 'Solo puedes editar tu ticket mientras permanezca Abierto.']);
            }

            if (array_intersect(array_keys($body), ['prioridad', 'estado', 'tecnico_asignado_id']) !== []) {
                jsonResponse(403, ['error' => 'Un usuario final solo puede modificar el título y la descripción.']);
            }
        }

        $changes = [];
        $auditMessages = [];

        if (array_key_exists('titulo', $body)) {
            $changes['titulo'] = requiredText($body, 'titulo', 4, 140);
        }

        if (array_key_exists('descripcion', $body)) {
            $changes['descripcion'] = requiredText($body, 'descripcion', 10, 5000);
        }

        if (!$isEndUser && array_key_exists('prioridad', $body)) {
            $priority = validateTicketPriority($body['prioridad']);
            $changes['prioridad'] = $priority;

            if ($priority !== (string) $ticket['prioridad']) {
                $auditMessages[] = "Prioridad modificada: {$ticket['prioridad']} → {$priority}.";
                $deadline = ticketSlaDeadline($ticket['fecha_creacion'], $priority);
                $changes['fecha_limite_sla'] = $deadline;

                if ($ticket['fecha_cierre'] instanceof UTCDateTime) {
                    $changes['sla_cumplido'] = ticketUtcDate($ticket['fecha_cierre']) <= ticketUtcDate($deadline);
                }
            }
        }

        if ($actor['rol'] === 'Admin' && array_key_exists('tecnico_asignado_id', $body)) {
            $assignee = ticketTechnician($body['tecnico_asignado_id']);
            $previousAssignee = $ticket['tecnico_asignado']['nombre'] ?? 'Sin asignar';
            $nextAssignee = $assignee['nombre'] ?? 'Sin asignar';
            $changes['tecnico_asignado'] = $assignee;

            if ($previousAssignee !== $nextAssignee) {
                $auditMessages[] = "Técnico asignado: {$previousAssignee} → {$nextAssignee}.";
            }
        }

        if (!$isEndUser && array_key_exists('estado', $body)) {
            $nextStatus = validateTicketStatus($body['estado']);
            $currentStatus = (string) $ticket['estado'];
            assertTicketTransition($currentStatus, $nextStatus);
            $changes['estado'] = $nextStatus;

            if ($nextStatus !== $currentStatus) {
                $auditMessages[] = "Estado cambiado: {$currentStatus} → {$nextStatus}.";

                if (in_array($nextStatus, ['Resuelto', 'Cerrado'], true)) {
                    $closedAt = new UTCDateTime();
                    $deadline = $changes['fecha_limite_sla'] ?? $ticket['fecha_limite_sla'];
                    $changes['fecha_cierre'] = $closedAt;
                    $changes['sla_cumplido'] = ticketUtcDate($closedAt) <= ticketUtcDate($deadline);
                } else {
                    $changes['fecha_cierre'] = null;
                    $changes['sla_cumplido'] = false;
                }
            }
        }

        if ($changes === []) {
            jsonResponse(400, ['error' => 'No se recibieron cambios válidos para guardar.']);
        }

        $changes['fecha_actualizacion'] = new UTCDateTime();
        $update = ['$set' => $changes];

        if ($auditMessages !== []) {
            $auditComments = [];

            foreach ($auditMessages as $auditMessage) {
                $auditComments[] = ticketAuditComment($actor, $auditMessage);
            }

            $update['$push'] = ['comentarios' => ['$each' => $auditComments]];
        }

        $tickets->updateOne(['_id' => $ticket['_id']], $update);
        $updated = $tickets->findOne(['_id' => $ticket['_id']]);

        jsonResponse(200, ['data' => publicDocument($updated), 'mensaje' => 'Ticket actualizado correctamente.']);
    }

    if ($actor['rol'] !== 'Admin') {
        jsonResponse(403, ['error' => 'Solo un administrador puede eliminar tickets.']);
    }

    $comments = $ticket['comentarios'] ?? [];
    $hasComments = $comments instanceof Countable
        ? count($comments) > 0
        : (is_array($comments) && $comments !== []);

    if ($ticket['estado'] !== 'Abierto' || $hasComments) {
        jsonResponse(409, ['error' => 'Solo se eliminan tickets Abiertos que aún no tengan comentarios.']);
    }

    $tickets->deleteOne(['_id' => $ticket['_id']]);
    jsonResponse(200, ['data' => null, 'mensaje' => 'Ticket eliminado correctamente.']);
} catch (Throwable $exception) {
    handleApiException($exception);
}
