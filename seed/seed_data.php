<?php

declare(strict_types=1);

use Endroid\QrCode\Color\Color;
use Endroid\QrCode\Encoding\Encoding;
use Endroid\QrCode\ErrorCorrectionLevel;
use Endroid\QrCode\QrCode;
use Endroid\QrCode\RoundBlockSizeMode;
use Endroid\QrCode\Writer\PngWriter;
use MongoDB\BSON\UTCDateTime;
use MongoDB\Collection;

/**
 * Población inicial de prueba para desarrollo local.
 *
 * La ejecución es idempotente: los documentos se identifican por sus claves únicas
 * y se actualizan en el mismo lugar en cada corrida. Las cuentas demo recuperan las
 * contraseñas documentadas aquí; no se deben conservar en un entorno de producción.
 */
$projectRoot = dirname(__DIR__);
ini_set('display_errors', '0');
error_reporting(E_ALL);

try {
    require_once $projectRoot . DIRECTORY_SEPARATOR . 'config' . DIRECTORY_SEPARATOR . 'database.php';
} catch (Throwable $exception) {
    error_log('HelpDesk seed bootstrap: ' . $exception->getMessage());

    if (PHP_SAPI === 'cli') {
        fwrite(STDERR, 'No se pudo cargar Composer o la configuración del proyecto.' . PHP_EOL);
        exit(1);
    }

    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('X-Content-Type-Options: nosniff');
    echo 'No se pudo cargar Composer o la configuración del proyecto.';
    exit;
}

/** Convierte una fecha inmutable UTC al formato BSON compatible con MongoDB Driver 1.x. */
function seedUtcDate(DateTimeImmutable $date): UTCDateTime
{
    $utcDate = $date->setTimezone(new DateTimeZone('UTC'));
    $milliseconds = ((int) $utcDate->format('U') * 1000)
        + intdiv((int) $utcDate->format('u'), 1000);

    return new UTCDateTime($milliseconds);
}

/** Construye un comentario anidado respetando el esquema que consume la API. */
function seedComment(string $author, string $role, string $message, DateTimeImmutable $date): array
{
    return [
        'autor' => $author,
        'rol' => $role,
        'mensaje' => $message,
        'fecha' => seedUtcDate($date),
    ];
}

