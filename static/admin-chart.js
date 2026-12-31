let viewChart = null;

// Зберігаємо діапазон годин графіку в localStorage
const CHART_HOURS_KEY = 'chart_hours';
function getChartHours() { return parseInt(localStorage.getItem(CHART_HOURS_KEY) ?? '24'); }
function saveChartHours(h) { localStorage.setItem(CHART_HOURS_KEY, String(h)); }

function initChartControls() {
    const sel = document.getElementById('chart-hours-select');
    if (!sel) return;
    sel.value = getChartHours();
    sel.addEventListener('change', () => {
        saveChartHours(parseInt(sel.value));
        if (viewChart && viewChart._currentValues) {
            loadChart(viewChart._currentValues, viewChart._currentTitle);
        }
    });
}


async function loadChart(values, title) {
    if (!values || !values.length) return;

    // Запам'ятовуємо ID групи, ДЛЯ якої ми починаємо вантажити графік
    const savedGroupId = state.currentGroupId;

    const hours = getChartHours();
    const now   = Math.floor(Date.now() / 1000);
    const from  = now - hours * 3600;
    const ids   = values.map(v => v.id).join(',');

    const titleEl = document.getElementById('chart-title');
    if (titleEl) titleEl.textContent = title;

    destroyChartCleanly();

    // ЛЕТИМО В БАЗУ ДАНИХ (це займає час)
    const measures = await apiFetch(`/measure/?value_ids=${ids}&start_time=${from}&end_time=${now}`);

    // СУВОРЕ ПРАВИЛО БЕЗПЕКИ:
    // Якщо поки вантажилась історія, юзер уже змінив групу або занулив її — ГАСИМО ЦЕЙ ЗАПИТ!
    if (savedGroupId !== state.currentGroupId || !state.currentGroupId) {
        return;
    }

    if (!measures || measures.__error) return;

    // Малюємо графік тільки якщо група все ще та сама
    renderChart(measures, values);
}

function renderChart(measures, values) {
    const ctx = document.getElementById('main-chart');
    if (!ctx) return;
    if (viewChart) { viewChart.destroy(); viewChart = null; }
    const colors = ['#2A6496','#C0392B','#2E8B3A','#C07800','#8B2FC9','#1A8C8C','#E67E22','#2980B9'];

    const datasets = measures.map((m, i) => {
        const v = values.find(vv => vv.id === m.id);
        const color = colors[i % colors.length];
        return {
            label: v?.value_name ?? `#${m.id}`,

             data: m.values.map(p => {
                let currentVal = p.val;
                // Якщо значення критично мале (f64::MIN), міняємо на null
                if (currentVal === null || currentVal === undefined || currentVal < -1e+300) {
                    currentVal = null;
                }
                return {
                    x: p.timestamp * 1000,
                    y: currentVal
                };
            }),

            borderColor: color,
            backgroundColor: color + '22',
            borderWidth: 2,
            pointRadius: 0,
            pointHoverRadius: 4,
            tension: 0.2,
            spanGaps: false // Змушує Chart.js робити красивий розрив лінії, а не з'єднувати точки через порожнечу
        };
    });

    viewChart = new Chart(ctx, {
        type: 'line',
        data: { datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'nearest', intersect: false, axis: 'x' },
            // interaction: { mode: 'index', intersect: false, axis: 'x' },
            plugins: {
                legend: { position: 'top', labels: { font: { family: 'JetBrains Mono, monospace', size: 11 } } },
                tooltip: {
                    callbacks: {
                        title: ctx => new Date(ctx[0].parsed.x).toLocaleString('uk-UA'),
                        // --- ЗАХИСТ ТУЛТІПА ВІД NULL ---
                        label: ctx => {
                            const val = ctx.parsed.y;
                            if (val === null || val === undefined) {
                                return `${ctx.dataset.label}: Немає даних (Немає зв'язку)`;
                            }
                            return `${ctx.dataset.label}: ${val.toFixed(2)}`;
                        }
                    }
                }
            },
            scales: {
                x: { type: 'time', time: { unit: 'hour', displayFormats: { hour: 'HH:mm', day: 'dd.MM' } }, ticks: { maxRotation: 0, font: { size: 10 } } },
                y: { ticks: { font: { size: 10 } } }
            }
        }
    });

    viewChart._valueTags = {};
    viewChart._currentValues = values;
    viewChart._currentTitle  = document.getElementById('chart-title').textContent;
    measures.forEach((m, i) => {
        const v = values.find(vv => vv.id === m.id);
        if (v) viewChart._valueTags[v.value_tag] = i;
    });
}

function appendChartPoint(tag, value) {
    // Якщо графіка немає, або у нього немає даних, або тег не належить ЦЬОМУ графіку — негайно виходимо!
    if (!viewChart || !viewChart.data || !viewChart.data.datasets || viewChart._valueTags === undefined) return;
    if (value === null || value === undefined || value < -1e+300) {
        value = null; // перетворюємо на зрозумілий для Chart.js пропуск даних
    }

    const dsIdx = viewChart._valueTags[tag];
    if (dsIdx === undefined || !viewChart.data.datasets[dsIdx]) return;

    try {
        const parsedValue = parseFloat(value);
        if (isNaN(parsedValue)) return; // Захист від сміття замість цифр

        viewChart.data.datasets[dsIdx].data.push({
            x: Date.now(),
            y: parsedValue
        });

        // Обмежуємо масив точок, щоб графік не розпухав до нескінченності
        if (viewChart.data.datasets[dsIdx].data.length > 6000) {
            viewChart.data.datasets[dsIdx].data.shift();
        }

        // Оновлюємо графік БЕЗ анімації, щоб не навантажувати процесор
        viewChart.update('none');
    } catch (err) {
    }
}

