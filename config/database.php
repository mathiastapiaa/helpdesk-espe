<?php

declare(strict_types=1);

use Dotenv\Dotenv;
use MongoDB\Client;
use MongoDB\Database;

/**
 * Carga las variables de entorno sin reemplazar variables del sistema operativo.
 * El archivo .env es local y no se incluye en el repositorio.
 */
$projectRoot = dirname(__DIR__);
$autoloadPath = $projectRoot . DIRECTORY_SEPARATOR . 'vendor' . DIRECTORY_SEPARATOR . 'autoload.php';

if (!is_file($autoloadPath)) {
    throw new RuntimeException(
        'No se encontraron las dependencias de Composer. Ejecuta "composer install" en la raíz del proyecto.'
    );
}

require_once $autoloadPath;

if (is_file($projectRoot . DIRECTORY_SEPARATOR . '.env')) {
    Dotenv::createImmutable($projectRoot)->safeLoad();
}

// La aplicación almacena fechas en UTC para evitar diferencias entre equipos.
date_default_timezone_set('UTC');

/**
 * Obtiene una variable de entorno y aplica el valor alternativo indicado.
 *
 * @param string $name Nombre de la variable.
 * @param string|null $default Valor por defecto cuando no está definida.
 */
function appEnv(string $name, ?string $default = null): ?string
{
    $value = $_ENV[$name] ?? $_SERVER[$name] ?? getenv($name);

    if ($value === false || $value === null || $value === '') {
        return $default;
    }

    return (string) $value;
}

/**
 * Mantiene un único cliente y una única conexión lógica a MongoDB por proceso.
 * También crea los índices que protegen la unicidad de las claves del modelo.
 */
final class MongoDatabase
{
    private static ?self $instance = null;

    private Client $client;

    private Database $database;

    private function __construct()
    {
        if (!extension_loaded('mongodb')) {
            throw new RuntimeException(
                'La extensión nativa mongodb no está habilitada en el PHP que ejecuta Apache.'
            );
        }

        $uri = appEnv('MONGODB_URI', 'mongodb://127.0.0.1:27017');
        $databaseName = appEnv('MONGODB_DATABASE', 'helpdesk_espe');

        if ($uri === null || trim($uri) === '') {
            throw new RuntimeException('Configura MONGODB_URI en el archivo .env.');
        }

        if ($databaseName === null || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $databaseName)) {
            throw new RuntimeException('MONGODB_DATABASE tiene un formato inválido.');
        }

        // La selección de base de datos es diferida; la primera operación confirma la conexión.
        $this->client = new Client($uri, [
            'serverSelectionTimeoutMS' => 5000,
            'connectTimeoutMS' => 5000,
        ]);
        $this->database = $this->client->selectDatabase($databaseName);

        $this->createUniqueIndexes();
    }

    /** Devuelve la instancia única de acceso a la base de datos. */
    public static function instance(): self
    {
        if (self::$instance === null) {
            self::$instance = new self();
        }

        return self::$instance;
    }

    /** Entrega una colección tipada por su nombre. */
    public function collection(string $name): MongoDB\Collection
    {
        return $this->database->selectCollection($name);
    }

    /** Devuelve la base para operaciones de agregación o diagnóstico. */
    public function database(): Database
    {
        return $this->database;
    }

    /**
     * Crea índices de forma idempotente para proteger claves y acelerar consultas.
     * Las validaciones previas de cada endpoint dan mensajes claros; los índices
     * únicos son la protección final ante escrituras simultáneas con el mismo valor.
     */
    private function createUniqueIndexes(): void
    {
        $this->database->selectCollection('usuarios')->createIndex(
            ['email' => 1],
            ['unique' => true, 'name' => 'usuarios_email_uq']
        );

        $this->database->selectCollection('tipos_activos')->createIndex(
            ['nombre' => 1],
            ['unique' => true, 'name' => 'tipos_activos_nombre_uq']
        );

        $this->database->selectCollection('activos')->createIndex(
            ['codigo_activo' => 1],
            ['unique' => true, 'name' => 'activos_codigo_activo_uq']
        );

        $this->database->selectCollection('activos')->createIndex(
            ['serie' => 1],
            ['unique' => true, 'name' => 'activos_serie_uq']
        );

        $this->database->selectCollection('tickets')->createIndex(
            ['codigo_ticket' => 1],
            ['unique' => true, 'name' => 'tickets_codigo_ticket_uq']
        );

        // El polling de notificaciones consulta el campo de creación por rango.
        $this->database->selectCollection('tickets')->createIndex(
            ['fecha_creacion' => 1],
            ['name' => 'tickets_fecha_creacion']
        );

        // Estos índices aceleran consultas frecuentes de historial y listas.
        $this->database->selectCollection('tickets')->createIndex(
            ['codigo_activo' => 1, 'fecha_creacion' => -1],
            ['name' => 'tickets_activo_fecha']
        );
        $this->database->selectCollection('tickets')->createIndex(
            ['estado' => 1, 'fecha_creacion' => -1],
            ['name' => 'tickets_estado_fecha']
        );
    }
}
