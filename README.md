# Sistema Web de Mesa de Ayuda ESPE

Aplicación web institucional para registrar y atender incidentes de TI, administrar activos, identificar equipos mediante códigos QR y dar seguimiento a acuerdos de nivel de servicio (SLA).

## Funcionalidades

- Inicio de sesión con roles `Admin`, `Tecnico` y `Usuario`, sesiones PHP y protección CSRF para operaciones de escritura.
- Inventario de equipos con catálogo de tipos, códigos y series únicos, etiquetas QR y consulta del historial de tickets.
- Tickets con prioridades, estados, comentarios anidados, técnico asignado y cálculo de SLA por prioridad.
- Semáforo para SLA vigente, próximo a vencer, vencido y cumplido/incumplido al cerrar.
- Escaneo de QR desde la cámara, lectores ópticos HID y códigos introducidos manualmente.
- Dashboard con gráficos Chart.js basados en aggregation pipelines de MongoDB.
- Actas de cierre en PDF con datos del ticket, activo, QR, historial de comentarios y espacios para firmas.

## Arquitectura

El backend utiliza PHP 8.x sin un framework pesado. Los archivos de `api/` exponen endpoints REST que reciben y responden JSON; el acta se entrega como contenido PDF codificado en una respuesta JSON. `api/_bootstrap.php` centraliza sesiones, respuestas, validaciones y tratamiento de errores.

`config/database.php` carga Composer y `.env`, mantiene una conexión Singleton a MongoDB y crea índices únicos para correos, nombres de tipo, códigos de activo, series y códigos de ticket. La conexión se inicializa al primer acceso a una colección. El modelo utiliza cuatro colecciones principales: `usuarios`, `tipos_activos`, `activos` y `tickets`.

El navegador usa HTML5, CSS institucional, Bootstrap 5 y JavaScript Vanilla. `public/js/api.js` centraliza `fetch()` con rutas relativas (`../api/`), cookies de sesión y token CSRF. Las vistas no contienen código de presentación dentro de los endpoints.

## Requisitos

- Windows con XAMPP y Apache.
- PHP 8.x ejecutado por XAMPP; la configuración del proyecto requiere PHP 8.1 o superior.
- Extensión nativa `mongodb` **1.21.16**, habilitada tanto para PHP CLI como para Apache.
- Extensiones PHP `dom`, `gd` y `mbstring`.
- Composer.
- Servicio MongoDB local o un servidor MongoDB accesible desde el equipo.
- Dependencias Composer compatibles con la configuración acordada: `mongodb/mongodb ^1.21`, `endroid/qr-code ^5.1`, `dompdf/dompdf ^3.1` y `vlucas/phpdotenv ^5.8`.
- Conexión a Internet para las fuentes, iconos y bibliotecas frontend cargadas desde CDN.

El proyecto está pensado para residir en:

```text
C:\xampp\htdocs\helpdesk-espe
```

## Instalación local

1. Copia el proyecto en `C:\xampp\htdocs\helpdesk-espe` e inicia Apache y MongoDB desde XAMPP o desde los servicios de Windows.

2. Comprueba que la extensión MongoDB está cargada por el PHP de XAMPP:

   ```powershell
   C:\xampp\php\php.exe -m | findstr /I mongodb
   ```

   Para que Apache utilice la misma extensión, revisa `C:\xampp\php\php.ini`, habilita la extensión compatible con tu instalación de PHP y reinicia Apache.

3. Copia `.env.example` a `.env`. En una instalación local estándar, el archivo queda configurado así:

   ```dotenv
   APP_ENV=local
   APP_DEBUG=false
   APP_TIMEZONE=UTC
   APP_BASE_URL=http://localhost/helpdesk-espe/public
   MONGODB_URI=mongodb://127.0.0.1:27017
   MONGODB_DATABASE=helpdesk_espe
   SESSION_NAME=HELPDESK_ESPE_SESSION
   ```

   Ajusta `MONGODB_URI` y `MONGODB_DATABASE` si usas autenticación, otro host o una base distinta. Para generar QR que funcionen desde teléfonos y otras computadoras de la red, cambia `APP_BASE_URL` por la dirección IP o el nombre del servidor, por ejemplo `http://192.168.1.20/helpdesk-espe/public`. No compartas ni publiques `.env`.

