<?php

declare(strict_types=1);

use MongoDB\BSON\UTCDateTime;

require_once __DIR__ . '/_bootstrap.php';

/** Convierte un cursor ISO 8601 estricto a una fecha UTC para MongoDB. */
function notificationCursorDate(string $value): DateTimeImmutable
{
    $pattern = '/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/D';

    if (!preg_match($pattern, $value, $matches)) {
        jsonResponse(400, ['error' => 'nuevos_desde debe ser una fecha ISO 8601 con zona horaria.']);
    }

    $fraction = str_pad($matches[2] ?? '', 6, '0');
    $timezone = $matches[3] === 'Z' ? '+00:00' : $matches[3];
    $normalized = $matches[1] . '.' . $fraction . $timezone;
    $date = DateTimeImmutable::createFromFormat('!Y-m-d\TH:i:s.uP', $normalized);
    $parseErrors = DateTimeImmutable::getLastErrors();

    if (
        $date === false
        || ($parseErrors !== false && ($parseErrors['warning_count'] > 0 || $parseErrors['error_count'] > 0))
    ) {
        jsonResponse(400, ['error' => 'nuevos_desde contiene una fecha ISO 8601 inválida.']);
    }

    return $date->setTimezone(new DateTimeZone('UTC'));
}

try {
    allowMethods(['GET']);
    requireUser(['Admin', 'Tecnico']);

    $serverTime = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    $serverTimeIso = $serverTime->format('Y-m-d\TH:i:s.v\Z');
    $newTickets = [];
    $cursorValue = optionalQueryText('nuevos_desde', 64);

    // Sin cursor solo se establece la marca inicial, sin devolver incidencias antiguas.
    if ($cursorValue !== null && $cursorValue !== '') {
        $cursorDate = notificationCursorDate($cursorValue);
        $documents = mongoCollection('tickets')->find(
            ['fecha_creacion' => ['$gt' => new UTCDateTime($cursorDate)]],
            [
                'projection' => [
                    'codigo_ticket' => 1,
                    'titulo' => 1,
                    'prioridad' => 1,
                    'codigo_activo' => 1,
                    'fecha_creacion' => 1,
                ],
                'sort' => ['fecha_creacion' => 1],
            ]
        );

        foreach ($documents as $ticket) {
            if (!($ticket['fecha_creacion'] instanceof UTCDateTime)) {
                continue;
            }

            $createdAt = DateTimeImmutable::createFromMutable($ticket['fecha_creacion']->toDateTime())
                ->setTimezone(new DateTimeZone('UTC'));

            $newTickets[] = [
                'codigo' => (string) ($ticket['codigo_ticket'] ?? ''),
                'titulo' => (string) ($ticket['titulo'] ?? ''),
                'prioridad' => (string) ($ticket['prioridad'] ?? ''),
                'activo_codigo' => (string) ($ticket['codigo_activo'] ?? ''),
                'fecha_creacion' => $createdAt->format('Y-m-d\TH:i:s.v\Z'),
            ];
        }
    }

    jsonResponse(200, [
        'server_time' => $serverTimeIso,
        'tickets' => $newTickets,
    ]);
} catch (Throwable $exception) {
    handleApiException($exception);
}