/** Genera el QR PNG real que apunta a la vista móvil del activo. */
function seedAssetQr(string $assetCode): string
{
    $baseUrl = rtrim((string) appEnv('APP_BASE_URL', 'http://localhost/helpdesk-espe/public'), '/');
    $parts = parse_url($baseUrl);

    if (
        !is_array($parts)
        || !in_array($parts['scheme'] ?? '', ['http', 'https'], true)
        || empty($parts['host'])
    ) {
        throw new RuntimeException('APP_BASE_URL debe ser una dirección absoluta HTTP o HTTPS.');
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

/** Guarda un documento mediante su índice único y devuelve si fue insertado o actualizado. */
function seedUpsert(Collection $collection, string $field, array $document): string
{
    $result = $collection->updateOne(
        [$field => $document[$field]],
        ['$set' => $document],
        ['upsert' => true]
    );

    return $result->getUpsertedCount() > 0 ? 'insertados' : 'actualizados';
}

/** Termina una solicitud web con una página HTML mínima y estado HTTP no exitoso. */
function seedWebError(int $status, string $message): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('X-Content-Type-Options: nosniff');
    header('X-Robots-Tag: noindex, nofollow, noarchive');

    echo '<!doctype html><html lang="es"><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Seed HelpDesk ESPE</title><body><h1>No se ejecutó el seed</h1><p>'
        . htmlspecialchars($message, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
        . '</p></body></html>';
    exit;
}

/** Renderiza el formulario local de confirmación sin exponer el token en la URL. */
function renderSeedWebForm(): never
{
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('X-Content-Type-Options: nosniff');
    header('X-Robots-Tag: noindex, nofollow, noarchive');

    echo '<!doctype html><html lang="es"><head><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Inicializar HelpDesk ESPE</title><style>'
        . 'body{font:16px Arial,sans-serif;max-width:620px;margin:3rem auto;padding:0 1rem;color:#1e293b}'
        . 'label{display:block;margin:1rem 0 .35rem}input{box-sizing:border-box;width:100%;padding:.7rem}'
        . 'button{margin-top:1rem;padding:.75rem 1rem;background:#006837;color:white;border:0;border-radius:.4rem}'
        . '.notice{padding:1rem;background:#fff7ed;border-left:4px solid #d4af37}'
        . '</style></head><body><h1>Inicializar datos de prueba</h1>'
        . '<p class="notice">Este proceso crea las cuentas demo y restablece sus contraseñas conocidas. '
        . 'Úsalo solo en desarrollo local.</p>'
        . '<form method="post" autocomplete="off">'
        . '<label for="seed-token">Token local SEED_WEB_TOKEN</label>'
        . '<input id="seed-token" name="token" type="password" minlength="32" maxlength="256" required autocomplete="off">'
        . '<label><input name="confirmar" type="checkbox" value="si" required> Confirmo que deseo poblar MongoDB con datos de prueba.</label>'
        . '<button type="submit">Ejecutar inicialización</button></form></body></html>';
    exit;
}

/** Revisa las barreras del modo web antes de permitir escrituras o mostrar credenciales. */
function validateSeedWebAccess(): void
{
    $remoteAddress = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    $isLoopback = $remoteAddress === '::1'
        || $remoteAddress === '127.0.0.1'
        || str_starts_with($remoteAddress, '127.');

    if (!$isLoopback) {
        seedWebError(403, 'El seed web solo admite conexiones originadas en esta misma computadora.');
    }

    if (appEnv('APP_ENV', 'local') !== 'local' || appEnv('SEED_WEB_ENABLED', 'false') !== 'true') {
        seedWebError(403, 'El seed web está deshabilitado. Ejecuta el script por consola o habilítalo solo en desarrollo local.');
    }

    $token = appEnv('SEED_WEB_TOKEN', '');
    if ($token === null || strlen($token) < 32) {
        seedWebError(403, 'Configura SEED_WEB_TOKEN con al menos 32 caracteres en .env.');
    }

    if (strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')) === 'GET') {
        renderSeedWebForm();
    }

    if (strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')) !== 'POST') {
        seedWebError(405, 'Usa GET para abrir el formulario o POST para confirmar la inicialización.');
    }

    $submittedToken = $_POST['token'] ?? null;
    if (!is_string($submittedToken) || !hash_equals($token, $submittedToken)) {
        seedWebError(403, 'El token de inicialización no es válido.');
    }

    if (($_POST['confirmar'] ?? '') !== 'si') {
        seedWebError(400, 'Debes confirmar que deseas poblar la base con datos de prueba.');
    }
}

/** Muestra el resumen de manera legible en terminal o como tabla HTML escapada. */
function renderSeedResult(array $summary, array $credentials, bool $isCli): void
{
    if ($isCli) {
        echo "Inicialización HelpDesk ESPE completada.\n";
        echo 'Base MongoDB: ' . $summary['database'] . "\n\n";
        echo "Colección       Insertados  Actualizados\n";
        echo "----------------------------------------\n";

        foreach ($summary['collections'] as $name => $counts) {
            echo str_pad($name, 16)
                . str_pad((string) $counts['insertados'], 12)
                . (string) $counts['actualizados'] . "\n";
        }

        echo "\nCuentas de prueba (cambia estas claves antes de exponer el sistema):\n";
        foreach ($credentials as $credential) {
            echo '- ' . $credential['rol'] . ': ' . $credential['email']
                . ' | contraseña: ' . $credential['password'] . "\n";
        }

        return;
    }

    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('X-Content-Type-Options: nosniff');
    header('X-Robots-Tag: noindex, nofollow, noarchive');
    echo '<!doctype html><html lang="es"><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>Seed HelpDesk ESPE</title><body><h1>Inicialización completada</h1>'
        . '<p>Base MongoDB: <strong>'
        . htmlspecialchars($summary['database'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
        . '</strong></p><h2>Resumen de colecciones</h2><table border="1" cellpadding="6">'
        . '<thead><tr><th>Colección</th><th>Insertados</th><th>Actualizados</th></tr></thead><tbody>';

    foreach ($summary['collections'] as $name => $counts) {
        echo '<tr><td>' . htmlspecialchars($name, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            . '</td><td>' . (int) $counts['insertados'] . '</td><td>'
            . (int) $counts['actualizados'] . '</td></tr>';
    }

    echo '</tbody></table><h2>Credenciales de prueba</h2>'
        . '<p>Guárdalas de forma segura y cambia las contraseñas antes de publicar.</p>'
        . '<table border="1" cellpadding="6"><thead><tr><th>Rol</th><th>Correo</th>'
        . '<th>Contraseña</th></tr></thead><tbody>';

    foreach ($credentials as $credential) {
        echo '<tr><td>' . htmlspecialchars($credential['rol'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            . '</td><td>' . htmlspecialchars($credential['email'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            . '</td><td><code>' . htmlspecialchars($credential['password'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8')
            . '</code></td></tr>';
    }

    echo '</tbody></table></body></html>';
}

/** Crea de forma repetible los documentos de usuarios, catálogos, activos y tickets. */
function runSeed(): array
{
    $environment = appEnv('APP_ENV', 'local');
    if ($environment !== 'local' && appEnv('SEED_ALLOW_NON_LOCAL', 'false') !== 'true') {
        throw new RuntimeException('El seed está limitado a APP_ENV=local. No se ejecutará en un entorno no local.');
    }

    $databaseName = appEnv('MONGODB_DATABASE', 'helpdesk_espe');
    $database = MongoDatabase::instance()->database();
    $usersCollection = $database->selectCollection('usuarios');
    $typesCollection = $database->selectCollection('tipos_activos');
    $assetsCollection = $database->selectCollection('activos');
    $ticketsCollection = $database->selectCollection('tickets');
    $summary = [
        'database' => $databaseName,
        'collections' => [
            'usuarios' => ['insertados' => 0, 'actualizados' => 0],
            'tipos_activos' => ['insertados' => 0, 'actualizados' => 0],
            'activos' => ['insertados' => 0, 'actualizados' => 0],
            'tickets' => ['insertados' => 0, 'actualizados' => 0],
        ],
    ];

    // Las claves demo cumplen el mínimo de 12 caracteres requerido por usuarios.php.
    $credentials = [
        [
            'nombre' => 'Administración HelpDesk',
            'email' => 'admin@espe.edu.ec',
            'password' => '000000000000',
            //'password' => 'Admin-ESPE-2026!',
            'rol' => 'Admin',
        ],
        [
            'nombre' => 'Técnico de Soporte 1',
            'email' => 'tecnico1@espe.edu.ec',
            'password' => '000000000000',
            //'password' => 'Tecnico1-ESPE-2026!',
            'rol' => 'Tecnico',
        ],
        [
            'nombre' => 'Técnico de Soporte 2',
            'email' => 'tecnico2@espe.edu.ec',
            'password' => '000000000000',
            //'password' => 'Tecnico2-ESPE-2026!',
            'rol' => 'Tecnico',
        ],
        [
            'nombre' => 'Usuario de Prueba',
            'email' => 'usuario@espe.edu.ec',
            'password' => '000000000000',
            //'password' => 'Usuario-ESPE-2026!',
            'rol' => 'Usuario',
        ],
    ];

    $userIds = [];
    foreach ($credentials as $credential) {
        // password_hash conserva únicamente un hash; cada re-ejecución restaura la clave demo.
        $userDocument = [
            'nombre' => $credential['nombre'],
            'email' => $credential['email'],
            'password' => password_hash($credential['password'], PASSWORD_DEFAULT),
            'rol' => $credential['rol'],
            'fecha_creacion' => seedUtcDate(new DateTimeImmutable('now', new DateTimeZone('UTC'))),
        ];
        $resultType = seedUpsert($usersCollection, 'email', $userDocument);
        $summary['collections']['usuarios'][$resultType]++;
        $user = $usersCollection->findOne(['email' => $credential['email']]);

        if ($user === null) {
            throw new RuntimeException('No se pudo recuperar el usuario demo después de guardarlo.');
        }

        $userIds[$credential['email']] = (string) $user['_id'];
    }

    // Los tipos se crean una sola vez y el índice único impide duplicados por nombre.
    $types = [
        'LAPTOP',
        'PC DE ESCRITORIO',
        'SWITCH',
        'ROUTER',
        'IMPRESORA',
        'PROYECTOR',
        'ACCESS POINT',
    ];
    foreach ($types as $typeName) {
        $typeDocument = [
            'nombre' => $typeName,
            'fecha_creacion' => seedUtcDate(new DateTimeImmutable('now', new DateTimeZone('UTC'))),
        ];
        $resultType = seedUpsert($typesCollection, 'nombre', $typeDocument);
        $summary['collections']['tipos_activos'][$resultType]++;
    }

    // Cada activo usa código, serie únicos y el QR PNG que se entrega también al frontend.
    $assetRows = [
        ['ACT-LAB01-001', 'Laptop de laboratorio 01', 'LAPTOP', 'Dell', 'Latitude 5440', 'ESPE-LAP-0001', 'Laboratorio 1', 'Operativo'],
        ['ACT-LAB01-002', 'Laptop de laboratorio 02', 'LAPTOP', 'HP', 'ProBook 450 G10', 'ESPE-LAP-0002', 'Laboratorio 1', 'En Mantenimiento'],
        ['ACT-OFI01-001', 'Equipo administrativo 01', 'PC DE ESCRITORIO', 'Lenovo', 'ThinkCentre M70s', 'ESPE-PC-0101', 'Oficina de Sistemas', 'Operativo'],
        ['ACT-OFI01-002', 'Equipo administrativo 02', 'PC DE ESCRITORIO', 'Dell', 'OptiPlex 7010', 'ESPE-PC-0102', 'Oficina de Sistemas', 'Operativo'],
        ['ACT-RED01-001', 'Switch principal de laboratorio', 'SWITCH', 'Cisco', 'CBS350-24T', 'ESPE-SW-0201', 'Rack de Comunicaciones', 'Operativo'],
        ['ACT-RED01-002', 'Router de contingencia', 'ROUTER', 'MikroTik', 'RB4011iGS+', 'ESPE-RT-0202', 'Rack de Comunicaciones', 'En Mantenimiento'],
        ['ACT-ADM01-001', 'Impresora de Secretaría', 'IMPRESORA', 'HP', 'LaserJet Pro M404dn', 'ESPE-PR-0301', 'Secretaría', 'Operativo'],
        ['ACT-AUL01-001', 'Proyector aula 101', 'PROYECTOR', 'Epson', 'PowerLite X49', 'ESPE-PY-0401', 'Aula 101', 'Operativo'],
        ['ACT-RED02-001', 'Punto de acceso edificio A', 'ACCESS POINT', 'Ubiquiti', 'UniFi U6-Pro', 'ESPE-AP-0501', 'Edificio A - Piso 2', 'Operativo'],
        ['ACT-LAB02-001', 'Laptop de préstamo', 'LAPTOP', 'Acer', 'TravelMate P2', 'ESPE-LAP-0601', 'Bodega TI', 'De Baja'],
    ];
    $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
    foreach ($assetRows as [$code, $name, $type, $brand, $model, $serial, $location, $status]) {
        $assetDocument = [
            'codigo_activo' => $code,
            'nombre' => $name,
            'tipo' => $type,
            'marca' => $brand,
            'modelo' => $model,
            'serie' => $serial,
            'ubicacion' => $location,
            'estado' => $status,
            'qr_base64' => seedAssetQr($code),
            'creado_por' => [
                'id' => $userIds['admin@espe.edu.ec'],
                'nombre' => 'Administración HelpDesk',
            ],
            'fecha_creacion' => seedUtcDate($now),
            'fecha_actualizacion' => seedUtcDate($now),
        ];
        $resultType = seedUpsert($assetsCollection, 'codigo_activo', $assetDocument);
        $summary['collections']['activos'][$resultType]++;
    }

    // Cada par cerrado se ubica en uno de los seis meses que consulta el dashboard.
    $completedBlueprints = [
        [0, 'Resuelto', 'Critica', true, 'ACT-LAB01-001', 'tecnico1@espe.edu.ec', 'Falla intermitente de inicio de sesión'],
        [0, 'Cerrado', 'Alta', false, 'ACT-OFI01-001', 'tecnico2@espe.edu.ec', 'Revisión de actualización del sistema'],
        [1, 'Cerrado', 'Media', true, 'ACT-ADM01-001', 'tecnico1@espe.edu.ec', 'Impresora no toma el papel'],
        [1, 'Resuelto', 'Baja', false, 'ACT-AUL01-001', 'tecnico2@espe.edu.ec', 'Ajuste de enfoque del proyector'],
        [2, 'Resuelto', 'Alta', true, 'ACT-RED01-001', 'tecnico1@espe.edu.ec', 'Pérdida de conectividad en el switch'],
        [2, 'Cerrado', 'Critica', false, 'ACT-RED01-002', 'tecnico2@espe.edu.ec', 'Intermitencia en el enlace de red'],
        [3, 'Cerrado', 'Baja', true, 'ACT-LAB01-002', 'tecnico1@espe.edu.ec', 'Instalación de software institucional'],
        [3, 'Resuelto', 'Media', false, 'ACT-OFI01-002', 'tecnico2@espe.edu.ec', 'Equipo lento al iniciar aplicaciones'],
        [4, 'Resuelto', 'Critica', true, 'ACT-RED02-001', 'tecnico1@espe.edu.ec', 'Punto de acceso sin señal inalámbrica'],
        [4, 'Cerrado', 'Alta', false, 'ACT-LAB02-001', 'tecnico2@espe.edu.ec', 'Diagnóstico de batería del equipo'],
        [5, 'Cerrado', 'Media', true, 'ACT-AUL01-001', 'tecnico1@espe.edu.ec', 'Proyector sin señal HDMI'],
        [5, 'Resuelto', 'Baja', false, 'ACT-ADM01-001', 'tecnico2@espe.edu.ec', 'Configuración de impresora de red'],
    ];

    $ticketRows = [];
    foreach ($completedBlueprints as [$monthsAgo, $status, $priority, $slaMet, $assetCode, $technicianEmail, $title]) {
        $monthStart = $now->modify('first day of this month')
            ->modify('-' . $monthsAgo . ' months');
        $createdAt = $monthStart->modify('+6 days')->setTime(10, 0, 0);
        if ($createdAt >= $now) {
            // No se permiten fechas futuras si el seed se ejecuta al inicio del mes.
            $createdAt = $now->modify('-2 hours');
        }

        $slaHours = match ($priority) {
            'Critica' => 2,
            'Alta' => 4,
            'Media' => 12,
            'Baja' => 24,
        };
        $deadlineAt = $createdAt->modify('+' . $slaHours . ' hours');
        $elapsedHours = $slaMet ? max(1, (int) floor($slaHours * 0.65)) : $slaHours + 2;
        $closedAt = $createdAt->modify('+' . $elapsedHours . ' hours');
        $ticketRows[] = [
            'codigo_activo' => $assetCode,
            'titulo' => $title,
            'descripcion' => 'Incidencia de prueba para mostrar el flujo de atención, los comentarios y el cálculo de SLA.',
            'prioridad' => $priority,
            'estado' => $status,
            'creado_por' => [
                'id' => $userIds['usuario@espe.edu.ec'],
                'nombre' => 'Usuario de Prueba',
            ],
            'tecnico_asignado' => [
                'id' => $userIds[$technicianEmail],
                'nombre' => $technicianEmail === 'tecnico1@espe.edu.ec'
                    ? 'Técnico de Soporte 1'
                    : 'Técnico de Soporte 2',
            ],
            'fecha_creacion' => $createdAt,
            'fecha_limite_sla' => $deadlineAt,
            'fecha_cierre' => $closedAt,
            'sla_cumplido' => $slaMet,
            'comentarios' => [
                seedComment('Usuario de Prueba', 'Usuario', 'Reporto el inconveniente y adjunto los detalles para su revisión.', $createdAt->modify('+5 minutes')),
                seedComment(
                    $technicianEmail === 'tecnico1@espe.edu.ec' ? 'Técnico de Soporte 1' : 'Técnico de Soporte 2',
                    'Tecnico',
                    'Se realizó el diagnóstico y se documentó la solución aplicada al equipo.',
                    $closedAt->modify('-2 minutes')
                ),
            ],
            'fecha_actualizacion' => $closedAt,
        ];
    }

    // Incidencias abiertas y en proceso cubren SLA holgado, próximo y vencido.
    $pendingBlueprints = [
        ['Abierto', 'Media', 'ACT-LAB01-001', null, 20, 'No reconoce la red inalámbrica'],
        ['Abierto', 'Alta', 'ACT-OFI01-001', null, 3, 'Solicitud de revisión de equipo'],
        ['Abierto', 'Baja', 'ACT-ADM01-001', null, 30, 'La impresora deja una marca en las hojas'],
        ['En Proceso', 'Critica', 'ACT-RED01-001', 'tecnico1@espe.edu.ec', 1, 'Interrupción de conectividad en laboratorio'],
        ['En Proceso', 'Alta', 'ACT-RED02-001', 'tecnico2@espe.edu.ec', 3, 'Cobertura inalámbrica inestable'],
        ['En Proceso', 'Baja', 'ACT-OFI01-002', 'tecnico1@espe.edu.ec', 30, 'Revisión de periféricos del puesto'],
    ];
    foreach ($pendingBlueprints as [$status, $priority, $assetCode, $technicianEmail, $hoursAgo, $title]) {
        $createdAt = $now->modify('-' . $hoursAgo . ' hours');
        $slaHours = match ($priority) {
            'Critica' => 2,
            'Alta' => 4,
            'Media' => 12,
            'Baja' => 24,
        };
        $comments = [
            seedComment('Usuario de Prueba', 'Usuario', 'Se registra el caso para atención del departamento de soporte.', $createdAt->modify('+3 minutes')),
        ];

        if ($technicianEmail !== null) {
            $comments[] = seedComment(
                $technicianEmail === 'tecnico1@espe.edu.ec' ? 'Técnico de Soporte 1' : 'Técnico de Soporte 2',
                'Tecnico',
                'El equipo está en diagnóstico; actualizaré el ticket cuando concluya la revisión.',
                $createdAt->modify('+15 minutes')
            );
        }

        $technician = null;
        if ($technicianEmail !== null) {
            $technician = [
                'id' => $userIds[$technicianEmail],
                'nombre' => $technicianEmail === 'tecnico1@espe.edu.ec'
                    ? 'Técnico de Soporte 1'
                    : 'Técnico de Soporte 2',
            ];
        }

        $ticketRows[] = [
            'codigo_activo' => $assetCode,
            'titulo' => $title,
            'descripcion' => 'Caso de demostración pendiente de cierre, con fechas preparadas para visualizar el semáforo SLA.',
            'prioridad' => $priority,
            'estado' => $status,
            'creado_por' => [
                'id' => $userIds['usuario@espe.edu.ec'],
                'nombre' => 'Usuario de Prueba',
            ],
            'tecnico_asignado' => $technician,
            'fecha_creacion' => $createdAt,
            'fecha_limite_sla' => $createdAt->modify('+' . $slaHours . ' hours'),
            'fecha_cierre' => null,
            'sla_cumplido' => false,
            'comentarios' => $comments,
            'fecha_actualizacion' => $now,
        ];
    }

    // Los 18 tickets se identifican por código y se actualizan en vez de duplicarse.
    $year = $now->format('Y');
    foreach ($ticketRows as $index => $ticketRow) {
        $ticketDocument = [
            'codigo_ticket' => 'TCK-' . $year . '-' . str_pad((string) ($index + 1), 4, '0', STR_PAD_LEFT),
        ] + $ticketRow;
        $ticketDocument['fecha_creacion'] = seedUtcDate($ticketDocument['fecha_creacion']);
        $ticketDocument['fecha_limite_sla'] = seedUtcDate($ticketDocument['fecha_limite_sla']);
        $ticketDocument['fecha_cierre'] = $ticketDocument['fecha_cierre'] instanceof DateTimeImmutable
            ? seedUtcDate($ticketDocument['fecha_cierre'])
            : null;
        $ticketDocument['fecha_actualizacion'] = seedUtcDate($ticketDocument['fecha_actualizacion']);

        $resultType = seedUpsert($ticketsCollection, 'codigo_ticket', $ticketDocument);
        $summary['collections']['tickets'][$resultType]++;
    }

    return [$summary, $credentials];
}

// En web se aplican controles adicionales; la ejecución recomendada es por consola.
$isCli = PHP_SAPI === 'cli';
if (!$isCli) {
    validateSeedWebAccess();
}

try {
    [$seedSummary, $demoCredentials] = runSeed();
    renderSeedResult($seedSummary, $demoCredentials, $isCli);
} catch (Throwable $exception) {
    if ($isCli) {
        fwrite(STDERR, 'Error al inicializar HelpDesk ESPE: ' . $exception->getMessage() . PHP_EOL);
        exit(1);
    }

    error_log('HelpDesk seed web: ' . $exception->getMessage());
    seedWebError(500, 'No se pudo inicializar la base de datos. Revisa la consola de Apache y .env.');
}
