const axios = require('axios');
const { sequelize } = require('../config/banco');

const URL_BASE = 'https://api.listenbrainz.org';
const TOKEN_USUARIO = process.env.LISTENBRAINZ_USER_TOKEN || '';
const INTERVALO_MINIMO_MS = parseInt(process.env.LISTENBRAINZ_MIN_INTERVAL_MS || '1000', 10);
const TIMEOUT_MS = parseInt(process.env.LISTENBRAINZ_TIMEOUT_MS || '30000', 10);

let filaRequisicoes = Promise.resolve();
let proximaRequisicaoEm = 0;

// Interface pública

async function buscarListens(usuario, { count = 200, minTs = null, maxTs = null } = {}) {
    const params = { count };
    if (minTs) params.min_ts = minTs;
    else if (maxTs) params.max_ts = maxTs;

    const res = await requisitar('GET', `/1/user/${encodeURIComponent(usuario)}/listens`, { params });
    const payload = res.data?.payload || {};

    return {
        listens: Array.isArray(payload.listens) ? payload.listens : [],
        oldestListenTs: payload.oldest_listen_ts ? parseInt(payload.oldest_listen_ts, 10) : null,
        latestListenTs: payload.latest_listen_ts ? parseInt(payload.latest_listen_ts, 10) : null
    };
}

async function ingerirListens(usuario, listens) {
    const registros = (listens || []).filter(l => l?.listened_at).map(l => interpretarListen(usuario, l));
    if (registros.length === 0) return { inserted: 0, total: 0 };

    const { mapaArtistas, idsArtistas } = await sincronizarArtistas(registros);
    if (idsArtistas.length === 0) return { inserted: 0, total: registros.length };

    const mapaAlbuns = await sincronizarAlbuns(registros, mapaArtistas, idsArtistas);
    const mapaFaixas = await sincronizarFaixas(registros, mapaArtistas, mapaAlbuns, idsArtistas);
    const inseridos = await inserirScrobbles(registros, mapaFaixas);

    return { inserted: inseridos, total: registros.length };
}

async function buscarMetadadosGravacoes(recordingMbids) {
    if (!recordingMbids?.length) return {};
    const res = await requisitar('POST', '/1/metadata/recording/', {
        data: { recording_mbids: recordingMbids, inc: 'artist tag release' }
    });
    return res.data || {};
}

async function buscarMetadadosArtistas(artistMbids) {
    if (!artistMbids?.length) return [];
    const res = await requisitar('GET', '/1/metadata/artist/', {
        params: { artist_mbids: artistMbids.join(','), inc: 'tag' }
    });
    return Array.isArray(res.data) ? res.data : [];
}

function extrairGeneroPrincipal(tags) {
    if (!Array.isArray(tags) || tags.length === 0) return null;
    const ordenadas = tags
        .filter(t => t && (typeof t === 'string' || t.tag || t.name))
        .sort((a, b) => (b?.count || 0) - (a?.count || 0));
    if (ordenadas.length === 0) return null;

    const escolhido = ordenadas.find(t => typeof t === 'object' && t.genre_mbid) || ordenadas[0];
    const texto = typeof escolhido === 'string' ? escolhido : (escolhido.tag || escolhido.name);
    return texto ? texto.trim().slice(0, 64) : null;
}

function montarUrlCapaCaa(caaReleaseMbid, caaId, tamanho = 250) {
    if (!caaReleaseMbid || !caaId) return null;
    return `https://coverartarchive.org/release/${caaReleaseMbid}/${caaId}-${tamanho}.jpg`;
}

// Etapas de ingestão em lote

async function sincronizarArtistas(registros) {
    const candidatos = new Map();
    for (const r of registros) {
        const anterior = candidatos.get(r.chaveArtista);
        if (!anterior || (!anterior.mbid && r.artistMbid)) {
            candidatos.set(r.chaveArtista, { name: r.artistName, mbid: r.artistMbid });
        }
    }

    const lista = Array.from(candidatos.values());
    await sequelize.query(`
        INSERT INTO sb_artists (name, mbid) VALUES ?
        ON DUPLICATE KEY UPDATE mbid = COALESCE(mbid, VALUES(mbid))
    `, { replacements: [lista.map(a => [a.name, a.mbid])] });

    const [artistasBanco] = await sequelize.query(
        'SELECT id, name, genre FROM sb_artists WHERE name IN (?)',
        { replacements: [lista.map(a => a.name)] }
    );

    const mapaArtistas = new Map(artistasBanco.map(a => [normalizarChave(a.name, 191), a]));
    const idsArtistas = artistasBanco.map(a => a.id);
    return { mapaArtistas, idsArtistas };
}