4. Abre una terminal en la raíz del proyecto y ejecuta Composer con el PHP de XAMPP:

   ```powershell
   cd C:\xampp\htdocs\helpdesk-espe
   composer install
   ```

   Verifica que `php` y Composer usan el PHP de XAMPP y que `ext-mongodb` corresponde a la versión 1.21.16. No ejecutes `config/database.php` directamente: es un archivo de configuración que carga la API y el seed.

5. Inicializa o actualiza los datos demo desde la consola:

   ```powershell
   cd C:\xampp\htdocs\helpdesk-espe
   C:\xampp\php\php.exe seed\seed_data.php
   ```

   El script usa `.env`, crea índices mediante el Singleton y genera cuatro usuarios, siete tipos, diez activos con sus QR PNG y dieciocho tickets de demostración. Es idempotente: reutiliza las claves únicas en cada ejecución y actualiza los documentos demo existentes. Al volverlo a ejecutar, también restaura las contraseñas conocidas de las cuentas demo.

6. Abre el sistema en el navegador:

   ```text
   http://localhost/helpdesk-espe/public/
   ```

7. Para verificar los documentos, abre MongoDB Compass con el mismo `MONGODB_URI` de `.env` y revisa la base `helpdesk_espe`. Después de ejecutar el seed deben aparecer `usuarios`, `tipos_activos`, `activos` y `tickets`. El script informa cuántos documentos insertó y actualizó.

### Inicialización desde navegador

La ejecución por consola es la opción recomendada. El modo web está deshabilitado de manera predeterminada y, si se habilita, acepta conexiones solo desde `localhost`/loopback, exige `APP_ENV=local`, un token secreto de al menos 32 caracteres, una solicitud `POST` y confirmación explícita.

Para habilitarlo temporalmente en el `.env` local:

```dotenv
SEED_WEB_ENABLED=true
SEED_WEB_TOKEN=coloca_aqui_un_secreto_aleatorio_de_32_caracteres_o_mas
```

Abre `http://localhost/helpdesk-espe/seed/seed_data.php`, introduce el token y confirma. La respuesta no se almacena en caché y muestra las credenciales demo. Al terminar, elimina esas dos variables o deja `SEED_WEB_ENABLED=false`.

## Credenciales de prueba

El seed imprime estas credenciales en la consola o en su página local de resultado. Las cuentas demo se crean con `password_hash()` y pueden iniciar sesión de inmediato.

| Rol | Correo | Contraseña de prueba |
| --- | --- | --- |
| Admin | `admin@espe.edu.ec` | `Admin-ESPE-2026!` |
| Tecnico | `tecnico1@espe.edu.ec` | `Tecnico1-ESPE-2026!` |
| Tecnico | `tecnico2@espe.edu.ec` | `Tecnico2-ESPE-2026!` |
| Usuario | `usuario@espe.edu.ec` | `Usuario-ESPE-2026!` |

Estas claves son exclusivamente para demostración local. Ejecutar de nuevo el seed las restaura en las cuentas demo. Cámbialas o elimina las cuentas de prueba antes de publicar el sistema o habilitar acceso desde una red compartida.

## Endpoints REST

Todas las rutas parten de `http://localhost/helpdesk-espe/api/`. Salvo el inicio de sesión, las peticiones de escritura requieren una sesión activa y el encabezado `X-CSRF-Token`. Los cuerpos de entrada y las respuestas de API usan JSON.

