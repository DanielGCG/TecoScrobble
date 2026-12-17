const URL_ATLAS_MUNDO = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json';
const LARGURA_VIEWBOX = 960;
const ALTURA_VIEWBOX = 480;

// Aliases MusicBrainz -> world-atlas
const ALIASES_PAISES = {
    'united states': 'united states of america',
    'england': 'united kingdom',
    'scotland': 'united kingdom',
    'wales': 'united kingdom',
    'northern ireland': 'united kingdom',
    'czech republic': 'czechia',
    'russian federation': 'russia',
    'republic of korea': 'south korea',
    'bosnia and herzegovina': 'bosnia and herz.',
    'dominican republic': 'dominican rep.',
    'democratic republic of the congo': 'dem. rep. congo',
    'republic of the congo': 'congo',
    'central african republic': 'central african rep.',
    'south sudan': 's. sudan',
    'north macedonia': 'macedonia',
    'ivory coast': "côte d'ivoire"
};

let promessaGeometria = null;

// Interface pública

export async function renderizarMapaMundi(atividadePorPais) {
    destruirMapaMundi();
    const palco = document.getElementById('worldMapChart');
    if (!palco || typeof d3 === 'undefined' || typeof topojson === 'undefined') return;

    const totais = new Map();
    let totalGeral = 0;
    let maiorValor = 1;

    for (const item of atividadePorPais || []) {
        if (!item.country || !item.playcount) continue;
        const chave = normalizarPais(item.country);
        const novoValor = (totais.get(chave) || 0) + item.playcount;
        totais.set(chave, novoValor);
        totalGeral += item.playcount;
        if (novoValor > maiorValor) maiorValor = novoValor;
    }
    if (totalGeral === 0) return;

    const features = await obterGeometriaMundo().catch(() => null);
    if (!features) return;

    const escalaCor = d3.scalePow().exponent(0.45).domain([0, maiorValor]).range([0.15, 0.9]);
    const projecao = d3.geoNaturalEarth1().fitExtent(
        [[12, 12], [LARGURA_VIEWBOX - 12, ALTURA_VIEWBOX - 12]],
        { type: 'FeatureCollection', features }
    );

    const tooltip = document.createElement('div');
    tooltip.className = 'map-tooltip';
    palco.appendChild(tooltip);

    const svg = d3.select(palco)
        .append('svg')
        .attr('viewBox', `0 0 ${LARGURA_VIEWBOX} ${ALTURA_VIEWBOX}`);

    const grupo = svg.append('g');

    grupo.selectAll('path')
        .data(features)
        .join('path')
        .attr('class', 'map-country')
        .attr('d', d3.geoPath(projecao))
        .attr('fill', d => {
            const val = totais.get(normalizarPais(d.properties?.name)) || 0;
            return val > 0 ? d3.interpolateGreens(escalaCor(val)) : '#e7eadf';
        })
        .on('mouseenter', (_, d) => {
            const nome = d.properties?.name || '';
            const val = totais.get(normalizarPais(nome)) || 0;
            tooltip.textContent = val > 0
                ? `${nome}: ${val.toLocaleString('pt-BR')} (${((val / totalGeral) * 100).toFixed(1)}%)`
                : `${nome}: 0`;
            tooltip.style.display = 'block';
        })
        .on('mousemove', (evento) => {
            const rect = palco.getBoundingClientRect();
            tooltip.style.left = `${Math.min(evento.clientX - rect.left + 12, rect.width - tooltip.offsetWidth - 8)}px`;
            tooltip.style.top = `${Math.max(8, evento.clientY - rect.top - 28)}px`;
        })
        .on('mouseleave', () => { tooltip.style.display = 'none'; });

    const zoom = d3.zoom()
        .scaleExtent([1, 8])
        .translateExtent([[0, 0], [LARGURA_VIEWBOX, ALTURA_VIEWBOX]])
        .on('zoom', (evento) => {
            grupo.attr('transform', evento.transform);
            grupo.selectAll('path').style('stroke-width', `${0.6 / evento.transform.k}px`);
        });

    svg.call(zoom);
    vincularControlesZoom(svg, zoom);
}

export function destruirMapaMundi() {
    const palco = document.getElementById('worldMapChart');
    if (palco) palco.innerHTML = '';
}

// Helpers internos

function obterGeometriaMundo() {
    if (!promessaGeometria) {
        promessaGeometria = fetch(URL_ATLAS_MUNDO)
            .then(res => res.json())
            .then(topo => topojson.feature(topo, topo.objects.countries).features
                .filter(f => f.id !== '010' && f.properties?.name !== 'Antarctica'))
            .catch(erro => {
                promessaGeometria = null;
                throw erro;
            });
    }
    return promessaGeometria;
}

function normalizarPais(nome) {
    const chave = String(nome || '').trim().toLowerCase();
    return ALIASES_PAISES[chave] || chave;
}

function vincularControlesZoom(svg, zoom) {
    document.getElementById('btnMapZoomIn').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1.5);
    document.getElementById('btnMapZoomOut').onclick = () => svg.transition().duration(200).call(zoom.scaleBy, 1 / 1.5);
    document.getElementById('btnMapReset').onclick = () => svg.transition().duration(250).call(zoom.transform, d3.zoomIdentity);
}