async function sincronizarAlbuns(registros, mapaArtistas, idsArtistas) {
    const candidatos = new Map();
    for (const r of registros) {
        const artista = mapaArtistas.get(r.chaveArtista);
        if (!artista || !r.chaveAlbum) continue;

        const chave = `${artista.id}:::${r.chaveAlbum}`;
        const anterior = candidatos.get(chave);
        if (!anterior || (!anterior.caaId && r.caaId) || (!anterior.releaseMbid && r.releaseMbid)) {
            candidatos.set(chave, {
                artistId: artista.id,
                title: r.albumName,
                releaseMbid: r.releaseMbid,
                releaseGroupMbid: r.releaseGroupMbid,
                caaId: r.caaId,
                caaReleaseMbid: r.caaReleaseMbid
            });
        }
    }

    const mapaAlbuns = new Map();
    if (candidatos.size === 0) return mapaAlbuns;

    const lista = Array.from(candidatos.values());
    await sequelize.query(`
        INSERT INTO sb_albums (artistId, title, release_mbid, release_group_mbid, caa_id, caa_release_mbid) VALUES ?
        ON DUPLICATE KEY UPDATE
            release_mbid = COALESCE(release_mbid, VALUES(release_mbid)),
            release_group_mbid = COALESCE(release_group_mbid, VALUES(release_group_mbid)),
            caa_id = COALESCE(caa_id, VALUES(caa_id)),
            caa_release_mbid = COALESCE(caa_release_mbid, VALUES(caa_release_mbid))
    `, {
        replacements: [lista.map(al => [
            al.artistId, al.title, al.releaseMbid, al.releaseGroupMbid, al.caaId, al.caaReleaseMbid
        ])]
    });

    const [albunsBanco] = await sequelize.query(
        'SELECT id, artistId, title, cover_url FROM sb_albums WHERE artistId IN (?) AND title IN (?)',
        { replacements: [idsArtistas, lista.map(al => al.title)] }
    );

    for (const al of albunsBanco) {
        mapaAlbuns.set(`${al.artistId}:::${normalizarChave(al.title, 191)}`, al);
    }
    return mapaAlbuns;
}

async function sincronizarFaixas(registros, mapaArtistas, mapaAlbuns, idsArtistas) {
    const candidatos = new Map();
    for (const r of registros) {
        const artista = mapaArtistas.get(r.chaveArtista);
        if (!artista) continue;

        const album = r.chaveAlbum ? mapaAlbuns.get(`${artista.id}:::${r.chaveAlbum}`) : null;
        const anterior = candidatos.get(r.chaveFaixa);
        if (!anterior || (!anterior.recordingMbid && r.recordingMbid) || (!anterior.albumId && album?.id)) {
            candidatos.set(r.chaveFaixa, {
                artistId: artista.id,
                albumId: album?.id || null,
                artist: artista.name,
                track: r.trackName,
                album: r.albumName,
                recordingMbid: r.recordingMbid,
                recordingMsid: r.recordingMsid,
                durationMs: r.durationMs,
                genre: artista.genre || null,
                imageUrl: album?.cover_url || null
            });
        }
    }

    const lista = Array.from(candidatos.values());
    await sequelize.query(`
        INSERT INTO sb_tracks (artistId, albumId, artist, track, album, recording_mbid, recording_msid, duration_ms, genre, image_url) VALUES ?
        ON DUPLICATE KEY UPDATE
            albumId = COALESCE(albumId, VALUES(albumId)),
            album = COALESCE(album, VALUES(album)),
            recording_mbid = COALESCE(recording_mbid, VALUES(recording_mbid)),
            recording_msid = COALESCE(recording_msid, VALUES(recording_msid)),
            duration_ms = COALESCE(duration_ms, VALUES(duration_ms)),
            genre = COALESCE(genre, VALUES(genre)),
            image_url = COALESCE(image_url, VALUES(image_url))
    `, {
        replacements: [lista.map(t => [
            t.artistId, t.albumId, t.artist, t.track, t.album,
            t.recordingMbid, t.recordingMsid, t.durationMs, t.genre, t.imageUrl
        ])]
    });

    const [faixasBanco] = await sequelize.query(
        'SELECT id, artist, track FROM sb_tracks WHERE artistId IN (?) AND track IN (?)',
        { replacements: [idsArtistas, lista.map(t => t.track)] }
    );

    return new Map(
        faixasBanco.map(t => [`${normalizarChave(t.artist, 100)}:::${normalizarChave(t.track, 100)}`, t.id])
    );
}

async function inserirScrobbles(registros, mapaFaixas) {
    const scrobblesUnicos = new Map();
    for (const r of registros) {
        const trackId = mapaFaixas.get(r.chaveFaixa);
        if (trackId) scrobblesUnicos.set(r.uts, [r.uts, r.user, trackId, r.date_str]);
    }

    const valores = Array.from(scrobblesUnicos.values());
    if (valores.length > 0) {
        await sequelize.query(
            'INSERT IGNORE INTO sb_scrobbles (uts, user, trackId, date_str) VALUES ?',
            { replacements: [valores] }
        );
    }
    return valores.length;
}

