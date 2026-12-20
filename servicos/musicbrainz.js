const axios = require('axios');
const { criarLimitador, comRetry, normalizarChave, extrairAno, extrairGenero } = require('./rateLimiter');

const URL_MB = 'https://musicbrainz.org/ws/2';
const HEADERS = { 'User-Agent': 'BotecoScrobble/2.2 (https://boteco.net.br)', Accept: 'application/json' };
const CODIGOS_IGNORADOS = new Set(['XW', 'XE', 'XC', 'XG', 'XX', 'ZZ']);
const regiao = new Intl.DisplayNames(['en'], { type: 'region' });
const limitador = criarLimitador({ concorrencia: 1, intervaloMinMs: 1100 });

const requisitar = (endpoint, params) => comRetry(
    limitador,
    (signal) => axios.get(`${URL_MB}${endpoint}`, { params, headers: HEADERS, timeout: 15000, signal }),
    { aoErro: (_, s) => { if (s === 429 || s === 503) limitador.pausarPor(5000); return s === 503; } }
);

function resolverPais(artista) {
    const cod = String(artista?.country || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(cod) && !CODIGOS_IGNORADOS.has(cod)) {
        const nome = regiao.of(cod);
        if (nome && nome !== cod) return nome.slice(0, 128);
    }
    return artista?.area?.name ? String(artista.area.name).trim().slice(0, 128) : null;
}

async function buscarDadosArtista(nomeArtista, mbid = null) {
    let artista = null;
    if (mbid) {
        try {
            artista = (await requisitar(`/artist/${encodeURIComponent(mbid)}`, { fmt: 'json', inc: 'tags' })).data;
        } catch (e) {
            if (e.response?.status !== 404) throw e;
        }
    }

    if (!artista) {
        const termo = String(nomeArtista || '').replace(/["\\]/g, ' ').trim();
        if (!termo) return null;
        const lista = (await requisitar('/artist', { query: `artist:"${termo}"`, fmt: 'json', limit: 3 })).data?.artists || [];
        const alvo = normalizarChave(termo);
        artista = lista.find(a => normalizarChave(a.name) === alvo) || ((lista[0]?.score || 0) >= 85 ? lista[0] : null);
    }

    if (!artista) return null;
    return {
        mbid: artista.id || null,
        area: resolverPais(artista),
        type: artista.type || null,
        begin_year: extrairAno(artista['life-span']?.begin),
        genre: extrairGenero(artista.tags)
    };
}

module.exports = { cancelarRequisicoesPendentes: limitador.cancelarPendentes, buscarDadosArtista };
