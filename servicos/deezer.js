const axios = require('axios');
const { criarCacheTtl } = require('./cache');

const DEEZER_TIMEOUT_MS = 8000;
const HASH_ARTISTA_VAZIO = 'd41d8cd98f00b204e9800998ecf8427e';

const cacheGeneroAlbum = criarCacheTtl(24 * 60 * 60 * 1000, 500);
const cachePreview = criarCacheTtl(15 * 60 * 1000, 500);

// Interface pública

async function obterPreviewFaixa(artista, faixa) {
    if (!artista || !faixa) return null;
    const chave = `${artista.toLowerCase()}:::${faixa.toLowerCase()}`;
    const emCache = cachePreview.obter(chave);
    if (emCache !== undefined) return emCache;

    const info = await obterInfoFaixa(artista, faixa);
    const preview = info.preview_url || null;
    cachePreview.definir(chave, preview);
    return preview;
}

async function anexarPreviews(faixas, campoNome = 'track') {
    await Promise.all(
        faixas.map(async (item) => {
            item.preview = await obterPreviewFaixa(item.artist, item[campoNome]);
        })
    );
    return faixas;
}

async function obterFotoArtista(nomeArtista) {
    try {
        const resultados = await buscarNoDeezer('artist', nomeArtista, null, 1);
        const artista = resultados[0];
        if (!artista) return null;
        const foto = artista.picture_medium || artista.picture_big || artista.picture_small || null;
        return foto && !foto.includes(HASH_ARTISTA_VAZIO) ? foto : null;
    } catch (erro) {
        console.error(`[Deezer] Erro ao buscar foto do artista ${nomeArtista}:`, erro.message);
        return null;
    }
}

async function obterInfoAlbum(nomeArtista, tituloAlbum) {
    try {
        const resultados = await buscarNoDeezer(
            'album',
            `artist:"${nomeArtista}" album:"${tituloAlbum}"`,
            `${nomeArtista} ${tituloAlbum}`,
            1
        );
        const album = resultados[0];
        if (!album) return { cover_url: null, album_id: null, genre: null };

        const cover_url = album.cover_medium || album.cover_big || album.cover_small || null;
        const genre = album.id ? await obterGeneroAlbum(album.id) : null;
        return { cover_url, album_id: album.id || null, genre };
    } catch (erro) {
        console.error(`[Deezer] Erro ao buscar álbum ${tituloAlbum}:`, erro.message);
        return { cover_url: null, album_id: null, genre: null };
    }
}

async function obterInfoFaixa(nomeArtista, nomeFaixa) {
    try {
        const resultados = await buscarNoDeezer(
            'track',
            `artist:"${nomeArtista}" track:"${nomeFaixa}"`,
            `${nomeArtista} ${nomeFaixa}`,
            3
        );
        if (resultados.length === 0) return { preview_url: null, image_url: null, album_id: null };

        const faixa = resultados.find(t => t.artist.name.toLowerCase() === nomeArtista.toLowerCase()) || resultados[0];
        const capa = faixa.album
            ? (faixa.album.cover_medium || faixa.album.cover_big || faixa.album.cover_small)
            : null;
        return {
            preview_url: faixa.preview || null,
            image_url: capa,
            album_id: faixa.album?.id || null
        };
    } catch (erro) {
        console.error(`[Deezer] Erro ao buscar faixa ${nomeFaixa} de ${nomeArtista}:`, erro.message);
        return { preview_url: null, image_url: null, album_id: null };
    }
}

async function obterGeneroAlbum(albumId) {
    if (!albumId) return null;
    const emCache = cacheGeneroAlbum.obter(albumId);
    if (emCache !== undefined) return emCache;

    try {
        const res = await axios.get(`https://api.deezer.com/album/${albumId}`, { timeout: DEEZER_TIMEOUT_MS });
        const genero = res.data?.genres?.data?.[0]?.name?.trim()?.slice(0, 64) || null;
        cacheGeneroAlbum.definir(albumId, genero);
        return genero;
    } catch (erro) {
        return null;
    }
}

// Helper interno

async function buscarNoDeezer(tipo, consultaExata, consultaAmpla, limite = 1) {
    let res = await axios.get(
        `https://api.deezer.com/search/${tipo}?q=${encodeURIComponent(consultaExata)}&limit=${limite}`,
        { timeout: DEEZER_TIMEOUT_MS }
    );
    if (!res.data?.data?.length && consultaAmpla) {
        res = await axios.get(
            `https://api.deezer.com/search/${tipo}?q=${encodeURIComponent(consultaAmpla)}&limit=${limite}`,
            { timeout: DEEZER_TIMEOUT_MS }
        );
    }
    return res.data?.data || [];
}

module.exports = {
    obterPreviewFaixa,
    anexarPreviews,
    obterFotoArtista,
    obterInfoAlbum,
    obterInfoFaixa,
    obterGeneroAlbum
};
