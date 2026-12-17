const { Op, fn, col, literal } = require('sequelize');
const { Scrobble, Track, Album, Artist, listarUsuariosListenBrainz } = require('../config/banco');
const { criarCacheTtl } = require('./cache');
const { obterPreviewFaixa, anexarPreviews } = require('./deezer');

const DIAS_POR_PERIODO = {
    '24h': 1,
    '7day': 7,
    '1month': 30,
    '3month': 90,
    '6month': 180,
    '12month': 365
};

const GRANULARIDADES_VALIDAS = new Set(['auto', 'day', 'week', 'month']);
const LIMITE_TOP_LISTA = 20;
const LIMITE_GENEROS_DESTAQUE = 10;

const cachePainel = criarCacheTtl(60 * 1000, 100);
const cacheTop5 = criarCacheTtl(5 * 60 * 1000, 10);
const cacheUltimaFaixa = criarCacheTtl(15 * 1000, 200);
const cacheTopSemanal = criarCacheTtl(60 * 60 * 1000, 200);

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
    const usuariosFiltrados = ehGrupo
        ? usuariosAtivos
        : usuariosConsultados.filter(u => usuariosAtivos.includes(u));

    if (usuariosFiltrados.length === 0) {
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
            genreTimeline: {
                granularity: granularidade === 'auto' ? 'day' : granularidade,
                buckets: [],
                series: [],
                totals: []
            },
            activeUsers: usuariosAtivos
        };
    }

    const [resumo, topArtists, topAlbums, topTracks, hourlyActivity, countryActivity, dadosGeneros] = await Promise.all([
        buscarResumoPeriodo(usuariosFiltrados, inicioUts, fimUts),
        buscarTopArtistas(usuariosFiltrados, inicioUts, fimUts, LIMITE_TOP_LISTA),
        buscarTopAlbuns(usuariosFiltrados, inicioUts, fimUts, LIMITE_TOP_LISTA),
        buscarTopMusicas(usuariosFiltrados, inicioUts, fimUts, LIMITE_TOP_LISTA).then(anexarPreviews),
        buscarAtividadePorHora(usuariosFiltrados, inicioUts, fimUts),
        buscarAtividadePorPais(usuariosFiltrados, inicioUts, fimUts),
        buscarGenerosEEvolucao(usuariosFiltrados, inicioUts, fimUts, granularidade)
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
    const usuariosAtivos = await listarUsuariosListenBrainz();
    if (!usuariosAtivos.length) {
        return {
            daily: { tracks: [], artists: [], albums: [] },
            weekly: { tracks: [], artists: [], albums: [] },
            updatedAt: agora
        };
    }

    const agoraSeg = Math.floor(agora / 1000);
    const umDiaAtras = agoraSeg - (24 * 60 * 60);
    const umaSemanaAtras = agoraSeg - (7 * 24 * 60 * 60);

    const [faixasDia, faixasSemana, artistasDia, artistasSemana, albunsDia, albunsSemana] = await Promise.all([
        buscarTopMusicas(usuariosAtivos, umDiaAtras, agoraSeg, 5).then(anexarPreviews),
        buscarTopMusicas(usuariosAtivos, umaSemanaAtras, agoraSeg, 5).then(anexarPreviews),
        buscarTopArtistas(usuariosAtivos, umDiaAtras, agoraSeg, 5),
        buscarTopArtistas(usuariosAtivos, umaSemanaAtras, agoraSeg, 5),
        buscarTopAlbuns(usuariosAtivos, umDiaAtras, agoraSeg, 5),
        buscarTopAlbuns(usuariosAtivos, umaSemanaAtras, agoraSeg, 5)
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
        const [topo] = await buscarTopMusicas([usuario], agoraSeg - (7 * 24 * 60 * 60), agoraSeg, 1);
        topSemanal = topo
            ? { name: topo.track, artist: topo.artist, playcount: topo.playcount, image: topo.image }
            : null;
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

const INCLUDE_FAIXA_ARTISTA = [{
    model: Track,
    attributes: [],
    required: true,
    include: [{
        model: Artist,
        attributes: [],
        required: true
    }]
}];

const EXPR_GENERO = fn('COALESCE', col('Track.genre'), col('Track->Artist.genre'), 'Sem gênero');

const SQL_BUCKET_POR_GRANULARIDADE = {
    day: "DATE_FORMAT(FROM_UNIXTIME(`Scrobble`.`uts`), '%Y-%m-%d')",
    week: "DATE_FORMAT(DATE_SUB(FROM_UNIXTIME(`Scrobble`.`uts`), INTERVAL WEEKDAY(FROM_UNIXTIME(`Scrobble`.`uts`)) DAY), '%Y-%m-%d')",
    month: "DATE_FORMAT(FROM_UNIXTIME(`Scrobble`.`uts`), '%Y-%m')"
};

async function buscarResumoPeriodo(usuarios, inicioUts, fimUts) {
    const resumo = await Scrobble.findOne({
        attributes: [
            [fn('COUNT', col('Scrobble.uts')), 'totalScrobbles'],
            [literal('COUNT(DISTINCT `Track`.`artistId`)'), 'totalArtistas'],
            [literal('COUNT(DISTINCT `Scrobble`.`trackId`)'), 'totalMusicas'],
            [fn('SUM', col('Track.duration_ms')), 'totalMs']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true
        }],
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        raw: true
    });

    const totalMs = parseInt(resumo?.totalMs || 0, 10);
    return {
        totalScrobbles: parseInt(resumo?.totalScrobbles || 0, 10),
        totalArtists: parseInt(resumo?.totalArtistas || 0, 10),
        totalTracks: parseInt(resumo?.totalMusicas || 0, 10),
        totalMinutes: Math.round(totalMs / 60000)
    };
}

async function buscarTopArtistas(usuarios, inicioUts, fimUts, limite = LIMITE_TOP_LISTA) {
    const linhas = await Scrobble.findAll({
        attributes: [
            [col('Track->Artist.name'), 'artist'],
            [col('Track->Artist.area'), 'area'],
            [col('Track->Artist.image_url'), 'image'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: INCLUDE_FAIXA_ARTISTA,
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        group: [
            col('Track->Artist.id'),
            col('Track->Artist.name'),
            col('Track->Artist.area'),
            col('Track->Artist.image_url')
        ],
        order: [[literal('playcount'), 'DESC']],
        limit: limite,
        raw: true,
        subQuery: false
    });

    return linhas.map(r => ({
        artist: r.artist,
        area: r.area || null,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarTopAlbuns(usuarios, inicioUts, fimUts, limite = LIMITE_TOP_LISTA) {
    const linhas = await Scrobble.findAll({
        attributes: [
            [col('Track->Album.title'), 'album'],
            [col('Track->Album->Artist.name'), 'artist'],
            [col('Track->Album.cover_url'), 'image'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{
                model: Album,
                attributes: [],
                required: true,
                include: [{
                    model: Artist,
                    attributes: [],
                    required: true
                }]
            }]
        }],
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        group: [
            col('Track->Album.id'),
            col('Track->Album.title'),
            col('Track->Album->Artist.name'),
            col('Track->Album.cover_url')
        ],
        order: [[literal('playcount'), 'DESC']],
        limit: limite,
        raw: true,
        subQuery: false
    });

    return linhas.map(r => ({
        album: r.album,
        artist: r.artist,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarTopMusicas(usuarios, inicioUts, fimUts, limite = LIMITE_TOP_LISTA) {
    const linhas = await Scrobble.findAll({
        attributes: [
            [col('Track.artist'), 'artist'],
            [col('Track.track'), 'track'],
            [col('Track.album'), 'album'],
            [fn('COALESCE', col('Track.image_url'), col('Track->Album.cover_url')), 'image'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{
                model: Album,
                attributes: [],
                required: false
            }]
        }],
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        group: [
            col('Track.id'),
            col('Track.artist'),
            col('Track.track'),
            col('Track.album'),
            col('Track.image_url'),
            col('Track->Album.cover_url')
        ],
        order: [[literal('playcount'), 'DESC']],
        limit: limite,
        raw: true,
        subQuery: false
    });

    return linhas.map(r => ({
        artist: r.artist,
        track: r.track,
        album: r.album || null,
        image: r.image || null,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarAtividadePorHora(usuarios, inicioUts, fimUts) {
    const exprHora = literal('HOUR(FROM_UNIXTIME(`Scrobble`.`uts`))');
    const linhas = await Scrobble.findAll({
        attributes: [
            [exprHora, 'hour'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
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

async function buscarAtividadePorPais(usuarios, inicioUts, fimUts) {
    const linhas = await Scrobble.findAll({
        attributes: [
            [col('Track->Artist.area'), 'country'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: [{
            model: Track,
            attributes: [],
            required: true,
            include: [{
                model: Artist,
                attributes: [],
                required: true,
                where: {
                    area: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] }
                }
            }]
        }],
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        group: [col('Track->Artist.area')],
        order: [[literal('playcount'), 'DESC']],
        raw: true,
        subQuery: false
    });

    return linhas.map(r => ({
        country: r.country,
        playcount: parseInt(r.playcount, 10)
    }));
}

async function buscarGenerosEEvolucao(usuarios, inicioUts, fimUts, granularidadeSolicitada) {
    const granularidade = granularidadeSolicitada === 'auto'
        ? await resolverGranularidadeAutomatica(usuarios, inicioUts, fimUts)
        : granularidadeSolicitada;

    const exprBucket = literal(SQL_BUCKET_POR_GRANULARIDADE[granularidade] || SQL_BUCKET_POR_GRANULARIDADE.day);

    const linhas = await Scrobble.findAll({
        attributes: [
            [exprBucket, 'bucket'],
            [EXPR_GENERO, 'genre'],
            [fn('COUNT', col('Scrobble.uts')), 'playcount']
        ],
        include: INCLUDE_FAIXA_ARTISTA,
        where: montarFiltroScrobbles(usuarios, inicioUts, fimUts),
        group: [exprBucket, EXPR_GENERO],
        order: [[literal('bucket'), 'ASC']],
        raw: true,
        subQuery: false
    });

    if (linhas.length === 0) {
        return {
            topTags: [],
            totalScrobbles: 0,
            timeline: { granularity: granularidade, buckets: [], series: [], totals: [] }
        };
    }

    const totaisPorGenero = new Map();
    let totalScrobbles = 0;
    for (const linha of linhas) {
        const qtd = parseInt(linha.playcount, 10);
        totalScrobbles += qtd;
        totaisPorGenero.set(linha.genre, (totaisPorGenero.get(linha.genre) || 0) + qtd);
    }

    const generosOrdenados = Array.from(totaisPorGenero.entries()).sort((a, b) => b[1] - a[1]);
    const topTags = generosOrdenados.slice(0, 30);
    const generosDestaque = generosOrdenados.slice(0, LIMITE_GENEROS_DESTAQUE).map(g => g[0]);
    const conjuntoDestaque = new Set(generosDestaque);

    const mapaBuckets = new Map();
    let possuiOutros = false;

    for (const linha of linhas) {
        const qtd = parseInt(linha.playcount, 10);
        const chaveGenero = conjuntoDestaque.has(linha.genre) ? linha.genre : 'Outros';
        if (chaveGenero === 'Outros') possuiOutros = true;

        let mapaGenero = mapaBuckets.get(linha.bucket);
        if (!mapaGenero) {
            mapaGenero = new Map();
            mapaBuckets.set(linha.bucket, mapaGenero);
        }
        mapaGenero.set(chaveGenero, (mapaGenero.get(chaveGenero) || 0) + qtd);
    }

    const buckets = preencherIntervalosContinuos(Array.from(mapaBuckets.keys()).sort(), granularidade);
    const nomesSeries = possuiOutros ? generosDestaque.concat('Outros') : generosDestaque;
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
        topTags,
        totalScrobbles,
        timeline: { granularity: granularidade, buckets, series, totals }
    };
}

async function resolverGranularidadeAutomatica(usuarios, inicioUts, fimUts) {
    let inicioEfetivo = inicioUts;
    let fimEfetivo = fimUts;

    if (inicioEfetivo === 0) {
        const limites = await Scrobble.findOne({
            attributes: [
                [fn('MIN', col('uts')), 'minUts'],
                [fn('MAX', col('uts')), 'maxUts']
            ],
            where: {
                uts: { [Op.lte]: fimUts },
                user: { [Op.in]: usuarios }
            },
            raw: true
        });
        if (limites && limites.minUts) {
            inicioEfetivo = parseInt(limites.minUts, 10);
            fimEfetivo = parseInt(limites.maxUts, 10);
        }
    }

    const duracaoDias = Math.max(0, (fimEfetivo - inicioEfetivo) / 86400);
    if (duracaoDias <= 45) return 'day';
    if (duracaoDias <= 180) return 'week';
    return 'month';
}

async function buscarUltimaMusica(usuario) {
    const linha = await Scrobble.findOne({
        where: { user: usuario },
        include: [{
            model: Track,
            required: true,
            include: [{
                model: Album,
                required: false
            }]
        }],
        order: [['uts', 'DESC']]
    });

    if (!linha || !linha.Track) return null;
    return {
        name: linha.Track.track,
        artist: linha.Track.artist,
        album: linha.Track.album || '',
        image: linha.Track.image_url || linha.Track.Album?.cover_url || null,
        listenedAt: linha.uts
    };
}

// Helpers

function montarFiltroScrobbles(usuarios, inicioUts, fimUts) {
    return {
        uts: { [Op.between]: [inicioUts, fimUts] },
        user: { [Op.in]: usuarios }
    };
}

function interpretarUsuarios(parametroUsuario) {
    if (!parametroUsuario) return ['group'];
    if (Array.isArray(parametroUsuario)) {
        return parametroUsuario.map(u => String(u).trim()).filter(Boolean);
    }
    return String(parametroUsuario).split(',').map(u => u.trim()).filter(Boolean);
}

function interpretarData(valor, fimDoDia = false) {
    if (valor === undefined || valor === null || valor === '') return null;
    const texto = String(valor).trim();
    if (/^\d+$/.test(texto)) {
        const numero = parseInt(texto, 10);
        return Number.isFinite(numero) ? numero : null;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
        const ms = new Date(`${texto}${fimDoDia ? 'T23:59:59' : 'T00:00:00'}`).getTime();
        return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    }
    return null;
}

function resolverIntervaloTempo({ period, from, to }) {
    const agoraSeg = Math.floor(Date.now() / 1000);
    if (from || to) {
        let inicioUts = interpretarData(from, false);
        let fimUts = interpretarData(to, true);
        if (inicioUts === null) inicioUts = 0;
        if (fimUts === null) fimUts = agoraSeg;
        if (inicioUts > fimUts) {
            const tmp = inicioUts;
            inicioUts = fimUts;
            fimUts = tmp;
        }
        return { inicioUts, fimUts, chaveIntervalo: `custom_${inicioUts}_${fimUts}` };
    }

    const periodo = period || '7day';
    const inicioUts = periodo === 'overall'
        ? 0
        : agoraSeg - ((DIAS_POR_PERIODO[periodo] || 7) * 24 * 60 * 60);
    return { inicioUts, fimUts: agoraSeg, chaveIntervalo: periodo };
}

function preencherDoisDigitos(n) {
    return String(n).padStart(2, '0');
}

function preencherIntervalosContinuos(bucketsExistentes, granularidade) {
    if (bucketsExistentes.length <= 1) return bucketsExistentes;
    const primeiro = bucketsExistentes[0];
    const ultimo = bucketsExistentes[bucketsExistentes.length - 1];
    const preenchidos = [];
    const LIMITE_BUCKETS = 150;

    if (granularidade === 'month') {
        const [anoIni, mesIni] = primeiro.split('-').map(Number);
        const [anoFim, mesFim] = ultimo.split('-').map(Number);
        let ano = anoIni;
        let mes = mesIni;
        while ((ano < anoFim || (ano === anoFim && mes <= mesFim)) && preenchidos.length < LIMITE_BUCKETS) {
            preenchidos.push(`${ano}-${preencherDoisDigitos(mes)}`);
            mes += 1;
            if (mes > 12) { mes = 1; ano += 1; }
        }
        return preenchidos.length < LIMITE_BUCKETS ? preenchidos : bucketsExistentes;
    }

    if (granularidade === 'day' || granularidade === 'week') {
        const passoDias = granularidade === 'week' ? 7 : 1;
        const atual = new Date(`${primeiro}T00:00:00`);
        const fim = new Date(`${ultimo}T00:00:00`);
        while (atual <= fim && preenchidos.length < LIMITE_BUCKETS) {
            preenchidos.push(
                `${atual.getFullYear()}-${preencherDoisDigitos(atual.getMonth() + 1)}-${preencherDoisDigitos(atual.getDate())}`
            );
            atual.setDate(atual.getDate() + passoDias);
        }
        return preenchidos.length < LIMITE_BUCKETS ? preenchidos : bucketsExistentes;
    }

    return bucketsExistentes;
}

module.exports = {
    obterDadosPainel,
    obterTop5,
    obterDadosWidget
};
