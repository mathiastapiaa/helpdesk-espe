<?php

declare(strict_types=1);

use MongoDB\BSON\UTCDateTime;

require_once __DIR__ . '/_bootstrap.php';

try {
    allowMethods(['GET']);
    requireUser(['Admin', 'Tecnico']);
    $tickets = mongoCollection('tickets');

    // Esta agregación calcula todos los indicadores en MongoDB. PHP solo serializa
    // el documento agregado y no recorre tickets para sumar resultados.
    $indicatorsPipeline = [
        [
            '$group' => [
                '_id' => null,
                'tickets_abiertos' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$estado', 'Abierto']],
                            1,
                            0,
                        ],
                    ],
                ],
                'tickets_en_proceso' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$estado', 'En Proceso']],
                            1,
                            0,
                        ],
                    ],
                ],
                'tickets_resueltos' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$estado', 'Resuelto']],
                            1,
                            0,
                        ],
                    ],
                ],
                'tickets_cerrados' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$estado', 'Cerrado']],
                            1,
                            0,
                        ],
                    ],
                ],
            ],
        ],
        ['$project' => ['_id' => 0]],
    ];
    $indicatorCursor = $tickets->aggregate($indicatorsPipeline, ['allowDiskUse' => true]);
    $indicators = [
        'tickets_total' => 0,
        'tickets_abiertos' => 0,
        'tickets_en_proceso' => 0,
        'tickets_resueltos' => 0,
        'tickets_cerrados' => 0,
    ];

    foreach ($indicatorCursor as $indicatorDocument) {
        $indicators = publicDocument($indicatorDocument);
        break;
    }

    // $count calcula el total directamente en MongoDB, incluido el caso vacío.
    $totalCursor = $tickets->aggregate([
        ['$count' => 'total'],
    ]);

    foreach ($totalCursor as $totalDocument) {
        $indicators['tickets_total'] = (int) $totalDocument['total'];
        break;
    }

    // La dona se alimenta del conteo por estado agrupado en MongoDB.
    $statePipeline = [
        [
            '$group' => [
                '_id' => '$estado',
                'total' => ['$sum' => 1],
            ],
        ],
        ['$sort' => ['total' => -1, '_id' => 1]],
    ];
    $stateCursor = $tickets->aggregate($statePipeline, ['allowDiskUse' => true]);
    $ticketsByState = [];

    foreach ($stateCursor as $document) {
        $ticketsByState[] = publicDocument($document);
    }

    // Las barras cuentan tickets que ya comenzaron atención y tienen técnico asignado.
    $technicianPipeline = [
        [
            '$match' => [
                'estado' => ['$in' => ['En Proceso', 'Resuelto', 'Cerrado']],
                'tecnico_asignado.id' => ['$exists' => true, '$ne' => null],
            ],
        ],
        [
            '$group' => [
                '_id' => '$tecnico_asignado.id',
                'nombre' => ['$first' => '$tecnico_asignado.nombre'],
                'total' => ['$sum' => 1],
            ],
        ],
        ['$sort' => ['total' => -1, 'nombre' => 1]],
        [
            '$project' => [
                '_id' => 0,
                'tecnico_id' => '$_id',
                'nombre' => 1,
                'total' => 1,
            ],
        ],
    ];
    $technicianCursor = $tickets->aggregate($technicianPipeline, ['allowDiskUse' => true]);
    $ticketsByTechnician = [];

    foreach ($technicianCursor as $document) {
        $ticketsByTechnician[] = publicDocument($document);
    }

    // Se limita la gráfica de SLA a los seis meses recientes y a tickets finalizados.
    // Los pendientes quedan fuera del denominador de cumplimiento/incumplimiento.
    $firstMonth = (new DateTimeImmutable('first day of this month', new DateTimeZone('UTC')))
        ->modify('-5 months');
    $slaStart = new UTCDateTime($firstMonth);
    $slaPipeline = [
        [
            '$match' => [
                'fecha_cierre' => ['$gte' => $slaStart, '$ne' => null],
                'sla_cumplido' => ['$in' => [true, false]],
            ],
        ],
        [
            '$group' => [
                '_id' => [
                    'mes' => [
                        '$dateToString' => [
                            'format' => '%Y-%m',
                            'date' => '$fecha_cierre',
                            'timezone' => 'UTC',
                        ],
                    ],
                    'cumplido' => '$sla_cumplido',
                ],
                'total' => ['$sum' => 1],
            ],
        ],
        [
            '$group' => [
                '_id' => '$_id.mes',
                'cumplidos' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$_id.cumplido', true]],
                            '$total',
                            0,
                        ],
                    ],
                ],
                'incumplidos' => [
                    '$sum' => [
                        '$cond' => [
                            ['$eq' => ['$_id.cumplido', false]],
                            '$total',
                            0,
                        ],
                    ],
                ],
            ],
        ],
        ['$sort' => ['_id' => 1]],
        [
            '$project' => [
                '_id' => 0,
                'mes' => '$_id',
                'cumplidos' => 1,
                'incumplidos' => 1,
            ],
        ],
    ];
    $slaCursor = $tickets->aggregate($slaPipeline, ['allowDiskUse' => true]);
    $slaByMonth = [];

    foreach ($slaCursor as $document) {
        $slaByMonth[] = publicDocument($document);
    }

    jsonResponse(200, [
        'data' => [
            'indicadores' => $indicators,
            'graficos' => [
                'tickets_por_estado' => $ticketsByState,
                'tickets_atendidos_por_tecnico' => $ticketsByTechnician,
                'sla_por_mes' => $slaByMonth,
            ],
        ],
    ]);
} catch (Throwable $exception) {
    handleApiException($exception);
}
