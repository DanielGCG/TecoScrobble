const axios = require('axios');
const { sequelize } = require('../config/banco');
const { criarLimitador, comRetry, ehErroCancelamento, normalizarChave, extrairAno, extrairGenero } = require('./rateLimiter');

const URL_LB = 'https://api.listenbrainz.org';
const TIMEOUT_MS = 30000;
const TOKEN = process.env.LISTENBRAINZ_USER_TOKEN || '';
const HEADERS = { 'User-Agent': 'BotecoScrobble/2.2 (https://boteco.net.br)', ...(TOKEN && { Authorization: `Token ${TOKEN}` }) };
const limitador = criarLimitador({ concorrencia: 1, intervaloMinMs: 1000 });

const requisitar = (method, endpoint, { params, data, prioridade = 'normal' } = {}) => comRetry(
    limitador,
    async (signal) => {
        const res = await axios({ method, url: `${URL_LB}${endpoint}`, params, data, headers: HEADERS, timeout: TIMEOUT_MS, signal });
        const rest = parseInt(res.headers?.['x-ratelimit-remaining'], 10);
        const reset = parseFloat(res.headers?.['x-ratelimit-reset-in']);
        if (!isNaN(rest) && rest <= 1 && reset > 0) limitador.pausarPor(Math.ceil(reset * 1000) + 150);
        return res;
    },
    {
        prioridade,
        atrasoBaseMs: 2000,
        aoErro: (e, s) => {
            if (s !== 429) return false;
            const reset = parseFloat(e.response?.headers?.['x-ratelimit-reset-in']);
            limitador.pausarPor(reset > 0 ? Math.ceil(reset * 1000) + 250 : 5000);
            return true;
        }
    }
);

async function buscarListens(usuario, { count = 1000, minTs = null, maxTs = null } = {}) {
    const params = { count, ...(minTs ? { min_ts: minTs } : maxTs ? { max_ts: maxTs } : {}) };
    const payload = (await requisitar('GET', `/1/user/${encodeURIComponent(usuario)}/listens`, { params, prioridade: 'alta' })).data?.payload || {};
    return {
        listens: Array.isArray(payload.listens) ? payload.listens : [],
        oldestListenTs: payload.oldest_listen_ts ? parseInt(payload.oldest_listen_ts, 10) : null,
        latestListenTs: payload.latest_listen_ts ? parseInt(payload.latest_listen_ts, 10) : null
    };
}

const buscarMetadadosGravacoes = async (mbids) =>
    mbids?.length ? ((await requisitar('POST', '/1/metadata/recording/', { data: { recording_mbids: mbids, inc: 'artist tag release' } })).data || {}) : {};

const buscarMetadadosArtistas = async (mbids) => {
    if (!mbids?.length) return [];
    const { data } = await requisitar('GET', '/1/metadata/artist/', { params: { artist_mbids: mbids.join(','), inc: 'tag' } });
    return Array.isArray(data) ? data : [];
};

const extrairAnoLancamento = (info) => extrairAno(info?.release?.year ?? info?.release?.date);

async function ingerirListens(usuario, listens) {
    const registros = (listens || []).filter(l => l?.listened_at).map(l => interpretarListen(usuario, l));
    if (!registros.length) return { inserted: 0, total: 0 };

    const { mapaArtistas, idsArtistas } = await sincronizarArtistas(registros);
    if (!idsArtistas.length) return { inserted: 0, total: registros.length };

    const mapaAlbuns = await sincronizarAlbuns(registros, mapaArtistas, idsArtistas);
    const mapaFaixas = await sincronizarFaixas(registros, mapaArtistas, mapaAlbuns, idsArtistas);
    const unicos = new Map();
    for (const r of registros) {
        const trackId = mapaFaixas.get(r.chaveFaixa);
        if (trackId) unicos.set(r.uts, [r.uts, r.user, trackId, r.date_str]);
    }
    const valores = Array.from(unicos.values());
    if (valores.length) await sequelize.query('INSERT IGNORE INTO sb_scrobbles (uts, user, trackId, date_str) VALUES ?', { replacements: [valores] });
    return { inserted: valores.length, total: registros.length };
}

async function sincronizarArtistas(registros) {
    const mapa = new Map();
    for (const r of registros) {
        if (!mapa.get(r.chaveArtista)?.mbid) mapa.set(r.chaveArtista, { name: r.artistName, mbid: r.artistMbid });
    }
    const lista = Array.from(mapa.values());
    await sequelize.query(
        'INSERT INTO sb_artists (name, mbid) VALUES ? ON DUPLICATE KEY UPDATE mbid = COALESCE(mbid, VALUES(mbid))',
        { replacements: [lista.map(a => [a.name, a.mbid])] }
    );
    const [banco] = await sequelize.query('SELECT id, name, genre FROM sb_artists WHERE name IN (?)', { replacements: [lista.map(a => a.name)] });
    return { mapaArtistas: new Map(banco.map(a => [normalizarChave(a.name), a])), idsArtistas: banco.map(a => a.id) };
}

