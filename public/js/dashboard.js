/* Consulta indicadores y dibuja los tres gráficos del tablero gerencial. */
(() => {
    "use strict";

    const chartInstances = {};
    const colors = ["#006837", "#008b45", "#d4af37", "#94a3b8", "#be123c", "#0f766e"];

    /** Destruye un gráfico anterior antes de dibujar datos recién consultados. */
    function replaceChart(key, canvasId, configuration) {
        if (chartInstances[key]) {
            chartInstances[key].destroy();
        }

        const canvas = document.getElementById(canvasId);
        chartInstances[key] = new Chart(canvas, configuration);
    }

    /** Carga las estadísticas agregadas por MongoDB y actualiza el dashboard. */
    async function loadDashboard() {
        const refreshButton = document.getElementById("refresh-dashboard");
        refreshButton.disabled = true;

        try {
            const payload = await window.apiRequest("dashboard.php");
            const data = payload.data;
            const indicators = data.indicadores;
            const charts = data.graficos;

            document.getElementById("kpi-total").textContent = indicators.tickets_total ?? 0;
            document.getElementById("kpi-open").textContent = indicators.tickets_abiertos ?? 0;
            document.getElementById("kpi-progress").textContent = indicators.tickets_en_proceso ?? 0;
            document.getElementById("kpi-closed").textContent = indicators.tickets_cerrados ?? 0;

            drawStatusChart(charts.tickets_por_estado || []);
            drawTechnicianChart(charts.tickets_atendidos_por_tecnico || []);
            drawSlaChart(charts.sla_por_mes || []);

            document.getElementById("dashboard-updated").textContent = `Actualizado ${window.formatDate(new Date().toISOString())}`;
            window.showAlert("Indicadores actualizados.", "success", "app-alerts", 2500);
        } catch (error) {
            window.showAlert(error.message, "danger");
        } finally {
            refreshButton.disabled = false;
        }
    }

    /** Dibuja la dona de tickets agrupados por estado. */
    function drawStatusChart(rows) {
        const labels = rows.map((row) => row._id || "Sin estado");
        const values = rows.map((row) => Number(row.total || 0));

        replaceChart("status", "chart-status", {
            type: "doughnut",
            data: {
                labels,
                datasets: [{
                    data: values,
                    backgroundColor: labels.map((_, index) => colors[index % colors.length]),
                    borderColor: "#ffffff",
                    borderWidth: 3,
                    hoverOffset: 6,
                }],
            },
            options: {
                maintainAspectRatio: false,
                cutout: "65%",
                plugins: {
                    legend: {
                        position: "bottom",
                        labels: { usePointStyle: true, padding: 18, color: "#64748b" },
                    },
                },
            },
        });
    }

    /** Dibuja las barras del conteo de tickets atendidos por técnico. */
    function drawTechnicianChart(rows) {
        replaceChart("technicians", "chart-technicians", {
            type: "bar",
            data: {
                labels: rows.map((row) => row.nombre || "Técnico"),
                datasets: [{
                    label: "Tickets atendidos",
                    data: rows.map((row) => Number(row.total || 0)),
                    backgroundColor: "#008b45",
                    borderRadius: 7,
                    maxBarThickness: 42,
                }],
            },
            options: {
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    x: { grid: { display: false }, ticks: { color: "#64748b" } },
                    y: {
                        beginAtZero: true,
                        ticks: { precision: 0, color: "#64748b" },
                        grid: { color: "#edf1f5" },
                    },
                },
            },
        });
    }

    /** Dibuja el comparativo mensual de tickets que cumplieron o incumplieron SLA. */
    function drawSlaChart(rows) {
        replaceChart("sla", "chart-sla", {
            type: "bar",
            data: {
                labels: rows.map((row) => row.mes || "Sin mes"),
                datasets: [
                    {
                        label: "Cumplidos",
                        data: rows.map((row) => Number(row.cumplidos || 0)),
                        backgroundColor: "#008b45",
                        borderRadius: 5,
                    },
                    {
                        label: "Incumplidos",
                        data: rows.map((row) => Number(row.incumplidos || 0)),
                        backgroundColor: "#be123c",
                        borderRadius: 5,
                    },
                ],
            },
            options: {
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        position: "bottom",
                        labels: { usePointStyle: true, padding: 18, color: "#64748b" },
                    },
                },
                scales: {
                    x: { grid: { display: false }, ticks: { color: "#64748b" } },
                    y: {
                        beginAtZero: true,
                        ticks: { precision: 0, color: "#64748b" },
                        grid: { color: "#edf1f5" },
                    },
                },
            },
        });
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const session = await window.requireAuth({ roles: ["Admin", "Tecnico"] });
        if (!session) {
            return;
        }

        document.getElementById("refresh-dashboard").addEventListener("click", loadDashboard);
        await loadDashboard();
    });
})();