| Endpoint | Método | Uso y permisos principales |
| --- | --- | --- |
| `auth.php` | `GET` | Consulta la sesión activa y devuelve el usuario y `csrf_token`; requiere sesión. |
| `auth.php` | `POST` | Inicia sesión con `email` y `password`; no requiere CSRF. |
| `auth.php` | `DELETE` | Cierra la sesión; requiere sesión y CSRF. |
| `usuarios.php` | `GET` | Lista usuarios o consulta uno con `?id=...`; solo Admin. |
| `usuarios.php` | `POST` | Crea un usuario con `nombre`, `email`, `password` y `rol`; solo Admin y CSRF. |
| `usuarios.php?id=...` | `PUT` | Actualiza datos de un usuario; solo Admin y CSRF. |
| `usuarios.php?id=...` | `DELETE` | Elimina un usuario sujeto a las reglas del último administrador; solo Admin y CSRF. |
| `tipos_activos.php` | `GET` | Obtiene el catálogo dinámico de tipos; requiere sesión. |
| `tipos_activos.php` | `POST` | Crea un tipo en mayúsculas; Admin o Tecnico y CSRF. |
| `activos.php` | `GET` | Lista activos con `page`, `limit`, `q`, `tipo` y `estado`; también acepta `?id=...`, `?codigo=...` o `?siguiente_codigo=AREA`. Requiere sesión. |
| `activos.php` | `POST` | Crea un activo y genera su QR; recibe `codigo_activo`, `nombre`, `tipo`, `marca`, `modelo`, `serie`, `ubicacion` y `estado`; Admin o Tecnico y CSRF. |
| `activos.php?id=...` | `PUT` | Actualiza un activo; usa los mismos campos que `POST`; Admin o Tecnico y CSRF. |
| `activos.php?id=...` | `DELETE` | Elimina el activo solo si no tiene tickets relacionados; Admin o Tecnico y CSRF. |
| `tickets.php` | `GET` | Lista tickets con filtros `estado`, `prioridad`, `codigo_activo`, `tecnico_id`, `q`, `page` y `limit`; acepta `?id=...` o `?codigo_ticket=...`. El Usuario solo ve sus tickets. |
| `tickets.php` | `POST` | Crea ticket con `codigo_activo`, `titulo`, `descripcion` y `prioridad`; puede incluir `tecnico_asignado_id`; requiere sesión y CSRF. |
| `tickets.php?id=...` | `POST` | Añade un comentario anidado con `mensaje`; requiere sesión y CSRF. |
| `tickets.php?id=...` | `PUT` | Actualiza título, descripción, prioridad, estado o técnico según rol y transiciones permitidas; requiere CSRF. |
| `tickets.php?id=...` | `DELETE` | Elimina solo tickets abiertos sin comentarios; solo Admin y CSRF. |
| `dashboard.php` | `GET` | Devuelve indicadores y datos agregados para los tres gráficos; Admin o Tecnico. |
| `reporte_pdf.php?id=...` | `GET` | Genera el acta de un ticket resuelto o cerrado y la devuelve como JSON con `contenido_base64`. También acepta `?codigo_ticket=...`. Requiere sesión. |

## Colección de Postman

Importa `postman/HelpDesk_ESPE.postman_collection.json`. La variable `base_url` inicia con `http://localhost/helpdesk-espe/api`; la prueba del request de Login guarda el token CSRF de la respuesta en la variable de entorno `csrf_token` y en la colección como respaldo. Postman conserva además la cookie de sesión recibida durante el inicio de sesión.

Las solicitudes de mutación incluyen `X-CSRF-Token: {{csrf_token}}`. Completa o revisa `login_email`, `login_password`, `activo_id` y `ticket_id` según las respuestas de tu entorno. El request de creación de activo debe ejecutarse antes que el de creación de ticket si la base no contiene otros activos.

## Operación y seguridad

- No publiques `.env`, tokens CSRF, contraseñas ni los datos de prueba.
- El modo web del seed es local y requiere una clave adicional; desactívalo una vez inicializada la base.
- Las contraseñas demo son conocidas y el seed las restablece. No uses esas cuentas en producción.
- Usa HTTPS al permitir acceso desde otros equipos; los navegadores suelen reservar el acceso a cámara para contextos seguros. El QR se genera a partir de `APP_BASE_URL`, por lo que esa URL debe ser accesible desde los dispositivos que lo escaneen.
- Los errores de la API incluyen códigos HTTP y JSON. Si no se conecta, revisa el servicio MongoDB, `MONGODB_URI`, `MONGODB_DATABASE`, el `php.ini` utilizado por Apache y el log de Apache.