async function sincronizarAlbuns(registros, mapaArtistas, idsArtistas) {
    const mapa = new Map();
    for (const r of registros) {
        const a = mapaArtistas.get(r.chaveArtista);
        if (!a || !r.chaveAlbum) continue;
        const chave = `${a.id}:::${r.chaveAlbum}`;
        if (!mapa.get(chave)?.[2]) {
            mapa.set(chave, [a.id, r.albumName, r.releaseMbid, r.releaseGroupMbid, r.caaId, r.caaReleaseMbid]);
        }
    }
    if (!mapa.size) return new Map();
    const lista = Array.from(mapa.values());
    await sequelize.query(`
        INSERT INTO sb_albums (artistId, title, release_mbid, release_group_mbid, caa_id, caa_release_mbid) VALUES ?
        ON DUPLICATE KEY UPDATE
            release_mbid = COALESCE(release_mbid, VALUES(release_mbid)),
            release_group_mbid = COALESCE(release_group_mbid, VALUES(release_group_mbid)),
            caa_id = COALESCE(caa_id, VALUES(caa_id)),
            caa_release_mbid = COALESCE(caa_release_mbid, VALUES(caa_release_mbid))
    `, { replacements: [lista] });
    const [banco] = await sequelize.query(
        'SELECT id, artistId, title, cover_url, release_year, genre FROM sb_albums WHERE artistId IN (?) AND title IN (?)',
        { replacements: [idsArtistas, lista.map(l => l[1])] }
    );
    return new Map(banco.map(al => [`${al.artistId}:::${normalizarChave(al.title)}`, al]));
}

async function sincronizarFaixas(registros, mapaArtistas, mapaAlbuns, idsArtistas) {
    const mapa = new Map();
    for (const r of registros) {
        const a = mapaArtistas.get(r.chaveArtista);
        if (!a) continue;
        const al = r.chaveAlbum ? mapaAlbuns.get(`${a.id}:::${r.chaveAlbum}`) : null;
        if (!mapa.get(r.chaveFaixa)?.recordingMbid) {
            mapa.set(r.chaveFaixa, {
                recordingMbid: r.recordingMbid,
                row: [a.id, al?.id || null, a.name, r.trackName, r.albumName, r.recordingMbid, r.recordingMsid, r.durationMs, al?.release_year || null, al?.genre || a.genre || null, al?.cover_url || null]
            });
        }
    }
    const rows = Array.from(mapa.values()).map(v => v.row);
    await sequelize.query(`
        INSERT INTO sb_tracks (artistId, albumId, artist, track, album, recording_mbid, recording_msid, duration_ms, release_year, genre, image_url) VALUES ?
        ON DUPLICATE KEY UPDATE
            albumId = COALESCE(albumId, VALUES(albumId)), album = COALESCE(album, VALUES(album)),
            recording_mbid = COALESCE(recording_mbid, VALUES(recording_mbid)), recording_msid = COALESCE(recording_msid, VALUES(recording_msid)),
            duration_ms = COALESCE(duration_ms, VALUES(duration_ms)), release_year = COALESCE(release_year, VALUES(release_year)),
            genre = COALESCE(genre, VALUES(genre)), image_url = COALESCE(image_url, VALUES(image_url))
    `, { replacements: [rows] });
    const [banco] = await sequelize.query(
        'SELECT id, artist, track FROM sb_tracks WHERE artistId IN (?) AND track IN (?)',
        { replacements: [idsArtistas, rows.map(r => r[3])] }
    );
    return new Map(banco.map(t => [`${normalizarChave(t.artist, 100)}:::${normalizarChave(t.track, 100)}`, t.id]));
}

function interpretarListen(user, l) {
    const uts = parseInt(l.listened_at, 10);
    const m = l.track_metadata || {};
    const mb = m.mbid_mapping || {};
    const add = m.additional_info || {};
    const artistName = (m.artist_name || 'Desconhecido').trim().slice(0, 255);
    const trackName = (m.track_name || 'Desconhecida').trim().slice(0, 255);
    const albumName = (m.release_name || '').trim().slice(0, 255) || null;
    return {
        uts, user, date_str: new Date(uts * 1000).toISOString().split('T')[0],
        artistName, chaveArtista: normalizarChave(artistName),
        trackName, chaveFaixa: `${normalizarChave(artistName, 100)}:::${normalizarChave(trackName, 100)}`,
        albumName, chaveAlbum: albumName ? normalizarChave(albumName) : null,
        artistMbid: mb.artist_mbids?.[0] || add.artist_mbids?.[0] || null,
        recordingMbid: mb.recording_mbid || add.recording_mbid || null,
        recordingMsid: l.recording_msid || null,
        releaseMbid: mb.release_mbid || add.release_mbid || null,
        releaseGroupMbid: mb.release_group_mbid || null,
        caaId: mb.caa_id ? parseInt(mb.caa_id, 10) : null,
        caaReleaseMbid: mb.caa_release_mbid || null,
        durationMs: add.duration_ms ? parseInt(add.duration_ms, 10) : null
    };
}

module.exports = {
    cancelarRequisicoesPendentes: limitador.cancelarPendentes,
    ehErroCancelamento,
    buscarListens,
    ingerirListens,
    buscarMetadadosGravacoes,
    buscarMetadadosArtistas,
    extrairGeneroPrincipal: extrairGenero,
    extrairAnoLancamento
};
