const { Op, fn, col, literal } = require('sequelize');
const { Scrobble, Track, Album, Artist, listarUsuariosListenBrainz } = require('../config/banco');
const { criarCacheTtl } = require('./cache');
const { obterPreviewFaixa, anexarPreviews } = require('./deezer');

const DIAS_POR_PERIODO = { '24h': 1, '7day': 7, '1month': 30, '3month': 90, '6month': 180, '12month': 365 };
const GRANULARIDADES_VALIDAS = new Set(['auto', 'day', 'week', 'month']);
const LIMITE_TOP_LISTA = 20;
const LIMITE_GENEROS_DESTAQUE = 10;

const cachePainel = criarCacheTtl(60 * 1000, 100);
const cacheTop5 = criarCacheTtl(5 * 60 * 1000, 10);
const cacheUltimaFaixa = criarCacheTtl(15 * 1000, 200);
const cacheTopSemanal = criarCacheTtl(60 * 60 * 1000, 200);

const INCLUDE_FAIXA_ARTISTA = [{
    model: Track,
    attributes: [],
    required: true,
    include: [{ model: Artist, attributes: [], required: true }]
}];

const EXPR_GENERO = fn('COALESCE', col('Track.genre'), col('Track->Artist.genre'), 'Sem gênero');
const SQL_BUCKET = {
    day: "DATE_FORMAT(FROM_UNIXTIME(`Scrobble`.`uts`), '%Y-%m-%d')",
    week: "DATE_FORMAT(DATE_SUB(FROM_UNIXTIME(`Scrobble`.`uts`), INTERVAL WEEKDAY(FROM_UNIXTIME(`Scrobble`.`uts`)) DAY), '%Y-%m-%d')",
    month: "DATE_FORMAT(FROM_UNIXTIME(`Scrobble`.`uts`), '%Y-%m')"
};

// Orquestração

async function obterDadosPainel({ user, period, from, to, granularity }) {
    const usuariosConsultados = interpretarUsuarios(user);
    const ehGrupo = usuariosConsultados.length === 1 && usuariosConsultados[0] === 'group';
    const { inicioUts, fimUts, chaveIntervalo } = resolverIntervaloTempo({ period, from, to });
    const granularidade = GRANULARIDADES_VALIDAS.has(granularity) ? granularity : 'auto';

    const chaveCache = `painel_${usuariosConsultados.slice().sort().join('-')}_${chaveIntervalo}_${granularidade}`;
    const emCache = cachePainel.obter(chaveCache);
    if (emCache) return emCache;

    const usuariosAtivos = await listarUsuariosListenBrainz();
    const usuarios = ehGrupo ? usuariosAtivos : usuariosConsultados.filter(u => usuariosAtivos.includes(u));
    if (!usuarios.length) return criarPainelVazio(usuariosAtivos, granularidade);

    const filtro = { usuarios, inicioUts, fimUts };
    const [resumo, topArtists, topAlbums, topTracks, hourlyActivity, countryActivity, dadosGeneros] = await Promise.all([
        buscarResumoPeriodo(filtro),
        buscarTopArtistas(filtro, LIMITE_TOP_LISTA),
        buscarTopAlbuns(filtro, LIMITE_TOP_LISTA),
        buscarTopMusicas(filtro, LIMITE_TOP_LISTA).then(anexarPreviews),
        buscarAtividadePorHora(filtro),
        buscarAtividadePorPais(filtro),
        buscarGenerosEEvolucao(filtro, granularidade)
    ]);

    const resultado = {
        topArtists,
        topAlbums,
        topTracks,
        topTags: dadosGeneros.topTags,
        totalScrobbles: resumo.totalScrobbles,
        totalArtists: resumo.totalArtists,
        totalTracks: resumo.totalTracks,
        totalMinutes: resumo.totalMinutes,
        hourlyActivity,
        countryActivity,
        genreTimeline: dadosGeneros.timeline,
        activeUsers: usuariosAtivos
    };
    cachePainel.definir(chaveCache, resultado);
    return resultado;
}