// Transporte HTTP e parsing

function enfileirarRequisicao(tarefa) {
    const executar = async () => {
        const esperaMs = proximaRequisicaoEm - Date.now();
        if (esperaMs > 0) await new Promise(r => setTimeout(r, esperaMs));
        proximaRequisicaoEm = Math.max(proximaRequisicaoEm, Date.now() + INTERVALO_MINIMO_MS);
        return await tarefa();
    };
    const promessa = filaRequisicoes.then(executar, executar);
    filaRequisicoes = promessa.catch(() => {});
    return promessa;
}

async function requisitar(method, endpoint, { params, data, retries = 3 } = {}) {
    const headers = { 'User-Agent': 'BotecoScrobble/2.2 (ListenBrainz)' };
    if (TOKEN_USUARIO) headers['Authorization'] = `Token ${TOKEN_USUARIO}`;

    for (let i = 0; i < retries; i++) {
        try {
            return await enfileirarRequisicao(async () => {
                const res = await axios({
                    method,
                    url: `${URL_BASE}${endpoint}`,
                    params,
                    data,
                    headers,
                    timeout: TIMEOUT_MS
                });

                const restante = parseInt(res.headers?.['x-ratelimit-remaining'], 10);
                const resetEm = parseFloat(res.headers?.['x-ratelimit-reset-in']);
                if (!isNaN(restante) && restante <= 1 && !isNaN(resetEm) && resetEm > 0) {
                    proximaRequisicaoEm = Math.max(proximaRequisicaoEm, Date.now() + Math.ceil(resetEm * 1000) + 150);
                }
                return res;
            });
        } catch (erro) {
            const status = erro.response?.status;
            const limiteAtingido = status === 429;

            if (limiteAtingido) {
                const resetEm = parseFloat(erro.response?.headers?.['x-ratelimit-reset-in']);
                const pausaMs = !isNaN(resetEm) && resetEm > 0 ? Math.ceil(resetEm * 1000) + 250 : 5000;
                proximaRequisicaoEm = Math.max(proximaRequisicaoEm, Date.now() + pausaMs);
            }

            if (i < retries - 1 && (limiteAtingido || !erro.response || status >= 500)) {
                console.warn(`[ListenBrainz] Falha (${status || erro.message}). Retry ${i + 1}/${retries - 1}...`);
                if (!limiteAtingido) await new Promise(r => setTimeout(r, (i + 1) * 2000));
                continue;
            }
            throw erro;
        }
    }
}

function interpretarListen(usuario, l) {
    const uts = parseInt(l.listened_at, 10);
    const meta = l.track_metadata || {};
    const mbidMap = meta.mbid_mapping || {};
    const addInfo = meta.additional_info || {};

    const artistName = (meta.artist_name || mbidMap.artists?.[0]?.artist_credit_name || 'Desconhecido').trim().slice(0, 255);
    const trackName = (meta.track_name || mbidMap.recording_name || 'Desconhecida').trim().slice(0, 255);
    const albumName = (meta.release_name || '').trim().slice(0, 255) || null;

    return {
        uts,
        user: usuario,
        date_str: new Date(uts * 1000).toISOString().split('T')[0],
        artistName,
        chaveArtista: normalizarChave(artistName, 191),
        trackName,
        chaveFaixa: `${normalizarChave(artistName, 100)}:::${normalizarChave(trackName, 100)}`,
        albumName,
        chaveAlbum: albumName ? normalizarChave(albumName, 191) : null,
        artistMbid: mbidMap.artist_mbids?.[0] || addInfo.artist_mbids?.[0] || null,
        recordingMbid: mbidMap.recording_mbid || addInfo.recording_mbid || null,
        recordingMsid: l.recording_msid || null,
        releaseMbid: mbidMap.release_mbid || addInfo.release_mbid || null,
        releaseGroupMbid: mbidMap.release_group_mbid || null,
        caaId: mbidMap.caa_id ? parseInt(mbidMap.caa_id, 10) : null,
        caaReleaseMbid: mbidMap.caa_release_mbid || null,
        durationMs: addInfo.duration_ms ? parseInt(addInfo.duration_ms, 10) : null
    };
}

function normalizarChave(valor, tamanhoMax = 191) {
    return String(valor || '')
        .trim()
        .slice(0, tamanhoMax)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ');
}

module.exports = {
    buscarListens,
    ingerirListens,
    buscarMetadadosGravacoes,
    buscarMetadadosArtistas,
    extrairGeneroPrincipal,
    montarUrlCapaCaa
};
