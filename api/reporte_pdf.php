<?php

declare(strict_types=1);

use Dompdf\Dompdf;
use Dompdf\Options;
use MongoDB\BSON\ObjectId;

require_once __DIR__ . '/_bootstrap.php';

/** Formatea fechas UTC para mostrarlas en el acta con hora local de Ecuador. */
function reportDate(mixed $value): string
{
    if (!is_string($value) || trim($value) === '') {
        return 'No registrada';
    }

    try {
        return (new DateTimeImmutable($value))
            ->setTimezone(new DateTimeZone('America/Guayaquil'))
            ->format('d/m/Y H:i:s');
    } catch (Throwable) {
        return 'No registrada';
    }
}

/** Escapa un campo escalar antes de insertarlo en el HTML que procesa Dompdf. */
function reportText(mixed $value, string $fallback = 'No registrado'): string
{
    if (!is_string($value) && !is_numeric($value)) {
        return escapeHtml($fallback);
    }

    $text = trim((string) $value);

    return escapeHtml($text === '' ? $fallback : $text);
}

try {
    allowMethods(['GET']);
    $actor = requireUser(['Admin', 'Tecnico', 'Usuario']);
    $ticketId = optionalQueryText('id', 24);
    $ticketCode = optionalQueryText('codigo_ticket', 32);

    if (($ticketId === null || $ticketId === '') && ($ticketCode === null || $ticketCode === '')) {
        jsonResponse(400, ['error' => 'Indica el id o el codigo_ticket para generar el acta.']);
    }

    if ($ticketId !== null && $ticketId !== '' && $ticketCode !== null && $ticketCode !== '') {
        jsonResponse(400, ['error' => 'Usa solo uno de los parámetros id o codigo_ticket.']);
    }

    $filter = [];

    if ($ticketId !== null && $ticketId !== '') {
        if (!preg_match('/^[a-f0-9]{24}$/i', $ticketId)) {
            jsonResponse(400, ['error' => 'id debe ser un ObjectId válido.']);
        }

        $filter['_id'] = new ObjectId($ticketId);
    } else {
        if (!preg_match('/^TCK-[0-9]{4}-[0-9]{4,}$/', (string) $ticketCode)) {
            jsonResponse(400, ['error' => 'codigo_ticket tiene un formato inválido.']);
        }

        $filter['codigo_ticket'] = $ticketCode;
    }

    // El usuario final solo descarga el acta de sus tickets; se responde 404 para
    // no revelar si el identificador de otro usuario existe en la colección.
    if ($actor['rol'] === 'Usuario') {
        $filter['creado_por.id'] = $actor['id'];
    }

    $ticketDocument = mongoCollection('tickets')->findOne($filter);

    if ($ticketDocument === null) {
        jsonResponse(404, ['error' => 'No se encontró el ticket solicitado.']);
    }

    if (!in_array((string) $ticketDocument['estado'], ['Resuelto', 'Cerrado'], true)) {
        jsonResponse(409, ['error' => 'El acta de cierre está disponible cuando el ticket está Resuelto o Cerrado.']);
    }

    $asset = mongoCollection('activos')->findOne([
        'codigo_activo' => (string) $ticketDocument['codigo_activo'],
    ]);

    if ($asset === null) {
        jsonResponse(404, ['error' => 'No se encontró el activo relacionado con el ticket.']);
    }

    // publicDocument normaliza ObjectId, fechas y documentos anidados para JSON/HTML.
    $ticket = publicDocument($ticketDocument);
    $assetData = publicDocument($asset);
    $createdBy = is_array($ticket['creado_por'] ?? null) ? $ticket['creado_por'] : [];
    $technician = is_array($ticket['tecnico_asignado'] ?? null) ? $ticket['tecnico_asignado'] : [];
    $comments = is_array($ticket['comentarios'] ?? null) ? $ticket['comentarios'] : [];
    $slaText = ($ticket['fecha_cierre'] ?? null) === null
        ? 'Sin fecha de cierre'
        : (($ticket['sla_cumplido'] ?? false) ? 'Cumplido' : 'Incumplido');
    $qrDataUri = (string) ($assetData['qr_base64'] ?? '');
    $hasQrImage = preg_match('/^data:image\/png;base64,[A-Za-z0-9+\/=]+$/', $qrDataUri) === 1;
    $commentRows = '';

    foreach ($comments as $comment) {
        if (!is_array($comment)) {
            continue;
        }

        $message = is_string($comment['mensaje'] ?? null) ? $comment['mensaje'] : '';
        $commentRows .= '<tr>'
            . '<td>' . reportDate($comment['fecha'] ?? null) . '</td>'
            . '<td>' . reportText($comment['autor'] ?? null) . '</td>'
            . '<td>' . reportText($comment['rol'] ?? null) . '</td>'
            . '<td>' . nl2br(escapeHtml($message), false) . '</td>'
            . '</tr>';
    }

    if ($commentRows === '') {
        $commentRows = '<tr><td colspan="4" class="empty">Este ticket no registra comentarios.</td></tr>';
    }

    $qrMarkup = $hasQrImage
        ? '<img class="qr-image" src="' . escapeHtml($qrDataUri) . '" alt="Código QR del activo">'
        : '<div class="qr-missing">Código QR no disponible</div>';

    $html = '<!DOCTYPE html>'
        . '<html lang="es">'
        . '<head>'
        . '<meta charset="UTF-8">'
        . '<title>Acta de cierre ' . reportText($ticket['codigo_ticket'] ?? null) . '</title>'
        . '<style>'
        . '@page { margin: 28px 34px 36px; }'
        . 'body { color: #1e293b; font-family: "DejaVu Sans", sans-serif; font-size: 10px; line-height: 1.45; }'
        . '.header { border-bottom: 3px solid #006837; margin-bottom: 18px; padding: 0 0 12px; }'
        . '.institution { color: #006837; font-size: 16px; font-weight: bold; margin: 0; }'
        . '.department { color: #64748b; font-size: 10px; margin: 3px 0 0; }'
        . '.document-title { color: #1e293b; font-size: 18px; margin: 18px 0 2px; }'
        . '.subtitle { color: #64748b; font-size: 9px; margin: 0; }'
        . 'h2 { border-bottom: 1px solid #e2e8f0; color: #006837; font-size: 12px; margin: 17px 0 8px; padding-bottom: 4px; }'
        . 'table { border-collapse: collapse; width: 100%; }'
        . '.details td { border: 1px solid #e2e8f0; padding: 7px 8px; vertical-align: top; }'
        . '.label { background: #f4f6f9; color: #64748b; font-size: 8px; font-weight: bold; text-transform: uppercase; width: 18%; }'
        . '.value { width: 32%; }'
        . '.description { min-height: 46px; white-space: normal; }'
        . '.asset-layout td { border: 0; padding: 4px 8px 4px 0; vertical-align: top; }'
        . '.qr-cell { text-align: center; width: 150px; }'
        . '.qr-image { height: 132px; width: 132px; }'
        . '.qr-missing { border: 1px dashed #94a3b8; color: #64748b; height: 90px; padding-top: 40px; }'
        . '.comments { margin-top: 4px; }'
        . '.comments th { background: #006837; color: #fff; font-size: 8px; padding: 7px 6px; text-align: left; }'
        . '.comments td { border: 1px solid #e2e8f0; font-size: 8px; padding: 6px; vertical-align: top; }'
        . '.comments tr { page-break-inside: avoid; }'
        . '.empty { color: #64748b; text-align: center; }'
        . '.sla { background: #e8f5e9; border-left: 4px solid #006837; margin-top: 10px; padding: 9px 10px; }'
        . '.sla-failed { background: #fff1f2; border-left-color: #be123c; }'
        . '.signatures { margin-top: 42px; table-layout: fixed; }'
        . '.signature-cell { padding: 0 18px; text-align: center; vertical-align: bottom; width: 50%; }'
        . '.signature-space { height: 62px; }'
        . '.signature-line { border-top: 1px solid #64748b; padding-top: 6px; }'
        . '.signature-role { color: #64748b; font-size: 8px; }'
        . '.footer { border-top: 1px solid #e2e8f0; color: #64748b; font-size: 8px; margin-top: 20px; padding-top: 6px; text-align: center; }'
        . '</style>'
        . '</head>'
        . '<body>'
        . '<div class="header">'
        . '<p class="institution">ESPE</p>'
        . '<p class="department">Departamento de Soporte Técnico TI</p>'
        . '<h1 class="document-title">Acta de cierre de ticket</h1>'
        . '<p class="subtitle">Constancia de atención de una incidencia de tecnología de información.</p>'
        . '</div>'
        . '<h2>Información del ticket</h2>'
        . '<table class="details">'
        . '<tr><td class="label">Código</td><td class="value">' . reportText($ticket['codigo_ticket'] ?? null) . '</td>'
        . '<td class="label">Estado final</td><td class="value">' . reportText($ticket['estado'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Título</td><td colspan="3">' . reportText($ticket['titulo'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Prioridad</td><td>' . reportText($ticket['prioridad'] ?? null) . '</td>'
        . '<td class="label">Fecha de creación</td><td>' . reportDate($ticket['fecha_creacion'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Fecha límite SLA</td><td>' . reportDate($ticket['fecha_limite_sla'] ?? null) . '</td>'
        . '<td class="label">Fecha de cierre</td><td>' . reportDate($ticket['fecha_cierre'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Reportado por</td><td>' . reportText($createdBy['nombre'] ?? null) . '</td>'
        . '<td class="label">Técnico asignado</td><td>' . reportText($technician['nombre'] ?? null, 'Sin asignar') . '</td></tr>'
        . '<tr><td class="label">Descripción</td><td colspan="3" class="description">'
        . nl2br(reportText($ticket['descripcion'] ?? null), false)
        . '</td></tr>'
        . '</table>'
        . '<div class="sla' . ($slaText === 'Incumplido' ? ' sla-failed' : '') . '">'
        . '<strong>Resultado del SLA:</strong> ' . escapeHtml($slaText)
        . '</div>'
        . '<h2>Activo relacionado</h2>'
        . '<table class="asset-layout"><tr><td>'
        . '<table class="details">'
        . '<tr><td class="label">Código</td><td>' . reportText($assetData['codigo_activo'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Nombre</td><td>' . reportText($assetData['nombre'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Tipo</td><td>' . reportText($assetData['tipo'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Marca / modelo</td><td>'
        . reportText($assetData['marca'] ?? null) . ' / ' . reportText($assetData['modelo'] ?? null)
        . '</td></tr>'
        . '<tr><td class="label">Serie</td><td>' . reportText($assetData['serie'] ?? null) . '</td></tr>'
        . '<tr><td class="label">Ubicación</td><td>' . reportText($assetData['ubicacion'] ?? null) . '</td></tr>'
        . '</table>'
        . '</td><td class="qr-cell">' . $qrMarkup . '<br><span>Código QR del activo</span></td></tr></table>'
        . '<h2>Historial de comentarios y seguimiento</h2>'
        . '<table class="comments">'
        . '<thead><tr><th>Fecha</th><th>Autor</th><th>Rol</th><th>Comentario / actividad</th></tr></thead>'
        . '<tbody>' . $commentRows . '</tbody>'
        . '</table>'
        . '<table class="signatures"><tr>'
        . '<td class="signature-cell"><div class="signature-space"></div>'
        . '<div class="signature-line">' . reportText($technician['nombre'] ?? null, 'Técnico responsable') . '</div>'
        . '<div class="signature-role">Firma del técnico</div></td>'
        . '<td class="signature-cell"><div class="signature-space"></div>'
        . '<div class="signature-line">' . reportText($createdBy['nombre'] ?? null, 'Usuario solicitante') . '</div>'
        . '<div class="signature-role">Firma de conformidad del usuario</div></td>'
        . '</tr></table>'
        . '<div class="footer">ESPE - Departamento de Soporte Técnico TI</div>'
        . '</body>'
        . '</html>';

    // El documento se renderiza sin recursos remotos y se devuelve como JSON Base64.
    // El cliente web podrá decodificarlo y descargar un archivo application/pdf.
    $options = new Options();
    $options->setIsRemoteEnabled(false);
    $options->set('isHtml5ParserEnabled', true);
    $options->setDefaultFont('DejaVu Sans');
    $options->setChroot(dirname(__DIR__));

    $dompdf = new Dompdf($options);
    $dompdf->loadHtml($html, 'UTF-8');
    $dompdf->setPaper('A4', 'portrait');
    $dompdf->render();
    $pdfBytes = $dompdf->output();
    $safeCode = preg_replace('/[^A-Za-z0-9_-]/', '', (string) $ticket['codigo_ticket']);

    jsonResponse(200, [
        'data' => [
            'filename' => 'acta-' . $safeCode . '.pdf',
            'mime_type' => 'application/pdf',
            'contenido_base64' => base64_encode($pdfBytes),
        ],
    ]);
} catch (Throwable $exception) {
    handleApiException($exception);
}