async function obterTop5() {
    const emCache = cacheTop5.obter('top5');
    if (emCache) return emCache;

    const agora = Date.now();
    const usuarios = await listarUsuariosListenBrainz();
    if (!usuarios.length) {
        return { daily: { tracks: [], artists: [], albums: [] }, weekly: { tracks: [], artists: [], albums: [] }, updatedAt: agora };
    }

    const agoraSeg = Math.floor(agora / 1000);
    const dia = { usuarios, inicioUts: agoraSeg - 86400, fimUts: agoraSeg };
    const semana = { usuarios, inicioUts: agoraSeg - 7 * 86400, fimUts: agoraSeg };

    const [faixasDia, faixasSemana, artistasDia, artistasSemana, albunsDia, albunsSemana] = await Promise.all([
        buscarTopMusicas(dia, 5).then(anexarPreviews),
        buscarTopMusicas(semana, 5).then(anexarPreviews),
        buscarTopArtistas(dia, 5),
        buscarTopArtistas(semana, 5),
        buscarTopAlbuns(dia, 5),
        buscarTopAlbuns(semana, 5)
    ]);

    const resposta = {
        daily: { tracks: faixasDia, artists: artistasDia, albums: albunsDia },
        weekly: { tracks: faixasSemana, artists: artistasSemana, albums: albunsSemana },
        updatedAt: agora
    };
    cacheTop5.definir('top5', resposta);
    return resposta;
}

async function obterDadosWidget(usuario) {
    let ultimaFaixa = cacheUltimaFaixa.obter(usuario);
    if (ultimaFaixa === undefined) {
        ultimaFaixa = await buscarUltimaMusica(usuario);
        if (ultimaFaixa) ultimaFaixa.preview = await obterPreviewFaixa(ultimaFaixa.artist, ultimaFaixa.name);
        cacheUltimaFaixa.definir(usuario, ultimaFaixa);
    }

    let topSemanal = cacheTopSemanal.obter(usuario);
    if (topSemanal === undefined) {
        const agoraSeg = Math.floor(Date.now() / 1000);
        const [topo] = await buscarTopMusicas({ usuarios: [usuario], inicioUts: agoraSeg - 7 * 86400, fimUts: agoraSeg }, 1);
        topSemanal = topo ? { name: topo.track, artist: topo.artist, playcount: topo.playcount, image: topo.image } : null;
        cacheTopSemanal.definir(usuario, topSemanal);
    }

    const topSemanalComPreview = topSemanal
        ? {
            name: topSemanal.name,
            artist: topSemanal.artist,
            playcount: topSemanal.playcount,
            image: topSemanal.image,
            preview: await obterPreviewFaixa(topSemanal.artist, topSemanal.name)
        }
        : null;

    return { user: usuario, lastTrack: ultimaFaixa, weeklyTopTrack: topSemanalComPreview };
}

// Consultas Sequelize

async function buscarResumoPeriodo(filtro) {
    const resumo = await Scrobble.findOne({
        attributes: [
            [fn('COUNT', col('Scrobble.uts')), 'totalScrobbles'],
            [literal('COUNT(DISTINCT `Track`.`artistId`)'), 'totalArtistas'],
            [literal('COUNT(DISTINCT `Scrobble`.`trackId`)'), 'totalMusicas'],
            [fn('SUM', col('Track.duration_ms')), 'totalMs']
        ],
        include: [{ model: Track, attributes: [], required: true }],
        where: montarFiltroScrobbles(filtro),
        raw: true
    });

    return {
        totalScrobbles: parseInt(resumo?.totalScrobbles || 0, 10),
        totalArtists: parseInt(resumo?.totalArtistas || 0, 10),
        totalTracks: parseInt(resumo?.totalMusicas || 0, 10),
        totalMinutes: Math.round(parseInt(resumo?.totalMs || 0, 10) / 60000)
    };
}