function destroyChartCleanly() {
    if (viewChart) {
        try {
            viewChart.destroy();
        } catch (e) {
        }
        viewChart = null;
    }

    // Очищаємо сам DOM-елемент канвасу, щоб скинути контекст рендерингу браузера
    const oldCanvas = document.getElementById('main-chart');
    if (oldCanvas) {
        const parent = oldCanvas.parentElement;
        if (parent) {
            // Створюємо абсолютно новий чистий елемент canvas
            const newCanvas = document.createElement('canvas');
            newCanvas.id = 'main-chart';

            // Замінюємо старий канвас на новий
            parent.replaceChild(newCanvas, oldCanvas);
        }
    }
}

function generateFrontReport(win, measures, values, startStr, endStr) {
    const doc = win.document;

    const fmtDate = isoStr => new Date(isoStr).toLocaleString('uk-UA');
    const titleTime = `${fmtDate(startStr)} — ${fmtDate(endStr)}`;

    const colors = ['#2A6496','#C0392B','#2E8B3A','#C07800','#8B2FC9','#1A8C8C','#E67E22','#2980B9'];

    const datasets = measures.map((m, i) => {
        const v = values.find(vv => vv.id === m.id);
        const color = colors[i % colors.length];
        return {
            label: v?.value_name ?? `#${m.id}`,
            data: (m.values || []).map(p => ({
                x: p.timestamp * 1000,
                y: (p.val === null || p.val === undefined || p.val < -1e+300) ? null : p.val
            })),
            borderColor: color,
            backgroundColor: color + '22',
            borderWidth: 2,
            tension: 0.2,
            pointRadius: 0,
            spanGaps: false
        };
    });

    doc.open();
    doc.write(`
<!DOCTYPE html>
<html lang="uk">
<head>
    <meta charset="UTF-8">
    <title>Звіт вимірів</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0"></script>
    <script src="https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0"></script>
    <style>
        body {
            font-family: 'JetBrains Mono', monospace;
            background: #f0f0f0;
            margin: 20px;
            display: flex;
            justify-content: center;
        }

        .a4-page {
            width: 297mm;
            height: 210mm;
            background: white;
            box-shadow: 0 0 20px rgba(0,0,0,0.25);
            border: 1px solid #aaa;
            overflow: hidden;
        }

        .content {
            padding: 12mm 15mm;
            height: 100%;
            display: flex;
            flex-direction: column;
        }

        .header {
            margin-bottom: 6mm;
            padding-bottom: 6mm;
            border-bottom: 1px solid #ddd;
            display: flex;
            justify-content: space-between;
            align-items: center;
        }

        .legend-container {
            margin-bottom: 8mm;
        }

        .legend-grid { display: flex; flex-wrap: wrap; gap: 8px; }
        .legend-badge {
            display: flex; align-items: center; gap: 6px;
            background: #f8f8f8; border: 1px solid #ddd;
            padding: 4px 10px; border-radius: 4px; font-size: 11.5px;
        }
        .legend-color { width: 14px; height: 14px; border-radius: 3px; border: 2px solid #333; }

        /* ФІКСОВАНИЙ РОЗМІР ГРАФІКА */
        .chart-container {
            width: 100%;
            height: 500px !important;     /* ← ЗМІНЮЙ ЦЕ ЗНАЧЕННЯ */
            position: relative;
        }

        .btn-print {
            padding: 8px 18px;
            background: #2A6496;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
        }

        @media print {
            body { margin:0; background:white; }
            .a4-page { box-shadow:none; border:none; width:100%; height:100%; }
            .btn-print { display:none !important; }
            .chart-container { height: 500px !important; }
        }
    </style>
</head>
<body>
    <div class="a4-page">
        <div class="content">
            <div class="header">
                <div>
                    <h1 style="margin:0 0 5px 0; font-size:24px;">Звіт вимірів</h1>
                    <p style="margin:0; color:#555;">${titleTime}</p>
                </div>
                <button onclick="window.print()" class="btn-print">🖨️ Друк / PDF</button>
            </div>

            <div class="legend-container">
                <div class="legend-grid" id="legend-grid"></div>
            </div>

            <div class="chart-container">
                <canvas id="reportChart"></canvas>
            </div>
        </div>
    </div>

    <script>
        const datasets = ${JSON.stringify(datasets)};
        const ctx = document.getElementById('reportChart').getContext('2d');

        setTimeout(() => {
            new Chart(ctx, {
                type: 'line',
                data: { datasets },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: false,
                    scales: {
                        x: {
                            type: 'time',
                            time: { unit: 'minute', stepSize: 10, displayFormats: { minute: 'HH:mm' } },
                            grid: { color: '#eee' },
                            ticks: { font: { size: 10 } }
                        },
                        y: {
                            grid: { color: '#eee' },
                            ticks: { font: { size: 10 }, stepSize: 5 }
                        }
                    }
                }
            });

            const grid = document.getElementById('legend-grid');
            datasets.forEach(d => {
                grid.innerHTML += \`
                    <div class="legend-badge">
                        <div class="legend-color" style="background:\${d.borderColor}"></div>
                        <strong>\${d.label}</strong>
                    </div>
                \`;
            });
        }, 400);
    </script>
</body>
</html>`);
    doc.close();
}