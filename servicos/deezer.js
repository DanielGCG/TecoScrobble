const axios = require('axios');
const { criarCacheTtl } = require('./cache');
const { criarLimitador, comRetry, normalizarChave, extrairAno } = require('./rateLimiter');

const TIMEOUT_MS = 8000;
const HASH_VAZIO = 'd41d8cd98f00b204e9800998ecf8427e';
const limitador = criarLimitador({ concorrencia: 5, maxPorJanela: 40, janelaMs: 5000 });
const cacheAlbum = criarCacheTtl(24 * 60 * 60 * 1000, 1000);
const cachePreview = criarCacheTtl(15 * 60 * 1000, 500);

const imagem = (obj, pref) => obj?.[`${pref}_medium`] || obj?.[`${pref}_big`] || obj?.[`${pref}_small`] || null;

const requisitar = (url, prioridade = 'normal') => comRetry(
    limitador,
    async (signal) => {
        const res = await axios.get(url, { timeout: TIMEOUT_MS, signal });
        const err = res.data?.error;
        if (err?.code === 4 || err?.code === 700) {
            limitador.pausarPor(2500);
            throw Object.assign(new Error(`Deezer cota (${err.code})`), { retryable: true });
        }
        return err?.code === 800 ? { data: {} } : res;
    },
    { prioridade, aoErro: (e, s) => { if (s === 429) limitador.pausarPor(3000); return e.retryable; } }
);

async function buscar(tipo, query, limite = 1, prioridade = 'normal') {
    const res = await requisitar(`https://api.deezer.com/search/${tipo}?q=${encodeURIComponent(query)}&limit=${limite}`, prioridade);
    return Array.isArray(res.data?.data) ? res.data.data : [];
}

async function obterDetalhesAlbum(albumId, prioridade = 'normal') {
    if (!albumId) return { genre: null, release_year: null };
    const hit = cacheAlbum.obter(albumId);
    if (hit !== undefined) return hit;
    const { data } = await requisitar(`https://api.deezer.com/album/${albumId}`, prioridade);
    const detalhes = {
        genre: data?.genres?.data?.[0]?.name?.trim()?.slice(0, 64) || null,
        release_year: extrairAno(data?.release_date)
    };
    cacheAlbum.definir(albumId, detalhes);
    return detalhes;
}

async function obterFotoArtista(nome) {
    const [artista] = await buscar('artist', nome, 1);
    const foto = imagem(artista, 'picture');
    return foto && !foto.includes(HASH_VAZIO) ? foto : null;
}

async function obterInfoAlbum(artista, titulo) {
    const [album] = await buscar('album', `artist:"${artista}" album:"${titulo}"`, 1);
    if (!album) return { cover_url: null, genre: null, release_year: null };
    const detalhes = await obterDetalhesAlbum(album.id);
    return { cover_url: imagem(album, 'cover'), ...detalhes };
}

async function obterInfoFaixa(artista, faixa, { prioridade = 'normal', incluirDetalhesAlbum = false } = {}) {
    const lista = await buscar('track', `artist:"${artista}" track:"${faixa}"`, 3, prioridade);
    if (!lista.length) return { preview_url: null, image_url: null, genre: null, release_year: null };
    const alvo = normalizarChave(artista);
    const item = lista.find(t => normalizarChave(t.artist?.name) === alvo) || lista[0];
    const detalhes = incluirDetalhesAlbum ? await obterDetalhesAlbum(item.album?.id, prioridade) : { genre: null, release_year: null };
    return { preview_url: item.preview || null, image_url: imagem(item.album, 'cover'), ...detalhes };
}

async function obterPreviewFaixa(artista, faixa) {
    if (!artista || !faixa) return null;
    const chave = `${artista.toLowerCase()}:::${faixa.toLowerCase()}`;
    const hit = cachePreview.obter(chave);
    if (hit !== undefined) return hit;
    try {
        const { preview_url } = await obterInfoFaixa(artista, faixa, { prioridade: 'alta' });
        cachePreview.definir(chave, preview_url);
        return preview_url;
    } catch {
        return null;
    }
}

async function anexarPreviews(faixas, campo = 'track') {
    await Promise.all(faixas.map(async (f) => { f.preview = await obterPreviewFaixa(f.artist, f[campo]); }));
    return faixas;
}

module.exports = {
    cancelarRequisicoesPendentes: limitador.cancelarPendentes,
    obterPreviewFaixa,
    anexarPreviews,
    obterFotoArtista,
    obterInfoAlbum,
    obterInfoFaixa
};