async function buscarTopArtistas(filtro, limite) {
    const linhas = await consultarAgrupado(filtro, {
        attributes: [
            [col('Track->Artist.name'), 'artist'],
            [col('Track->Artist.area'), 'area'],
            [col('Track->Artist.image_url'), 'image']
        ],
        include: INCLUDE_FAIXA_ARTISTA,
        group: [col('Track->Artist.id'), col('Track->Artist.name'), col('Track->Artist.area'), col('Track->Artist.image_url')],
        limite
    });

    return linhas.map(r => ({
        artist: r.artist,
        area: r.area || null,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarTopAlbuns(filtro, limite) {
    const linhas = await consultarAgrupado(filtro, {
        attributes: [
            [col('Track->Album.title'), 'album'],
            [col('Track->Album->Artist.name'), 'artist'],
            [col('Track->Album.cover_url'), 'image']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{
                model: Album,
                attributes: [],
                required: true,
                include: [{ model: Artist, attributes: [], required: true }]
            }]
        }],
        group: [col('Track->Album.id'), col('Track->Album.title'), col('Track->Album->Artist.name'), col('Track->Album.cover_url')],
        limite
    });

    return linhas.map(r => ({
        album: r.album,
        artist: r.artist,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarTopMusicas(filtro, limite) {
    const linhas = await consultarAgrupado(filtro, {
        attributes: [
            [col('Track.artist'), 'artist'],
            [col('Track.track'), 'track'],
            [col('Track.album'), 'album'],
            [fn('COALESCE', col('Track.image_url'), col('Track->Album.cover_url')), 'image']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{ model: Album, attributes: [], required: false }]
        }],
        group: [col('Track.id'), col('Track.artist'), col('Track.track'), col('Track.album'), col('Track.image_url'), col('Track->Album.cover_url')],
        limite
    });

    return linhas.map(r => ({
        artist: r.artist,
        track: r.track,
        album: r.album || null,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarAtividadePorHora(filtro) {
    const exprHora = literal('HOUR(FROM_UNIXTIME(`Scrobble`.`uts`))');
    const linhas = await Scrobble.findAll({
        attributes: [[exprHora, 'hour'], [fn('COUNT', col('Scrobble.uts')), 'playcount']],
        where: montarFiltroScrobbles(filtro),
        group: [exprHora],
        raw: true
    });

    const horas = new Array(24).fill(0);
    for (const r of linhas) {
        const h = parseInt(r.hour, 10);
        if (h >= 0 && h < 24) horas[h] = parseInt(r.playcount, 10);
    }
    return horas;
}

async function buscarAtividadePorPais(filtro) {
    const linhas = await consultarAgrupado(filtro, {
        attributes: [[col('Track->Artist.area'), 'country']],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{
                model: Artist,
                attributes: [],
                required: true,
                where: { area: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] } }
            }]
        }],
        group: [col('Track->Artist.area')]
    });

    return linhas.map(r => ({ country: r.country, playcount: parseInt(r.playcount, 10) }));
}

async function buscarGenerosEEvolucao(filtro, granularidadeSolicitada) {
    const granularidade = granularidadeSolicitada === 'auto'
        ? await resolverGranularidadeAutomatica(filtro)
        : granularidadeSolicitada;

    const exprBucket = literal(SQL_BUCKET[granularidade] || SQL_BUCKET.day);
    const linhas = await Scrobble.findAll({
        attributes: [
            [exprBucket, 'bucket'],
            [EXPR_GENERO, 'genre'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: INCLUDE_FAIXA_ARTISTA,
        where: montarFiltroScrobbles(filtro),
        group: [exprBucket, EXPR_GENERO],
        order: [[literal('bucket'), 'ASC']],
        raw: true,
        subQuery: false
    });

    if (!linhas.length) {
        return { topTags: [], timeline: { granularity: granularidade, buckets: [], series: [], totals: [] } };
    }

    const totaisPorGenero = new Map();
    for (const l of linhas) {
        totaisPorGenero.set(l.genre, (totaisPorGenero.get(l.genre) || 0) + parseInt(l.playcount, 10));
    }

    const ordenados = Array.from(totaisPorGenero.entries()).sort((a, b) => b[1] - a[1]);
    const destaque = ordenados.slice(0, LIMITE_GENEROS_DESTAQUE).map(g => g[0]);
    const conjuntoDestaque = new Set(destaque);

    const mapaBuckets = new Map();
    let possuiOutros = false;
    for (const l of linhas) {
        const chave = conjuntoDestaque.has(l.genre) ? l.genre : 'Outros';
        if (chave === 'Outros') possuiOutros = true;
        let mapaGenero = mapaBuckets.get(l.bucket);
        if (!mapaGenero) {
            mapaGenero = new Map();
            mapaBuckets.set(l.bucket, mapaGenero);
        }
        mapaGenero.set(chave, (mapaGenero.get(chave) || 0) + parseInt(l.playcount, 10));
    }

    const buckets = preencherIntervalosContinuos(Array.from(mapaBuckets.keys()).sort(), granularidade);
    const nomesSeries = possuiOutros ? destaque.concat('Outros') : destaque;
    const series = nomesSeries.map(genero => ({
        genre: genero,
        data: buckets.map(b => mapaBuckets.get(b)?.get(genero) || 0)
    }));
    const totals = buckets.map((_, idx) => {
        let soma = 0;
        for (const s of series) soma += s.data[idx];
        return soma;
    });

    return {
        topTags: ordenados.slice(0, 30),
        timeline: { granularity: granularidade, buckets, series, totals }
    };
}

async function resolverGranularidadeAutomatica({ usuarios, inicioUts, fimUts }) {
    let inicio = inicioUts;
    let fim = fimUts;

    if (inicio === 0) {
        const limites = await Scrobble.findOne({
            attributes: [[fn('MIN', col('uts')), 'minUts'], [fn('MAX', col('uts')), 'maxUts']],
            where: { uts: { [Op.lte]: fimUts }, user: { [Op.in]: usuarios } },
            raw: true
        });
        if (limites?.minUts) {
            inicio = parseInt(limites.minUts, 10);
            fim = parseInt(limites.maxUts, 10);
        }
    }

    const dias = Math.max(0, (fim - inicio) / 86400);
    if (dias <= 45) return 'day';
    if (dias <= 180) return 'week';
    return 'month';
}

async function buscarUltimaMusica(usuario) {
    const linha = await Scrobble.findOne({
        where: { user: usuario },
        include: [{ model: Track, required: true, include: [{ model: Album, required: false }] }],
        order: [['uts', 'DESC']]
    });
    if (!linha?.Track) return null;

    return {
        name: linha.Track.track,
        artist: linha.Track.artist,
        album: linha.Track.album || '',
        image: linha.Track.image_url || linha.Track.Album?.cover_url || null,
        listenedAt: linha.uts
    };
}

// Helpers

function consultarAgrupado(filtro, { attributes, include, group, limite }) {
    const opcoes = {
        attributes: attributes.concat([[fn('COUNT', col('Scrobble.uts')), 'playcount']]),
        include,
        where: montarFiltroScrobbles(filtro),
        group,
        order: [[literal('playcount'), 'DESC']],
        raw: true,
        subQuery: false
    };
    if (limite) opcoes.limit = limite;
    return Scrobble.findAll(opcoes);
}

function montarFiltroScrobbles({ usuarios, inicioUts, fimUts }) {
    return { uts: { [Op.between]: [inicioUts, fimUts] }, user: { [Op.in]: usuarios } };
}

function criarPainelVazio(usuariosAtivos, granularidade) {
    return {
        topArtists: [],
        topAlbums: [],
        topTracks: [],
        topTags: [],
        totalScrobbles: 0,
        totalArtists: 0,
        totalTracks: 0,
        totalMinutes: 0,
        hourlyActivity: new Array(24).fill(0),
        countryActivity: [],
        genreTimeline: { granularity: granularidade === 'auto' ? 'day' : granularidade, buckets: [], series: [], totals: [] },
        activeUsers: usuariosAtivos
    };
}

function interpretarUsuarios(param) {
    if (!param) return ['group'];
    const lista = Array.isArray(param) ? param : String(param).split(',');
    return lista.map(u => String(u).trim()).filter(Boolean);
}

function interpretarData(valor, fimDoDia = false) {
    if (valor === undefined || valor === null || valor === '') return null;
    const texto = String(valor).trim();
    if (/^\d+$/.test(texto)) return parseInt(texto, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
        const ms = new Date(`${texto}${fimDoDia ? 'T23:59:59' : 'T00:00:00'}`).getTime();
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    return null;
}

function resolverIntervaloTempo({ period, from, to }) {
    const agoraSeg = Math.floor(Date.now() / 1000);
    if (from || to) {
        let inicioUts = interpretarData(from, false) ?? 0;
        let fimUts = interpretarData(to, true) ?? agoraSeg;
        if (inicioUts > fimUts) [inicioUts, fimUts] = [fimUts, inicioUts];
        return { inicioUts, fimUts, chaveIntervalo: `custom_${inicioUts}_${fimUts}` };
    }

    const periodo = period || '7day';
    const inicioUts = periodo === 'overall' ? 0 : agoraSeg - ((DIAS_POR_PERIODO[periodo] || 7) * 86400);
    return { inicioUts, fimUts: agoraSeg, chaveIntervalo: periodo };
}

function preencherIntervalosContinuos(existentes, granularidade) {
    if (existentes.length <= 1) return existentes;
    const primeiro = existentes[0];
    const ultimo = existentes[existentes.length - 1];
    const preenchidos = [];
    const LIMITE = 150;
    const pad2 = (n) => String(n).padStart(2, '0');

    if (granularidade === 'month') {
        let [ano, mes] = primeiro.split('-').map(Number);
        const [anoFim, mesFim] = ultimo.split('-').map(Number);
        while ((ano < anoFim || (ano === anoFim && mes <= mesFim)) && preenchidos.length < LIMITE) {
            preenchidos.push(`${ano}-${pad2(mes)}`);
            if (++mes > 12) { mes = 1; ano += 1; }
        }
        return preenchidos.length < LIMITE ? preenchidos : existentes;
    }

    if (granularidade === 'day' || granularidade === 'week') {
        const passo = granularidade === 'week' ? 7 : 1;
        const atual = new Date(`${primeiro}T00:00:00`);
        const fim = new Date(`${ultimo}T00:00:00`);
        while (atual <= fim && preenchidos.length < LIMITE) {
            preenchidos.push(`${atual.getFullYear()}-${pad2(atual.getMonth() + 1)}-${pad2(atual.getDate())}`);
            atual.setDate(atual.getDate() + passo);
        }
        return preenchidos.length < LIMITE ? preenchidos : existentes;
    }

    return existentes;
}

module.exports = { obterDadosPainel, obterTop5, obterDadosWidget };
