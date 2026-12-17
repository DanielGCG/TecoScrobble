import { hexParaRgba, formatarRotuloIntervalo } from '../util/formatacao.js';

const PALETA_GENEROS = [
    '#2f5d8c', '#c45a3d', '#4d8b55', '#d49a2a', '#7b5299',
    '#2a8c8c', '#c74b7a', '#7a8c2a', '#b86f2c', '#4669a3'
];

const CORES_ESPECIAIS = {
    'Outros': '#8e9499',
    'Sem gênero': '#bdb7a6'
};

const instanciasGraficos = { generos: null, horario: null, evolucao: null };

// Interface pública

export function construirMapaCoresGeneros(generos) {
    const mapa = new Map();
    let indiceCor = 0;

    for (const genero of generos) {
        if (mapa.has(genero)) continue;
        if (CORES_ESPECIAIS[genero]) {
            mapa.set(genero, CORES_ESPECIAIS[genero]);
        } else {
            mapa.set(genero, PALETA_GENEROS[indiceCor % PALETA_GENEROS.length]);
            indiceCor += 1;
        }
    }
    return mapa;
}

export function renderizarGraficoGeneros(topTags, totalScrobbles, mapaCores) {
    destruirGrafico('generos');
    if (!topTags.length || totalScrobbles === 0) return;

    const itens = topTags.slice(0, 10);
    let somaDestaque = 0;
    for (const item of itens) somaDestaque += item[1];

    const qtdOutros = Math.max(0, totalScrobbles - somaDestaque);
    if (qtdOutros > 0) itens.push(['Outros', qtdOutros]);

    const rotulos = itens.map(item => item[0]);
    const valores = itens.map(item => item[1]);

    montarGrafico('generos', 'genresChart', {
        type: 'doughnut',
        data: {
            labels: rotulos,
            datasets: [{
                data: valores,
                backgroundColor: rotulos.map(g => mapaCores.get(g) || '#8e9499'),
                borderColor: '#ffffff',
                borderWidth: 2,
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '50%',
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: {
                        boxWidth: 10,
                        padding: 6,
                        font: { size: 11 },
                        generateLabels(chart) {
                            const labels = chart.data.labels;
                            const dataset = chart.data.datasets[0];
                            return labels.map((label, i) => {
                                const val = dataset.data[i];
                                const pct = totalScrobbles > 0 ? ((val / totalScrobbles) * 100).toFixed(1) : '0.0';
                                return {
                                    text: `${label} (${pct}%)`,
                                    fillStyle: dataset.backgroundColor[i],
                                    strokeStyle: '#ffffff',
                                    lineWidth: 1,
                                    hidden: !chart.getDataVisibility(i),
                                    index: i
                                };
                            });
                        }
                    }
                },
                tooltip: {
                    callbacks: {
                        label: (ctx) => ` ${ctx.label}: ${formatarContagemPercentual(ctx.parsed, totalScrobbles)}`
                    }
                }
            }
        }
    });
}

export function renderizarGraficoHorario(atividadeHoraria) {
    destruirGrafico('horario');

    const valores = Array.isArray(atividadeHoraria) && atividadeHoraria.length === 24
        ? atividadeHoraria
        : new Array(24).fill(0);

    let total = 0;
    for (const v of valores) total += v;
    if (total === 0) return;

    montarGrafico('horario', 'hourlyChart', {
        type: 'polarArea',
        data: {
            labels: valores.map((_, h) => `${String(h).padStart(2, '0')}h`),
            datasets: [{
                data: valores,
                backgroundColor: valores.map((_, h) => hexParaRgba(obterCorHora(h), 0.78)),
                borderColor: valores.map((_, h) => obterCorHora(h)),
                borderWidth: 1
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            startAngle: -0.5 * Math.PI,
            scales: {
                r: {
                    beginAtZero: true,
                    ticks: { display: false },
                    grid: { color: '#dcdcdc' },
                    angleLines: { display: true, color: '#e6e6e6' },
                    pointLabels: {
                        display: true,
                        centerPointLabels: true,
                        font: { size: 10 },
                        callback: (label, idx) => (idx % 3 === 0 ? label : '')
                    }
                }
            },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        title(items) {
                            const h = items[0].dataIndex;
                            return `${String(h).padStart(2, '0')}h–${String((h + 1) % 24).padStart(2, '0')}h`;
                        },
                        label: (ctx) => ` ${formatarContagemPercentual(ctx.parsed.r ?? 0, total)}`
                    }
                }
            }
        }
    });
}

export function renderizarGraficoEvolucao(evolucao, mapaCores) {
    destruirGrafico('evolucao');
    if (!evolucao || !evolucao.buckets || evolucao.buckets.length === 0) return;

    const totais = evolucao.totals || [];
    const mostrarPontos = evolucao.buckets.length <= 24;

    montarGrafico('evolucao', 'genreTimelineChart', {
        type: 'line',
        data: {
            labels: evolucao.buckets.map(b => formatarRotuloIntervalo(b, evolucao.granularity)),
            datasets: evolucao.series.map(s => {
                const corBase = mapaCores.get(s.genre) || '#8e9499';
                return {
                    label: s.genre,
                    data: s.data,
                    backgroundColor: hexParaRgba(corBase, 0.72),
                    borderColor: corBase,
                    borderWidth: 1.5,
                    fill: true,
                    tension: 0.38,
                    pointRadius: mostrarPontos ? 2 : 0,
                    pointHoverRadius: 4,
                    stack: 'genres'
                };
            })
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10, font: { size: 11 } }
                },
                y: {
                    stacked: true,
                    beginAtZero: true,
                    grid: { color: '#dcdcdc' },
                    ticks: { font: { size: 11 } }
                }
            },
            plugins: {
                legend: {
                    position: 'bottom',
                    labels: { boxWidth: 10, padding: 6, font: { size: 11 } }
                },
                tooltip: {
                    callbacks: {
                        label(ctx) {
                            const qtd = ctx.parsed.y ?? 0;
                            if (qtd === 0) return null;
                            return ` ${ctx.dataset.label}: ${formatarContagemPercentual(qtd, totais[ctx.dataIndex] || 0)}`;
                        },
                        footer(items) {
                            if (!items.length) return '';
                            const total = totais[items[0].dataIndex] || 0;
                            return `Total no intervalo: ${total.toLocaleString('pt-BR')} scrobbles`;
                        }
                    }
                }
            }
        }
    });
}

export function destruirGraficos() {
    Object.keys(instanciasGraficos).forEach(destruirGrafico);
}

// Helpers internos

function destruirGrafico(chave) {
    if (instanciasGraficos[chave]) {
        instanciasGraficos[chave].destroy();
        instanciasGraficos[chave] = null;
    }
}

function montarGrafico(chave, idCanvas, configuracao) {
    destruirGrafico(chave);
    const ctx = document.getElementById(idCanvas).getContext('2d');
    instanciasGraficos[chave] = new Chart(ctx, configuracao);
}

function formatarContagemPercentual(valor, total) {
    const pct = total > 0 ? ((valor / total) * 100).toFixed(1) : '0.0';
    return `${valor.toLocaleString('pt-BR')} (${pct}%)`;
}

function obterCorHora(hora) {
    if (hora < 6) return '#2f4b7c';
    if (hora < 12) return '#d49a2a';
    if (hora < 18) return '#4d8b55';
    return '#7b5299';
}
